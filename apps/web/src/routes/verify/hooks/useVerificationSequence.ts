'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';
import type { UseTranslationResult } from '@stark-ballot/web/hooks/useTranslation';
import { hasVerificationStart, type VerificationRequest } from './useVerificationSession';
import type { VerificationStatus } from '@stark-ballot/verification/shared/types';
import { saveKnowledgeData } from '@stark-ballot/web/knowledge';
import { toCanonicalRfc6962Proof } from '@stark-ballot/merkle/rfc6962-proof';
import type { KnowledgeData, VerificationStepId, VerificationStepStatus } from '@stark-ballot/web/knowledge';
import {
  STARK_POLL_INTERVAL_MS,
  STARK_POLL_TIMEOUT_MS,
} from '@stark-ballot/web/verification/stark-verification-polling';
import { isVerificationClientInvalidationError } from '@stark-ballot/web/verification/client-api-errors';
import { resolveStarkStatus } from '../lib/verification-data';
import { STARK_TIMEOUT_ERROR } from '../lib/stark-timeout';
import type { VerificationPayload } from '../lib/verification-data';
import { omitUndefinedProperties } from '@stark-ballot/validation/definedProperties';

interface UseVerificationSequenceOptions {
  data: VerificationPayload | null;
  t: UseTranslationResult['t'];
  fetchVerification: (request: VerificationRequest) => Promise<VerificationPayload | null>;
  beginRequest: () => VerificationRequest;
  triggerStarkVerificationRun?: (request: VerificationRequest) => Promise<void>;
  onError: (message: string) => void;
  verificationStartedRef: RefObject<boolean>;
}

interface UseVerificationSequenceResult {
  verificationStarted: boolean;
  visibleStepCount: number;
  sequenceComplete: boolean;
  stepStatusMap: Record<VerificationStepId, { status: VerificationStepStatus; error?: string }>;
  startVerification: () => Promise<void>;
}

export const buildVerificationKnowledge = (data: VerificationPayload): Partial<KnowledgeData> => {
  const updates: Partial<KnowledgeData> = {};

  if (data.voteReceipt) {
    const receipt = data.voteReceipt;
    const inputCommitment = data.inputCommitment ?? receipt.inputCommitment;
    updates['user.voteReceipt'] = {
      voteId: receipt.voteId,
      commitment: receipt.commitment,
      bulletinIndex: receipt.bulletinIndex,
      bulletinRootAtCast: receipt.bulletinRootAtCast,
      timestamp: receipt.timestamp,
      ...(inputCommitment ? { inputCommitment } : {}),
    };
  }

  const proof = toCanonicalRfc6962Proof(data.userVote?.proof);
  if (proof) {
    updates['user.merklePath'] = proof;
  }

  return updates;
};

type VerificationStepResult = { status: VerificationStepStatus; error?: string };
type VerificationStepMap = Record<VerificationStepId, VerificationStepResult>;

function pendingVerificationSteps(): VerificationStepMap {
  return {
    cast_as_intended: { status: 'pending' },
    recorded_as_cast: { status: 'pending' },
    counted_as_recorded: { status: 'pending' },
    stark_verification: { status: 'pending' },
  };
}

const resolveStepStatus = (stage: unknown): VerificationStepStatus => {
  if (!stage || typeof stage !== 'object') {
    return 'not_run';
  }
  if ('status' in stage && typeof stage.status === 'string') {
    return stage.status as VerificationStepStatus;
  }
  if ('passed' in stage && typeof stage.passed === 'boolean') {
    return stage.passed ? 'success' : 'failed';
  }
  return 'not_run';
};

const resolveStepError = (stage: unknown): string | undefined => {
  if (!stage || typeof stage !== 'object') {
    return undefined;
  }
  if ('error' in stage && typeof stage.error === 'string') {
    return stage.error;
  }
  return undefined;
};

const resolvedStep = (stage: unknown) => {
  const error = resolveStepError(stage);
  return { status: resolveStepStatus(stage), ...(error ? { error } : {}) };
};

