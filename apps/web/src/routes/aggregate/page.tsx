'use client';

import { useState, useEffect, useCallback, useRef, type Dispatch, type SetStateAction } from 'react';
import type { UseTranslationResult } from '@stark-ballot/web/hooks/useTranslation';
import { finalizationFailureMessage } from '@stark-ballot/web/finalize/finalization-failure-message';
import type { SessionIdentity } from '@stark-ballot/web/session';
import type { SessionData } from '@stark-ballot/web/session/types';
import { FinalizeButton, TamperScenarioSelector, type ScenarioId } from '@stark-ballot/web/components/aggregate';
import { useTranslation } from '@stark-ballot/web/hooks';
import {
  captureSessionIdentity,
  getSessionData,
  getSessionDataForIdentity,
  isSessionReplacedForIdentity,
  isSessionReplaced,
  saveSessionDataForIdentity,
  SESSION_STORAGE_KEY,
} from '@stark-ballot/web/session';
import {
  getKnowledgeValue,
  mergeKnowledgeFromApi,
  saveKnowledgeData,
  VERIFICATION_GATED_KEYS,
} from '@stark-ballot/web/knowledge';
import { Button } from '@stark-ballot/web/components/ui/Button';
import { TurnstileWidget } from '@stark-ballot/web/components/security/TurnstileWidget';
import { isBrowserTurnstileRequiredForAction } from '@stark-ballot/web/components/security/turnstilePolicy';
import {
  clearClientFinalizedProjection,
  clearClientSessionAuthority,
} from '@stark-ballot/web/finalize/client-finalization-boundary';
import {
  projectFinalizationResourceToClientSnapshot,
  projectClientFinalizationSnapshotForKnowledge,
  type ClientFinalizationSnapshot,
} from '@stark-ballot/web/finalize/client-finalization-result';
import {
  fetchCurrentFinalization,
  resolveFinalizationStatusErrorCode,
  startFinalization,
} from '@stark-ballot/web/api/finalizations';
import type { FinalizationResource } from '@stark-ballot/api-contract/schemas/finalizations';
import { resolveApiClientErrorCode } from '@stark-ballot/web/api/client';
import { useAppRouter } from '@stark-ballot/web/navigation/appNavigation';
import { omitUndefinedProperties } from '@stark-ballot/validation/definedProperties';
import '@stark-ballot/web/components/aggregate/AggregationViews.css';

type FinalizationPhase = 'idle' | 'submitting' | 'pending' | 'running' | 'succeeded' | 'terminal-failure' | 'failed';

const knowledgeOptions = (expectedSessionId: string | undefined, omitKeys?: typeof VERIFICATION_GATED_KEYS) =>
  omitUndefinedProperties({
    omitKeys,
    expectedSessionId,
  });

interface FinalizationBinding {
  t: UseTranslationResult['t'];
  router: ReturnType<typeof useAppRouter>;
  expectedSessionIdentity: SessionIdentity | null;
  expectedSessionId: string | undefined;
  getExpectedSession: () => SessionData | null;
  resolveSessionErrorMessage: () => string;
}

function initialFinalizationError(identity: SessionIdentity | null, t: UseTranslationResult['t']): string | null {
  return isSessionReplacedForIdentity(identity) || isSessionReplaced()
    ? t('pages.aggregate.errors.sessionReplaced')
    : null;
}

