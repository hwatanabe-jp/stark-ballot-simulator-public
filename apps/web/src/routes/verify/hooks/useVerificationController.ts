import { useCallback, useEffect, useEffectEvent, useMemo, useRef } from 'react';
import type { UseTranslationResult } from '@stark-ballot/web/hooks/useTranslation';
import { updateLastActivityForIdentity, SESSION_HEARTBEAT_INTERVAL_MS } from '@stark-ballot/web/session';
import { notifyStoredSessionChange } from '@stark-ballot/web/session/storage';
import { ApiClientError } from '@stark-ballot/web/api/client';
import { runVerification } from '@stark-ballot/web/api/verification';
import {
  isVerificationClientInvalidationError,
  resolveVerificationClientApiError,
} from '@stark-ballot/web/verification/client-api-errors';
import { resolveCanonicalFinalizationPayload } from '@stark-ballot/web/finalize/client-finalization-result';
import { resolveStarkStatus, type VerificationPayload } from '../lib/verification-data';
import { isCurrentKnowledgeData } from '@stark-ballot/web/knowledge/admission';
import { normalizeKnowledgeData } from '@stark-ballot/web/knowledge/normalizer';
import { knowledgeItemsFromData, VERIFICATION_GATED_KEYS } from '@stark-ballot/web/knowledge';
import { browserCastOpening } from '../lib/local-cast-evidence';
import { useVerificationData } from './useVerificationData';
import { buildVerificationKnowledge, useVerificationSequence } from './useVerificationSequence';
import { hasVerificationStart, type VerificationRequest, useVerificationSession } from './useVerificationSession';

import { useVerificationObservation } from './useVerificationObservation';
import { useVerificationArtifacts } from './useVerificationArtifacts';
import { useVerificationTamperError } from './useVerificationTamperError';

function verificationViewFacts(data: VerificationPayload | null) {
  if (!data)
    return {
      actualStarkStatus: resolveStarkStatus(undefined, undefined),
      hasCheckPending: false,
      showBotTab: false,
      verificationChecks: undefined,
    };
  return {
    actualStarkStatus: resolveStarkStatus(data.verificationStatus, data.verificationReport),
    hasCheckPending:
      data.verificationChecks?.some((check) => check.status === 'pending' || check.status === 'running') ?? false,
    showBotTab: data.scenarioId === 'S3' || data.scenarioId === 'S4',
    verificationChecks: data.verificationChecks,
  };
}

interface VerificationAccessState {
  loading: boolean;
  error: string | null;
  data: VerificationPayload | null;
  hasVerificationContinuationAuthority: boolean;
  actualStarkStatus: ReturnType<typeof resolveStarkStatus>;
}

function isDirectVerificationAccessBlocked(state: VerificationAccessState): boolean {
  if (state.loading || state.error || !state.data) return false;
  return !state.hasVerificationContinuationAuthority && state.actualStarkStatus === 'not_run';
}