function isPendingStarkStatus(status: VerificationStatus): boolean {
  return status === 'not_run' || status === 'running';
}

function isSuccessfulStarkStatus(status: string | undefined): boolean {
  return status === 'success' || status === 'dev_mode';
}

function stepWithError(status: VerificationStepStatus, error: string | undefined): VerificationStepResult {
  return { status, ...(error ? { error } : {}) };
}

function publishVerificationKnowledge(payload: VerificationPayload, sessionId: string): void {
  const updates = buildVerificationKnowledge(payload);
  if (Object.keys(updates).length > 0) saveKnowledgeData(updates, { expectedSessionId: sessionId });
}

function verificationCheckStatus(payload: VerificationPayload, id: string) {
  return payload.verificationChecks?.find((check) => check.id === id)?.status;
}

function resolveProofEvidence(payload: VerificationPayload, resolvedStarkStatus: VerificationStatus) {
  const starkImageIdStatus = verificationCheckStatus(payload, 'stark_image_id_match');
  const starkReceiptStatus = verificationCheckStatus(payload, 'stark_receipt_verify');
  const reportStatus = payload.verificationReport?.status;
  const succeeded =
    isSuccessfulStarkStatus(reportStatus) ||
    (starkReceiptStatus === 'success' && (starkImageIdStatus === undefined || starkImageIdStatus === 'success'));
  const failed =
    reportStatus === 'failed' ||
    starkImageIdStatus === 'failed' ||
    starkReceiptStatus === 'failed' ||
    (resolvedStarkStatus === 'failed' && !succeeded);
  return { succeeded, failed };
}

function resolveStarkStep(
  starkStage: unknown,
  evidence: ReturnType<typeof resolveProofEvidence>,
  resolvedStarkStatus: VerificationStatus,
  resolvedStarkError: string | undefined,
): VerificationStepResult {
  const starkStageStatus = starkStage ? resolveStepStatus(starkStage) : undefined;
  const starkStageError = resolveStepError(starkStage);
  let mappedStarkStatus: VerificationStepStatus = 'not_run';
  let mappedStarkError: string | undefined;
  if (resolvedStarkError === STARK_TIMEOUT_ERROR) {
    mappedStarkStatus = 'failed';
    mappedStarkError = resolvedStarkError;
  } else if (starkStageStatus === 'success' || starkStageStatus === 'failed') {
    mappedStarkStatus = starkStageStatus;
    mappedStarkError = starkStageError;
  } else if (evidence.failed) {
    mappedStarkStatus = 'failed';
    mappedStarkError = resolvedStarkError;
  } else if (starkStageStatus) {
    mappedStarkStatus = starkStageStatus;
    mappedStarkError = starkStageError;
  } else if (evidence.succeeded || isSuccessfulStarkStatus(resolvedStarkStatus)) {
    mappedStarkStatus = 'success';
  }
  return stepWithError(mappedStarkStatus, mappedStarkError);
}

function resolveVerificationStepStatuses(
  resolvedPayload: VerificationPayload,
  resolvedStarkStatus: VerificationStatus,
  resolvedStarkError: string | undefined,
): VerificationStepMap {
  const apiSteps = resolvedPayload.verificationSteps;
  const apiStepResult = (id: VerificationStepId) => (apiSteps ? apiSteps.find((step) => step.id === id) : undefined);

  const castStage = apiStepResult('cast_as_intended');
  const recordedStage = apiStepResult('recorded_as_cast');
  const countedStage = apiStepResult('counted_as_recorded');
  const starkStage = apiStepResult('stark_verification');

  const evidence = resolveProofEvidence(resolvedPayload, resolvedStarkStatus);
  return {
    cast_as_intended: resolvedStep(castStage),
    recorded_as_cast: resolvedStep(recordedStage),
    counted_as_recorded: resolvedStep(countedStage),
    stark_verification: resolveStarkStep(starkStage, evidence, resolvedStarkStatus, resolvedStarkError),
  };
}

