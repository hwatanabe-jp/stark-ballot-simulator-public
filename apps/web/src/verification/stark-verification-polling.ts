import { ApiClientError } from '@stark-ballot/web/api/client';
import { getVerification } from '@stark-ballot/web/api/verification';
import { clearSession, getSessionData, type SessionIdentity } from '@stark-ballot/web/session';
import {
  clearClientFinalizedProjection,
  clearClientSessionAuthority,
} from '@stark-ballot/web/finalize/client-finalization-boundary';
import { resolveCanonicalFinalizationPayload } from '@stark-ballot/web/finalize/client-finalization-result';
import {
  isCapabilityLossErrorCode,
  isFailClosedFinalizationErrorCode,
} from '@stark-ballot/api-contract/errors/apiErrorGuards';
import { VERIFICATION_STATUS_VALUES, type VerificationStatus } from '@stark-ballot/verification/shared/types';

import { isBrowserTestMode } from '@stark-ballot/runtime-config/env/browserRuntime';
import type { VerificationResource } from '@stark-ballot/api-contract/schemas/verification';
import { readStandardApiErrorCode, readStandardApiErrorMessage } from '@stark-ballot/web/api/responseAdmission';

export const STARK_POLL_INTERVAL_MS = isBrowserTestMode() ? 50 : 500;
export const STARK_POLL_TIMEOUT_MS = isBrowserTestMode() ? 500 : 30_000;

const ALLOWED_STATUS_SET = new Set<VerificationStatus>(VERIFICATION_STATUS_VALUES);

type StarkVerificationSnapshot = {
  sessionId: string;
  finalizationId: string;
  status: VerificationStatus;
  payload: VerificationResource;
  receivedAt: number;
};

type StarkVerificationListener = () => void;

type PollingState = {
  identity: SessionIdentity;
  finalizationId: string;
  intervalMs: number;
  timeoutMs: number;
  startedAt: number;
  cancelled: boolean;
  timeoutId?: number;
};

type PollingOptions = {
  sessionId: string;
  finalizationId: string;
  intervalMs?: number;
  timeoutMs?: number;
};

class StarkPollingError extends Error {
  readonly fatal: boolean;
  readonly code?: string;

  constructor(message: string, fatal: boolean, code?: string) {
    super(message);
    this.name = 'StarkPollingError';
    this.fatal = fatal;
    if (code !== undefined) {
      this.code = code;
    }
  }
}

let pollingState: PollingState | null = null;
let latestSnapshot: { identity: SessionIdentity; snapshot: StarkVerificationSnapshot } | null = null;
const listeners = new Set<StarkVerificationListener>();

function notifySnapshot(identity: SessionIdentity, snapshot: StarkVerificationSnapshot): void {
  latestSnapshot = { identity, snapshot };
  for (const listener of listeners) {
    listener();
  }
}

function normalizeStatus(value: unknown): VerificationStatus | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  if (ALLOWED_STATUS_SET.has(value as VerificationStatus)) {
    return value as VerificationStatus;
  }
  return undefined;
}

function resolveStatusFromPayload(payload: VerificationResource): VerificationStatus {
  if (payload.availability !== 'available') {
    return 'failed';
  }
  const verificationStatus = normalizeStatus(payload.verifierResult.status);
  if (verificationStatus === 'running' || verificationStatus === 'not_run') {
    return verificationStatus;
  }
  const reportStatus = normalizeStatus(payload.verifierResult.report?.status);
  if (reportStatus) {
    return reportStatus;
  }
  return verificationStatus ?? 'not_run';
}

function resolvePollingRequestError(error: unknown): unknown {
  if (!(error instanceof ApiClientError)) return error;
  const errorCode = readStandardApiErrorCode(error.responseBody);
  const fatal = error.status === 401 || error.status === 403 || error.status === 404;
  const resolvedMessage = readStandardApiErrorMessage(error.responseBody) ?? errorCode ?? error.statusText;
  return new StarkPollingError(resolvedMessage || 'Verification API error', fatal, errorCode);
}

function scheduleNextPoll(state: PollingState, poll: () => Promise<void>): void {
  if (!ownsPollingState(state)) {
    return;
  }
  const intervalMs = resolveNextInterval(state.intervalMs);
  state.timeoutId = window.setTimeout(() => {
    void poll();
  }, intervalMs);
}

function clearPollingState(state: PollingState): void {
  if (state.timeoutId) {
    window.clearTimeout(state.timeoutId);
  }
  state.cancelled = true;
}

function isPollingActive(state: PollingState | null): boolean {
  return Boolean(state && !state.cancelled);
}

function finalizePolling(state: PollingState): void {
  clearPollingState(state);
  if (pollingState === state) {
    pollingState = null;
  }
}

function activeSession(sessionId: string, finalizationId: string) {
  const session = getSessionData();
  const finalization = resolveCanonicalFinalizationPayload(session?.finalizeResult);
  return session?.sessionId === sessionId && finalization?.finalizationId === finalizationId ? session : null;
}