function useFinalizationLifecycle({
  t,
  router,
  expectedSessionIdentity,
  expectedSessionId,
  resolveSessionErrorMessage,
}: FinalizationBinding) {
  const [error, setError] = useState<string | null>(() => initialFinalizationError(expectedSessionIdentity, t));
  const [phase, setPhase] = useState<FinalizationPhase>(error ? 'failed' : 'idle');
  const showResult = useCallback(
    (finalizationResult: ClientFinalizationSnapshot): void => {
      setPhase('succeeded');
      mergeKnowledgeFromApi(
        projectClientFinalizationSnapshotForKnowledge(finalizationResult),
        knowledgeOptions(expectedSessionId, VERIFICATION_GATED_KEYS),
      );
      saveSessionDataForIdentity(expectedSessionIdentity, {
        finalizeResult: finalizationResult,
        phase: 'verifying',
      });
      router.push('/result');
    },
    [expectedSessionId, expectedSessionIdentity, router],
  );

  const handleMissingFinalizeResult = useCallback(
    (context: string): void => {
      console.error(`[AggregatePage] Finalization result missing (${context}).`);
      setError(t('errors.generic'));
      setPhase('failed');
    },
    [t],
  );

  const handleMissingSession = useCallback((): void => {
    clearClientSessionAuthority(expectedSessionIdentity);
    setError(resolveSessionErrorMessage());
    setPhase('failed');
  }, [expectedSessionIdentity, resolveSessionErrorMessage]);

  const handleTerminalFailure = useCallback(
    (resource: Extract<FinalizationResource, { status: 'failed' | 'timeout' }>): void => {
      clearClientFinalizedProjection(expectedSessionIdentity);
      setPhase('terminal-failure');

      setError(finalizationFailureMessage(resource, t));
    },
    [expectedSessionIdentity, t],
  );

  const handleSucceededResource = useCallback(
    (resource: Extract<FinalizationResource, { status: 'succeeded' }>, context: string): void => {
      const canonicalFinalizationResult = projectFinalizationResourceToClientSnapshot(resource);
      if (!canonicalFinalizationResult) {
        clearClientFinalizedProjection(expectedSessionIdentity);
        handleMissingFinalizeResult(context);
        return;
      }
      showResult(canonicalFinalizationResult);
    },
    [expectedSessionIdentity, handleMissingFinalizeResult, showResult],
  );

  const applyFinalizationResource = useCallback(
    (resource: FinalizationResource): void => {
      switch (resource.status) {
        case 'pending':
        case 'running':
          setPhase(resource.status);
          setError(null);
          saveSessionDataForIdentity(expectedSessionIdentity, { phase: 'finalizing' });
          return;
        case 'succeeded':
          handleSucceededResource(resource, 'current-finalization');
          return;
        case 'failed':
        case 'timeout':
          handleTerminalFailure(resource);
          return;
      }
    },
    [expectedSessionIdentity, handleSucceededResource, handleTerminalFailure],
  );

  return {
    error,
    setError,
    phase,
    setPhase,
    applyFinalizationResource,
    handleMissingSession,
  };
}

function isTerminalFinalization(resource: FinalizationResource): boolean {
  return resource.status === 'succeeded' || resource.status === 'failed' || resource.status === 'timeout';
}

type CurrentFinalizationOptions = Pick<FinalizationBinding, 't' | 'getExpectedSession' | 'resolveSessionErrorMessage'> &
  Pick<
    ReturnType<typeof useFinalizationLifecycle>,
    'applyFinalizationResource' | 'handleMissingSession' | 'phase' | 'setError' | 'setPhase'
  >;