interface StarkSequencePollResult {
  status: VerificationStatus;
  error?: string;
  payload?: VerificationPayload;
}

type StarkSequencePollingContext = Pick<UseVerificationSequenceOptions, 'fetchVerification' | 'onError'> & {
  actualStarkStatusRef: RefObject<VerificationStatus>;
  sequenceAbortRef: RefObject<boolean>;
  request: VerificationRequest;
  triggerStarkVerificationRun: UseVerificationSequenceOptions['triggerStarkVerificationRun'];
};

function recordSequencePollingFailure(
  error: unknown,
  abortRef: RefObject<boolean>,
  onError: (message: string) => void,
): string {
  const message = error instanceof Error ? error.message : String(error);
  if (isVerificationClientInvalidationError(error)) {
    abortRef.current = true;
    onError(message);
  }
  return message;
}

async function pollSequenceStarkStatus({
  fetchVerification,
  onError,
  actualStarkStatusRef,
  sequenceAbortRef,
  request: view,
  triggerStarkVerificationRun,
}: StarkSequencePollingContext): Promise<StarkSequencePollResult> {
  const deadline = new AbortController();
  const expiresAt = performance.now() + STARK_POLL_TIMEOUT_MS;
  const signal = AbortSignal.any([view.signal, deadline.signal]);
  const request: VerificationRequest = {
    signal,
    readSession: (options) => {
      if (performance.now() >= expiresAt) deadline.abort();
      return signal.aborted ? null : view.readSession(options);
    },
  };
  let lastPayload: VerificationPayload | undefined;
  const stopped = Promise.withResolvers<StarkSequencePollResult>();
  const stop = () =>
    stopped.resolve({
      status: 'failed',
      ...omitUndefinedProperties({
        error: deadline.signal.aborted ? STARK_TIMEOUT_ERROR : undefined,
        payload: lastPayload,
      }),
    });
  let delayTimer: ReturnType<typeof setTimeout> | undefined;
  const timer = setTimeout(() => deadline.abort(), STARK_POLL_TIMEOUT_MS);
  signal.addEventListener('abort', stop, { once: true });

  async function poll(): Promise<StarkSequencePollResult> {
    let startRequested = false;
    let currentStatus = actualStarkStatusRef.current;
    while (isPendingStarkStatus(currentStatus)) {
      if (!request.readSession()) return { status: currentStatus };
      if (currentStatus === 'not_run' && !startRequested) {
        startRequested = true;
        try {
          await triggerStarkVerificationRun?.(request);
        } catch (error) {
          if (!request.readSession()) return { status: currentStatus };
          if (isVerificationClientInvalidationError(error)) throw error;
          console.warn('[Verify] Failed to trigger STARK verification run');
        }
        if (!request.readSession()) return { status: currentStatus };
      }

      const refreshed = await fetchVerification(request);
      if (!refreshed || !request.readSession()) return { status: currentStatus };
      lastPayload = refreshed;
      currentStatus = resolveStarkStatus(refreshed.verificationStatus, refreshed.verificationReport);
      actualStarkStatusRef.current = currentStatus;

      if (currentStatus === 'not_run' && !hasVerificationStart(request.readSession())) return { status: 'not_run' };
      if (isPendingStarkStatus(currentStatus)) {
        await Promise.race([
          new Promise<void>((resolve) => {
            delayTimer = setTimeout(resolve, STARK_POLL_INTERVAL_MS);
          }),
          stopped.promise,
        ]);
      }
    }

    return { status: currentStatus, ...omitUndefinedProperties({ payload: lastPayload }) };
  }

  try {
    return await Promise.race([stopped.promise, poll()]);
  } catch (error) {
    if (!view.readSession()) return { status: 'failed' };
    const message = recordSequencePollingFailure(error, sequenceAbortRef, onError);
    return { status: 'failed', error: message, ...omitUndefinedProperties({ payload: lastPayload }) };
  } finally {
    clearTimeout(timer);
    clearTimeout(delayTimer);
    signal.removeEventListener('abort', stop);
  }
}