function ownsPollingState(state: PollingState): boolean {
  if (pollingState !== state || state.cancelled) return false;
  if (
    activeSession(state.identity.sessionId, state.finalizationId)?.capabilityToken === state.identity.capabilityToken
  ) {
    return true;
  }
  finalizePolling(state);
  return false;
}

function clearClientStateForFatalPollingError(identity: SessionIdentity, error: StarkPollingError): void {
  if (isFailClosedFinalizationErrorCode(error.code)) {
    clearClientFinalizedProjection(identity);
    return;
  }

  if (isCapabilityLossErrorCode(error.code) || error.code === 'SESSION_NOT_FOUND') {
    clearClientSessionAuthority(identity);
    return;
  }

  clearSession();
}

function resolveNextInterval(baseIntervalMs: number): number {
  let nextInterval = baseIntervalMs;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    nextInterval = Math.max(nextInterval, 5000);
  }
  if (typeof document !== 'undefined' && document.hidden) {
    nextInterval = Math.max(nextInterval, 2000);
  }
  return nextInterval;
}

function handlePollingFailure(state: PollingState, error: unknown, poll: () => Promise<void>): void {
  if (error instanceof StarkPollingError && error.fatal) {
    clearClientStateForFatalPollingError(state.identity, error);
    finalizePolling(state);
    return;
  }
  scheduleNextPoll(state, poll);
}

/**
 * Start polling the verification resource for the given session until STARK verification completes or times out.
 * Stops automatically when the session disappears, a terminal status arrives, or a fatal error occurs.
 * Applies a slower interval when the tab is hidden or offline to reduce background load.
 */
export function startStarkVerificationPolling(options: PollingOptions): void {
  if (
    !options.sessionId ||
    typeof options.sessionId !== 'string' ||
    !options.finalizationId ||
    typeof options.finalizationId !== 'string'
  ) {
    return;
  }
  if (typeof window === 'undefined') {
    return;
  }
  const session = activeSession(options.sessionId, options.finalizationId);
  if (!session) {
    return;
  }

  if (
    pollingState &&
    pollingState.identity.sessionId === session.sessionId &&
    pollingState.identity.capabilityToken === session.capabilityToken &&
    pollingState.finalizationId === options.finalizationId &&
    isPollingActive(pollingState)
  ) {
    return;
  }

  if (pollingState) {
    clearPollingState(pollingState);
  }
  if (
    latestSnapshot &&
    (latestSnapshot.identity.sessionId !== session.sessionId ||
      latestSnapshot.identity.capabilityToken !== session.capabilityToken ||
      latestSnapshot.snapshot.finalizationId !== options.finalizationId)
  ) {
    latestSnapshot = null;
  }

  const state: PollingState = {
    identity: { sessionId: session.sessionId, capabilityToken: session.capabilityToken },
    finalizationId: options.finalizationId,
    intervalMs: options.intervalMs ?? STARK_POLL_INTERVAL_MS,
    timeoutMs: options.timeoutMs ?? STARK_POLL_TIMEOUT_MS,
    startedAt: Date.now(),
    cancelled: false,
  };
  pollingState = state;

  const poll = async () => {
    if (!ownsPollingState(state)) {
      return;
    }
    if (Date.now() - state.startedAt >= state.timeoutMs) {
      finalizePolling(state);
      return;
    }
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      scheduleNextPoll(state, poll);
      return;
    }

    try {
      const payload = await getVerification(state.identity, state.finalizationId);
      if (!ownsPollingState(state)) return;
      const status = resolveStatusFromPayload(payload);
      notifySnapshot(state.identity, {
        sessionId: state.identity.sessionId,
        finalizationId: state.finalizationId,
        status,
        payload,
        receivedAt: Date.now(),
      });

      if (status === 'running' || status === 'not_run') {
        scheduleNextPoll(state, poll);
        return;
      }

      finalizePolling(state);
    } catch (error) {
      if (ownsPollingState(state)) handlePollingFailure(state, resolvePollingRequestError(error), poll);
    }
  };

  void poll();
}

/**
 * Stop any in-flight STARK verification polling.
 */
export function stopStarkVerificationPolling(): void {
  if (!pollingState) {
    return;
  }
  finalizePolling(pollingState);
}

/**
 * Subscribe to verification snapshots emitted by the background poller.
 */
export function subscribeStarkVerificationSnapshot(listener: StarkVerificationListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Return the most recent snapshot from the background poller, if any.
 */
export function getStarkVerificationSnapshot(
  expectedIdentity?: SessionIdentity | null,
): StarkVerificationSnapshot | null {
  if (!latestSnapshot) return null;
  const { identity, snapshot } = latestSnapshot;
  if (activeSession(identity.sessionId, snapshot.finalizationId)?.capabilityToken !== identity.capabilityToken) {
    latestSnapshot = null;
    return null;
  }
  if (
    expectedIdentity !== undefined &&
    (expectedIdentity?.sessionId !== identity.sessionId ||
      expectedIdentity.capabilityToken !== identity.capabilityToken)
  )
    return null;
  return snapshot;
}
