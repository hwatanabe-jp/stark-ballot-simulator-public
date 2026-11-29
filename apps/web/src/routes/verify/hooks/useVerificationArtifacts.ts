import { useCallback, useMemo, useState } from 'react';
import type { UseTranslationResult } from '@stark-ballot/web/hooks/useTranslation';
import { ApiClientError } from '@stark-ballot/web/api/client';
import { resolveVerificationClientApiError } from '@stark-ballot/web/verification/client-api-errors';
import type { VerificationRequest } from './useVerificationSession';
import { setProofBundleStatus } from '@stark-ballot/web/knowledge';
import { downloadBundle, fetchVerificationReport } from '@stark-ballot/web/api/artifacts';
import { resolveBundleCandidate, resolveReportCandidate, type VerificationPayload } from '../lib/verification-data';

interface VerificationArtifactsOptions {
  data: VerificationPayload | null;
  expectedSessionId: string | undefined;
  beginRequest: () => VerificationRequest;
  resolveSessionErrorMessage: () => string;
  handleFatalVerificationInvalidation: (error: unknown) => void;
  t: UseTranslationResult['t'];
}

export function useVerificationArtifacts({
  data,
  expectedSessionId,
  beginRequest,
  resolveSessionErrorMessage,
  handleFatalVerificationInvalidation,
  t,
}: VerificationArtifactsOptions) {
  const [downloadState, setDownloadState] = useState<'idle' | 'loading' | 'success' | 'error'>('idle');
  const [downloaded, setDownloaded] = useState(false);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const bundleCandidate = useMemo(() => resolveBundleCandidate(data, expectedSessionId), [data, expectedSessionId]);
  const reportCandidate = useMemo(() => resolveReportCandidate(data, expectedSessionId), [data, expectedSessionId]);
  const handleDownload = useCallback(async () => {
    const request = beginRequest();
    const session = request.readSession();
    if (!session) return;
    if (!bundleCandidate) {
      setDownloadError(t('pages.verify.download.missingBundle'));
      setDownloadState('error');
      return;
    }

    setDownloadError(null);
    setDownloadState('loading');

    try {
      const options = {
        signal: request.signal,
        identity: session,
        assertCurrent: () => {
          if (!request.readSession()) throw new Error('Download superseded');
        },
      };
      await downloadBundle(bundleCandidate, options);
      if (!request.readSession()) return;
      if (reportCandidate) {
        await fetchVerificationReport(reportCandidate, options);
        if (!request.readSession()) return;
      }
      setProofBundleStatus('downloaded');
      setDownloaded(true);
      setDownloadState('success');
    } catch (error) {
      if (!request.readSession()) return;
      const failure =
        error instanceof ApiClientError
          ? resolveVerificationClientApiError({
              rawBody: error.responseBody,
              responseStatus: error.status,
              responseStatusText: error.statusText,
              sessionIdentity: session,
              resolveSessionErrorMessage,
              fallbackMessage: error.message,
            })
          : error;
      const message = failure instanceof Error ? failure.message : String(failure);
      handleFatalVerificationInvalidation(failure);
      setDownloadState('error');
      setDownloadError(message);
    }
  }, [
    bundleCandidate,
    beginRequest,
    handleFatalVerificationInvalidation,
    reportCandidate,
    resolveSessionErrorMessage,
    t,
  ]);

  return {
    available: bundleCandidate !== null,
    downloaded,
    status: downloadState,
    error: downloadError,
    onDownload: () => {
      void handleDownload();
    },
  };
}