export function useVerificationController(t: UseTranslationResult['t']) {
  const view = useVerificationSession();
  const verificationStartedRef = useRef(false);
  const { beginRequest, sessionError } = view;
  const resolveSessionErrorMessage = useCallback(() => t(sessionError()), [t, sessionError]);
  const { data, loading, serverValidated, error, fail, fetchVerification } = useVerificationData({
    beginRequest,
    resolveSessionErrorMessage,
  });

  const handleFatalVerificationInvalidation = useCallback(
    (error: unknown) => {
      if (isVerificationClientInvalidationError(error)) fail(error.message);
    },
    [fail],
  );

  const triggerStarkVerificationRun = useCallback(
    async (request: VerificationRequest) => {
      const session = request.readSession();
      if (!session) {
        throw new Error(resolveSessionErrorMessage());
      }
      const finalization = resolveCanonicalFinalizationPayload(session.finalizeResult);
      if (!finalization) {
        throw new Error(resolveSessionErrorMessage());
      }

      try {
        if (!hasVerificationStart(session)) return;
        await runVerification(session, finalization.finalizationId, { signal: request.signal });
      } catch (error) {
        if (!request.readSession()) return;
        if (!(error instanceof ApiClientError)) {
          throw error;
        }
        const resolvedError = resolveVerificationClientApiError({
          rawBody: error.responseBody,
          responseStatus: error.status,
          responseStatusText: error.statusText,
          sessionIdentity: session,
          resolveSessionErrorMessage,
          fallbackMessage: `Verification run request failed: ${error.status}`,
        });
        handleFatalVerificationInvalidation(resolvedError);
        throw resolvedError;
      }
    },
    [handleFatalVerificationInvalidation, resolveSessionErrorMessage],
  );

  const fetchOnMount = useEffectEvent(() => {
    void fetchVerification(beginRequest()).catch(() => {
      // The request publishes errors for its mounted owner.
    });
  });
  useEffect(() => {
    fetchOnMount();
  }, []);

  const { verificationStarted, visibleStepCount, sequenceComplete, stepStatusMap, startVerification } =
    useVerificationSequence({
      data,
      t,
      fetchVerification,
      beginRequest,
      triggerStarkVerificationRun,
      onError: fail,
      verificationStartedRef,
    });

  const { actualStarkStatus, hasCheckPending, showBotTab, verificationChecks } = verificationViewFacts(data);
  const directAccessBlocked = isDirectVerificationAccessBlocked({
    loading,
    error,
    data,
    hasVerificationContinuationAuthority: view.canContinue,
    actualStarkStatus,
  });

  useEffect(() => {
    if (loading || error || !data || !serverValidated) {
      return;
    }
    if (verificationStartedRef.current || verificationStarted) {
      return;
    }
    if (directAccessBlocked) {
      return;
    }
    void startVerification();
  }, [loading, error, data, serverValidated, verificationStarted, startVerification, directAccessBlocked]);

  useEffect(() => {
    const request = beginRequest();
    const heartbeat = () => {
      if (request.signal.aborted) return;
      const session = request.readSession();
      if (session) updateLastActivityForIdentity(session);
      else notifyStoredSessionChange();
    };
    heartbeat();
    const interval = window.setInterval(heartbeat, SESSION_HEARTBEAT_INTERVAL_MS);
    return () => window.clearInterval(interval);
  }, [beginRequest]);

  const tamperError = useVerificationTamperError(data, beginRequest);

  const download = useVerificationArtifacts({
    data,
    expectedSessionId: beginRequest().readSession()?.sessionId,
    beginRequest,
    resolveSessionErrorMessage,
    handleFatalVerificationInvalidation,
    t,
  });

  const knowledgeItems = useMemo(() => {
    if (!serverValidated || !verificationStarted || error || !data) return [];
    const session = beginRequest().readSession();
    if (!session) return [];
    const { choice, random } = browserCastOpening(session);
    const knowledge = normalizeKnowledgeData({
      ...data,
      vote: choice,
      rand: random,
      receiptPublication: session.finalizeResult?.receiptPublication,
      proofBundleStatus: download.downloaded ? 'downloaded' : 'not_downloaded',
    });
    for (const key of VERIFICATION_GATED_KEYS) delete knowledge[key];
    if (sequenceComplete) Object.assign(knowledge, buildVerificationKnowledge(data));
    return isCurrentKnowledgeData(knowledge) ? knowledgeItemsFromData(knowledge) : [];
  }, [data, download.downloaded, error, beginRequest, sequenceComplete, serverValidated, verificationStarted]);

  useVerificationObservation({
    data,
    sequenceComplete,
    hasCheckPending,
    serverValidated,
    verificationStatus: actualStarkStatus,
    beginRequest,
  });

  return {
    knowledgeItems,
    tamperError,
    download,
    data,
    loading,
    error,
    verificationStarted,
    visibleStepCount,
    sequenceComplete,
    stepStatusMap,
    showBotTab,
    verificationChecks,
    directAccessBlocked,
  };
}
