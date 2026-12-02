'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

import type { VerificationRequest } from './useVerificationSession';
import type { SessionIdentity } from '@stark-ballot/web/session';
import {
  getKnowledgeValue,
  mergeKnowledgeFromApi,
  saveKnowledgeData,
  VERIFICATION_GATED_KEYS,
} from '@stark-ballot/web/knowledge';
import { getVerification } from '@stark-ballot/web/api/verification';
import { ApiClientError } from '@stark-ballot/web/api/client';
import {
  getStarkVerificationSnapshot,
  subscribeStarkVerificationSnapshot,
} from '@stark-ballot/web/verification/stark-verification-polling';
import { resolveCanonicalFinalizationPayload } from '@stark-ballot/web/finalize/client-finalization-result';
import {
  resolveVerificationClientApiError,
  resolveVerificationUnavailableError,
} from '@stark-ballot/web/verification/client-api-errors';
import type { VerificationPayload } from '../lib/verification-data';
import { projectVerificationResource, resolveBundleCandidate } from '../lib/verification-data';
import {
  admitVerificationResourceSnapshot,
  type VerificationReadResult,
} from '@stark-ballot/web/api/verification-read';
import { readPublicRuntimeEnv } from '@stark-ballot/runtime-config/env/public-runtime-config';
import { resolveConfiguredSthSources } from '@stark-ballot/web/api/sthSources';

interface UseVerificationDataOptions {
  beginRequest: () => VerificationRequest;
  resolveSessionErrorMessage: () => string;
}

function resolveFailClosedResourceError(
  availability: 'unavailable' | 'corrupt',
  message: string,
  responseStatus: number,
  sessionIdentity: SessionIdentity | null,
): Error {
  return resolveVerificationUnavailableError({
    code: availability === 'unavailable' ? 'VERIFICATION_UNAVAILABLE' : 'INVALID_VERIFICATION_ARTIFACT',
    message,
    responseStatus,
    sessionIdentity,
  });
}

function projectForView(resource: VerificationReadResult, readSession: VerificationRequest['readSession']) {
  const current = readSession({ bindCastEvidence: true });
  if (!current) return null;
  return projectVerificationResource(resource, current, {
    sthSourcesConfigured: resolveConfiguredSthSources(readPublicRuntimeEnv).length > 0,
  });
}

function resolveInitialVerificationSnapshot(readSession: VerificationRequest['readSession']) {
  const session = readSession();
  const initialSnapshot = session && getStarkVerificationSnapshot(session);
  const finalization = resolveCanonicalFinalizationPayload(session?.finalizeResult);
  if (
    !initialSnapshot ||
    session?.sessionId !== initialSnapshot.sessionId ||
    finalization?.finalizationId !== initialSnapshot.finalizationId
  ) {
    return { data: null, receivedAt: 0 };
  }
  const resource = admitVerificationResourceSnapshot(initialSnapshot.payload, finalization.finalizationId);
  const projection = projectForView(resource, readSession);
  return {
    data: projection?.availability === 'available' ? projection.data : null,
    receivedAt: initialSnapshot.receivedAt,
  };
}

function saveVerificationKnowledge(parsed: VerificationPayload, sessionId: string): void {
  // Save verification data to knowledge store
  mergeKnowledgeFromApi(
    { ...parsed },
    {
      omitKeys: VERIFICATION_GATED_KEYS,
      expectedSessionId: sessionId,
    },
  );
  // Set proof bundle status when verification data is available
  if (resolveBundleCandidate(parsed, sessionId)) {
    const currentBundleStatus = getKnowledgeValue('proofBundleStatus');
    if (currentBundleStatus !== 'downloaded') {
      saveKnowledgeData(
        { proofBundleStatus: currentBundleStatus ?? 'not_downloaded' },
        { expectedSessionId: sessionId },
      );
    }
  }
}

export function useVerificationData({ beginRequest, resolveSessionErrorMessage }: UseVerificationDataOptions) {
  const [initial] = useState(() => resolveInitialVerificationSnapshot(beginRequest().readSession));
  const [loading, setLoading] = useState(true);
  const [validatedFinalizationId, setValidatedFinalizationId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<VerificationPayload | null>(initial.data);
  const latestSnapshotAtRef = useRef(initial.receivedAt);

  const fail = useCallback((message: string) => {
    setData(null);
    setValidatedFinalizationId(null);
    setError(message);
    setLoading(false);
  }, []);

  useEffect(() => {
    const request = beginRequest();
    return subscribeStarkVerificationSnapshot(() => {
      const session = request.readSession();
      if (!session) return;
      const snapshot = getStarkVerificationSnapshot(session);
      if (
        !snapshot ||
        snapshot.finalizationId !== validatedFinalizationId ||
        snapshot.finalizationId !== session.finalizeResult?.finalizationId ||
        snapshot.receivedAt <= latestSnapshotAtRef.current
      )
        return;
      const resource = admitVerificationResourceSnapshot(snapshot.payload, snapshot.finalizationId);
      const projection = projectForView(resource, request.readSession);
      if (!projection) return;
      latestSnapshotAtRef.current = snapshot.receivedAt;
      if (projection.availability !== 'available') {
        fail(projection.message);
        return;
      }
      setData(projection.data);
      setError(null);
      setLoading(false);
    });
  }, [beginRequest, fail, validatedFinalizationId]);

  const fetchVerification = useCallback(
    async (request: VerificationRequest): Promise<VerificationPayload | null> => {
      if (request.signal.aborted) return null;
      const session = request.readSession();
      const finalizationId = session?.finalizeResult?.finalizationId;
      if (!session || !finalizationId) {
        const message = resolveSessionErrorMessage();
        if (!request.signal.aborted) fail(message);
        throw new Error(message);
      }
      const outcome = await getVerification(session, finalizationId, {}, { signal: request.signal }).then(
        (resource) => ({ resource }),
        (error: unknown) => ({ error }),
      );
      try {
        if ('error' in outcome) {
          if (!request.readSession()) return null;
          const { error } = outcome;
          if (!(error instanceof ApiClientError)) throw error;
          throw resolveVerificationClientApiError({
            rawBody: error.responseBody,
            responseStatus: error.status,
            responseStatusText: error.statusText,
            sessionIdentity: session,
            resolveSessionErrorMessage,
            fallbackMessage: 'Verification API error',
          });
        }
        const projection = projectForView(outcome.resource, request.readSession);
        if (!projection) return null;
        if (projection.availability !== 'available') {
          throw resolveFailClosedResourceError(
            projection.availability,
            projection.message,
            projection.responseStatus,
            session,
          );
        }
        saveVerificationKnowledge(projection.data, session.sessionId);
        latestSnapshotAtRef.current = Math.max(latestSnapshotAtRef.current, Date.now());
        setValidatedFinalizationId(finalizationId);
        setData(projection.data);
        setError(null);
        setLoading(false);
        return projection.data;
      } catch (error) {
        fail(error instanceof Error ? error.message : String(error));
        throw error;
      }
    },
    [fail, resolveSessionErrorMessage],
  );

  return { data, loading, serverValidated: validatedFinalizationId !== null, error, fail, fetchVerification };
}