async function resolveSequenceStarkResult(payload: VerificationPayload, poll: () => Promise<StarkSequencePollResult>) {
  const result = await poll();
  return { status: result.status, error: result.error, payload: result.payload || payload };
}

export function useVerificationSequence({
  data,
  t,
  fetchVerification,
  triggerStarkVerificationRun,
  onError,
  verificationStartedRef,
  beginRequest,
}: UseVerificationSequenceOptions): UseVerificationSequenceResult {
  const [verificationStarted, setVerificationStarted] = useState(false);
  const [visibleStepCount, setVisibleStepCount] = useState(0);
  const [sequenceComplete, setSequenceComplete] = useState(false);
  const [stepStatusMap, setStepStatusMap] = useState<VerificationStepMap>(pendingVerificationSteps);
  const verificationFlowRef = useRef(false);
  const sequenceAbortRef = useRef(false);
  const actualStarkStatus = resolveStarkStatus(data?.verificationStatus, data?.verificationReport);
  const actualStarkStatusRef = useRef(actualStarkStatus);

  useEffect(() => {
    verificationStartedRef.current = verificationStarted;
  }, [verificationStarted, verificationStartedRef]);

  useEffect(() => {
    actualStarkStatusRef.current = actualStarkStatus;
  }, [actualStarkStatus]);

  const resetStepStatuses = useCallback(() => {
    setStepStatusMap(pendingVerificationSteps());
    setVisibleStepCount(0);
    setSequenceComplete(false);
  }, []);

  const runVerificationSequence = useCallback(async () => {
    if (verificationFlowRef.current) {
      return;
    }

    const request = beginRequest();
    const session = request.readSession();
    if (!session || session.finalizeResult?.finalizationId !== data?.finalizationId || !data) return;
    if (actualStarkStatusRef.current === 'not_run' && !hasVerificationStart(session)) return;

    try {
      verificationFlowRef.current = true;
      sequenceAbortRef.current = false;
      setVerificationStarted(true);
      resetStepStatuses();

      // Publish the resolved stages together after the actual verifier wait.
      let resolved: { status: VerificationStatus; error: string | undefined; payload: VerificationPayload } = {
        status: actualStarkStatusRef.current,
        error: undefined,
        payload: data,
      };
      if (isPendingStarkStatus(resolved.status))
        resolved = await resolveSequenceStarkResult(data, () =>
          pollSequenceStarkStatus({
            fetchVerification,
            onError,
            actualStarkStatusRef,
            sequenceAbortRef,
            request,
            triggerStarkVerificationRun,
          }),
        );
      const { status: resolvedStarkStatus, error: resolvedStarkError, payload: resolvedPayload } = resolved;
      if (!request.readSession() || sequenceAbortRef.current) return;
      if (resolvedStarkStatus === 'not_run') {
        setVerificationStarted(false);
        return;
      }

      if (resolvedStarkError === STARK_TIMEOUT_ERROR) onError(t('pages.verify.status.timeout'));
      else publishVerificationKnowledge(resolvedPayload, session.sessionId);

      setStepStatusMap(resolveVerificationStepStatuses(resolvedPayload, resolvedStarkStatus, resolvedStarkError));
      setVisibleStepCount(4);
      setSequenceComplete(true);
    } catch {
      if (!request.readSession()) return;
      console.error('[Verify] Verification sequence failed');
      sequenceAbortRef.current = true;
      onError(t('errors.generic'));
    } finally {
      if (!request.signal.aborted) verificationFlowRef.current = false;
    }
  }, [data, onError, fetchVerification, triggerStarkVerificationRun, resetStepStatuses, beginRequest, t]);

  return {
    verificationStarted,
    visibleStepCount,
    sequenceComplete,
    stepStatusMap,
    startVerification: runVerificationSequence,
  };
}