function useCurrentFinalization({
  t,
  getExpectedSession,
  resolveSessionErrorMessage,
  applyFinalizationResource,
  handleMissingSession,
  phase,
  setError,
  setPhase,
}: CurrentFinalizationOptions): void {
  useEffect(() => {
    const sessionData = getExpectedSession();
    if (!sessionData?.sessionId) {
      return;
    }

    let cancelled = false;
    const controller = new AbortController();

    const restoreFinalization = async () => {
      try {
        const resource = await fetchCurrentFinalization(sessionData, {
          signal: controller.signal,
        });
        if (cancelled) {
          return;
        }
        if (!getExpectedSession()) {
          setError(t('pages.aggregate.errors.sessionReplaced'));
          setPhase('failed');
          return;
        }

        if (!resource) {
          return;
        }
        applyFinalizationResource(resource);
      } catch (err) {
        if (!cancelled && resolveFinalizationStatusErrorCode(err) === 'SESSION_NOT_FOUND') {
          handleMissingSession();
          return;
        }
        if (!cancelled) {
          console.error('[AggregatePage] Restore status error:', err);
        }
      }
    };

    void restoreFinalization();

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [applyFinalizationResource, getExpectedSession, handleMissingSession, setError, setPhase, t]);

  // Poll for finalization status when in queued/running phase
  useEffect(() => {
    if (phase !== 'pending' && phase !== 'running') {
      return;
    }

    const controller = new AbortController();
    let timeoutId: number | null = null;
    const isPollingStopped = (): boolean => controller.signal.aborted;
    const sessionData = getExpectedSession();
    if (!sessionData?.sessionId) {
      timeoutId = window.setTimeout(() => {
        if (isPollingStopped()) {
          return;
        }
        setError(resolveSessionErrorMessage());
        setPhase('failed');
      }, 0);
      return () => {
        controller.abort();
        if (timeoutId) {
          window.clearTimeout(timeoutId);
        }
      };
    }

    const handlePollingFailure = (err: unknown) => {
      if (isPollingStopped()) {
        return;
      }
      if (resolveFinalizationStatusErrorCode(err) === 'SESSION_NOT_FOUND') {
        handleMissingSession();
        return;
      }
      console.error('[AggregatePage] Poll error:', err);
      timeoutId = window.setTimeout(() => void poll(), 3000);
    };
    const poll = async () => {
      if (isPollingStopped()) return;
      if (!getExpectedSession()) {
        setError(t('pages.aggregate.errors.sessionReplaced'));
        setPhase('failed');
        return;
      }

      try {
        const resource = await fetchCurrentFinalization(sessionData, {
          signal: controller.signal,
        });
        if (isPollingStopped()) return;
        if (!getExpectedSession()) {
          setError(t('pages.aggregate.errors.sessionReplaced'));
          setPhase('failed');
          return;
        }

        if (!resource) {
          return;
        }
        applyFinalizationResource(resource);
        if (isTerminalFinalization(resource)) {
          return;
        }

        // Continue polling
        timeoutId = window.setTimeout(() => void poll(), 1500);
      } catch (err) {
        handlePollingFailure(err);
      }
    };

    void poll();

    return () => {
      controller.abort();
      if (timeoutId) {
        window.clearTimeout(timeoutId);
      }
    };
  }, [
    getExpectedSession,
    applyFinalizationResource,
    handleMissingSession,
    phase,
    resolveSessionErrorMessage,
    setError,
    setPhase,
    t,
  ]);
}

interface FinalizationSubmissionAdmission {
  getExpectedSession: () => SessionData | null;
  resolveSessionErrorMessage: () => string;
  t: UseTranslationResult['t'];
  selectedScenario: ScenarioId | null;
  requireFinalizeTurnstile: boolean;
  turnstileToken: string | null;
  setError: Dispatch<SetStateAction<string | null>>;
  setPhase: Dispatch<SetStateAction<FinalizationPhase>>;
}

function admitFinalizationSubmission({
  getExpectedSession,
  resolveSessionErrorMessage,
  t,
  selectedScenario,
  requireFinalizeTurnstile,
  turnstileToken,
  setError,
  setPhase,
}: FinalizationSubmissionAdmission) {
  const sessionData = getExpectedSession();
  if (!sessionData?.sessionId) {
    setError(resolveSessionErrorMessage());
    setPhase('failed');
    return null;
  }

  if (!selectedScenario) {
    setError(t('pages.aggregate.errors.scenarioRequired'));
    return null;
  }

  if (requireFinalizeTurnstile && !turnstileToken) {
    setError(t('errors.captchaFailed'));
    return null;
  }

  return { sessionData, scenarioId: selectedScenario };
}

function useAggregationController(t: UseTranslationResult['t'], router: ReturnType<typeof useAppRouter>) {
  const [selectedScenario, setSelectedScenario] = useState<ScenarioId | null>(
    () => getKnowledgeValue('scenarioId') ?? null,
  );
  const [turnstileToken, setTurnstileToken] = useState<string | null>(null);
  const requireFinalizeTurnstile = isBrowserTurnstileRequiredForAction('finalize');
  const [expectedSessionIdentity] = useState(() => captureSessionIdentity(getSessionData()));
  const submissionControllerRef = useRef<AbortController | null>(null);
  const expectedSessionId = expectedSessionIdentity?.sessionId;

  const getExpectedSession = useCallback(
    () => getSessionDataForIdentity(expectedSessionIdentity),
    [expectedSessionIdentity],
  );

  const resolveSessionErrorMessage = useCallback(
    (): string =>
      isSessionReplacedForIdentity(expectedSessionIdentity) || isSessionReplaced()
        ? t('pages.aggregate.errors.sessionReplaced')
        : t('pages.aggregate.errors.sessionNotFound'),
    [expectedSessionIdentity, t],
  );

  const { error, setError, phase, setPhase, applyFinalizationResource, handleMissingSession } =
    useFinalizationLifecycle({
      t,
      router,
      expectedSessionIdentity,
      expectedSessionId,
      getExpectedSession,
      resolveSessionErrorMessage,
    });

  useEffect(() => {
    return () => {
      submissionControllerRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    const handleStorage = (event: StorageEvent) => {
      if (event.key !== SESSION_STORAGE_KEY) {
        return;
      }
      if (!isSessionReplacedForIdentity(expectedSessionIdentity)) {
        return;
      }
      setError(t('pages.aggregate.errors.sessionReplaced'));
      setPhase('failed');
    };

    window.addEventListener('storage', handleStorage);
    return () => {
      window.removeEventListener('storage', handleStorage);
    };
  }, [expectedSessionIdentity, setError, setPhase, t]);

  const handleScenarioChange = useCallback(
    (scenarioId: ScenarioId): void => {
      if (isSessionReplacedForIdentity(expectedSessionIdentity)) {
        setError(t('pages.aggregate.errors.sessionReplaced'));
        setPhase('failed');
        return;
      }
      setSelectedScenario(scenarioId);
      saveKnowledgeData({ scenarioId }, knowledgeOptions(expectedSessionId));
    },
    [expectedSessionId, expectedSessionIdentity, setError, setPhase, t],
  );

  useCurrentFinalization({
    t,
    getExpectedSession,
    resolveSessionErrorMessage,
    applyFinalizationResource,
    handleMissingSession,
    phase,
    setError,
    setPhase,
  });

  const handleFinalize = useCallback(async () => {
    if (submissionControllerRef.current) return;
    const ready = admitFinalizationSubmission({
      getExpectedSession,
      resolveSessionErrorMessage,
      t,
      selectedScenario,
      requireFinalizeTurnstile,
      turnstileToken,
      setError,
      setPhase,
    });
    if (!ready) return;
    const { sessionData, scenarioId } = ready;

    const controller = new AbortController();
    submissionControllerRef.current = controller;
    setPhase('submitting');
    setError(null);

    const handleRequestFailure = (requestError: unknown): void => {
      if (controller.signal.aborted) return;
      const errorCode = resolveApiClientErrorCode(requestError);
      if (errorCode === 'CAPTCHA_FAILED') {
        setError(t('errors.captchaFailed'));
        setTurnstileToken(null);
        setPhase('idle');
        return;
      }
      throw requestError;
    };
    const handleFinalizeFailure = (err: unknown): void => {
      if (controller.signal.aborted) return;
      console.error('[AggregatePage] Finalize error:', err);
      setError(err instanceof Error ? err.message : t('errors.generic'));
      setPhase('failed');
    };

    try {
      let result;
      try {
        result = await startFinalization(
          sessionData,
          {
            scenarioId,
            ...(turnstileToken ? { turnstileToken } : {}),
          },
          { signal: controller.signal },
        );
      } catch (requestError) {
        handleRequestFailure(requestError);
        return;
      }

      if (controller.signal.aborted) return;
      if (!getExpectedSession()) {
        setError(resolveSessionErrorMessage());
        setPhase('failed');
        return;
      }
      applyFinalizationResource(result.data);
    } catch (err) {
      handleFinalizeFailure(err);
    } finally {
      if (submissionControllerRef.current === controller) submissionControllerRef.current = null;
    }
  }, [
    getExpectedSession,
    selectedScenario,
    turnstileToken,
    requireFinalizeTurnstile,
    t,
    applyFinalizationResource,
    resolveSessionErrorMessage,
    setError,
    setPhase,
  ]);

  return {
    selectedScenario,
    handleScenarioChange,
    turnstileToken,
    setTurnstileToken,
    requireFinalizeTurnstile,
    error,
    phase,
    handleFinalize,
    startOver: () => {
      clearClientSessionAuthority(expectedSessionIdentity);
      router.push('/');
    },
  };
}

export default function AggregatePage(): React.ReactElement {
  const { t } = useTranslation();
  const router = useAppRouter();
  const {
    selectedScenario,
    handleScenarioChange,
    turnstileToken,
    setTurnstileToken,
    requireFinalizeTurnstile,
    error,
    phase,
    handleFinalize,
    startOver,
  } = useAggregationController(t, router);
  const waiting = phase === 'pending' || phase === 'running';
  const showControls = !waiting && phase !== 'terminal-failure' && phase !== 'succeeded';
  const isProcessing = phase === 'submitting';

  return (
    <div className="aggregate-page">
      <div className="page-intro">
        <h1 className="page-title">{t('pages.aggregate.title')}</h1>
        {showControls && <p>{t('pages.aggregate.description')}</p>}
      </div>

      {waiting && (
        <div className="aggregate-status" role="status" data-testid="finalization-status">
          <progress aria-hidden="true" />
          {phase === 'pending' ? t('pages.aggregate.pending') : t('pages.aggregate.running')}
        </div>
      )}

      {phase === 'terminal-failure' && (
        <div className="aggregate-controls">
          <p className="aggregate-error" role="alert">
            {error}
          </p>
          <Button variant="secondary" onClick={startOver}>
            {t('actions.reset')}
          </Button>
        </div>
      )}

      {showControls && (
        <div className="aggregate-controls">
          <section aria-labelledby="aggregate-scenarios-title">
            <div className="aggregate-section-heading">
              <h2 id="aggregate-scenarios-title">{t('pages.aggregate.scenarios.cardTitle')}</h2>
              <p>{t('pages.aggregate.scenarios.description')}</p>
            </div>
            <TamperScenarioSelector value={selectedScenario} onChange={handleScenarioChange} disabled={isProcessing} />
          </section>

          {requireFinalizeTurnstile && (
            <div className="aggregate-captcha">
              <TurnstileWidget action="finalize" onTokenChange={setTurnstileToken} disabled={isProcessing} />
            </div>
          )}

          {error && (
            <p className="aggregate-error" role="alert">
              {error}
            </p>
          )}

          <div className="aggregate-actions">
            <FinalizeButton
              onClick={() => {
                void handleFinalize();
              }}
              disabled={!selectedScenario || (requireFinalizeTurnstile && !turnstileToken) || isProcessing}
              loading={phase === 'submitting'}
              className="aggregate-start"
            />
          </div>
        </div>
      )}
    </div>
  );
}
