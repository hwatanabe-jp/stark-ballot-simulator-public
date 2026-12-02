import { admitSessionIdentity } from '@stark-ballot/web/session/identity';
import { LayoutProvider } from '@stark-ballot/web/components/LayoutProvider';
import { LanguageProvider } from '@stark-ballot/web/hooks/useLanguage';
import { Profiler, StrictMode } from 'react';
import { ApiClientError } from '@stark-ballot/web/api/client';
import { apiFetch } from '@stark-ballot/web/api/apiFetch';
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getVerification, recordVerificationObservation, runVerification } from '@stark-ballot/web/api/verification';
import { downloadBundle, fetchVerificationReport } from '@stark-ballot/web/api/artifacts';
import { VerificationClientApiError } from '@stark-ballot/web/verification/client-api-errors';
import {
  initializeSession,
  saveSessionData,
  getSessionData,
  updateLastActivityForIdentity,
  SESSION_STORAGE_KEY,
} from '@stark-ballot/web/session';
import { getKnowledgeValue, saveKnowledgeData } from '@stark-ballot/web/knowledge';
import {
  buildFinalizationResource,
  buildVerificationResourceResponse,
  buildVoteResponse,
} from '@stark-ballot/web/mock-api/fixtures';
import { VoteResponseSchema } from '@stark-ballot/api-contract/schemas/votes';
import {
  clearPublicRuntimeEnvForTests,
  setPublicRuntimeEnvForTests,
} from '@stark-ballot/runtime-config/env/public-runtime-config';
import { getMockState, resetMockState } from '@stark-ballot/web/mock-api/state';
import { VerificationResourceResponseSchema } from '@stark-ballot/api-contract/schemas/verification';
import { FinalizationResourceSchema } from '@stark-ballot/api-contract/schemas/finalizations';
import { projectFinalizationResourceToClientSnapshot } from '@stark-ballot/web/finalize/client-finalization-result';
import { computeCommitment } from '@stark-ballot/zkvm-contract/zkvm/types';
import VerifyPage from './page';
import { VerificationSessionBoundary } from './hooks/useVerificationSession';
import { useVerificationController } from './hooks/useVerificationController';

const mocks = vi.hoisted(() => ({ t: (key: string) => key, push: vi.fn() }));
vi.mock('@stark-ballot/web/hooks', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@stark-ballot/web/hooks')>()),
  useTranslation: () => ({ t: mocks.t }),
}));
vi.mock('@stark-ballot/web/hooks/useTranslation', () => ({ useTranslation: () => ({ t: mocks.t, language: 'en' }) }));
vi.mock('@stark-ballot/web/navigation/appNavigation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@stark-ballot/web/navigation/appNavigation')>()),
  useAppRouter: () => ({ push: mocks.push }),
  useAppPathname: () => '/verify',
}));
vi.mock('@stark-ballot/web/api/verification', () => ({
  getVerification: vi.fn(),
  runVerification: vi.fn(),
  recordVerificationObservation: vi.fn(),
}));
vi.mock('@stark-ballot/web/api/apiFetch', () => ({ apiFetch: vi.fn() }));
vi.mock('@stark-ballot/web/api/artifacts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@stark-ballot/web/api/artifacts')>()),
  downloadBundle: vi.fn(),
  fetchVerificationReport: vi.fn(),
}));

function verificationResource(status: 'success' | 'running' | 'not_run' | 'dev_mode') {
  const state = { ...getMockState(), verificationStatus: status };
  const resource = VerificationResourceResponseSchema.parse(buildVerificationResourceResponse(state, Date.now())).data;
  return resource;
}

function prepareVerificationSession(status: 'success' | 'running' | 'not_run' | 'dev_mode' = 'dev_mode') {
  const state = resetMockState();
  const now = Date.now();
  state.finalizationId = 'page-finalization';
  state.finalizationQueuedAtMs = now - 30;
  state.finalizationStartedAtMs = now - 20;
  state.finalizationCompletedAtMs = now - 10;
  state.voteChoice = 'A';
  state.verificationStatus = status;
  state.random = `0x${'1'.repeat(64)}`;
  state.commitment = computeCommitment(state.electionId, 0, state.random);
  const { voteId, bulletinIndex, bulletinRootAtCast } = VoteResponseSchema.parse(buildVoteResponse(state)).data;
  const resource = verificationResource(status);
  const finalization = FinalizationResourceSchema.parse(buildFinalizationResource(state, now));
  if (finalization.status !== 'succeeded') throw new Error('Expected completed mock finalization');
  const finalizeResult = projectFinalizationResourceToClientSnapshot(finalization);
  if (!finalizeResult) throw new Error('Expected admitted finalization snapshot');
  initializeSession({
    ...admitSessionIdentity({ sessionId: state.sessionId, capabilityToken: state.capabilityToken }),
    electionId: state.electionId,
    electionConfigHash: state.electionConfigHash,
    logId: state.logId,
  });
  saveSessionData({
    phase: 'verifying',
    finalizeResult,
    verificationRequestedAt: now,
    myVote: 'A',
    myRand: state.random,
    myCommit: state.commitment,
    voteId,
    bulletinIndex,
    bulletinRootAtCast,
  });
  return resource;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getVerification).mockResolvedValue(prepareVerificationSession());
  vi.mocked(recordVerificationObservation).mockResolvedValue({ status: 'recorded' });
  vi.mocked(downloadBundle).mockResolvedValue(undefined);
});

describe('verification page evidence and session boundaries', () => {
  it('keeps evidence hidden until admission and labels mock proof completion as demo evidence', async () => {
    const resource = prepareVerificationSession();
    const pending = Promise.withResolvers<Awaited<ReturnType<typeof getVerification>>>();
    vi.mocked(getVerification).mockReturnValue(pending.promise);
    render(<VerifyPage />);
    expect(screen.queryByTestId('result-summary')).not.toBeInTheDocument();
    expect(getKnowledgeValue('user.voteReceipt')).toBeUndefined();
    await act(async () => pending.resolve(resource));
    expect(await screen.findByTestId('result-summary')).not.toHaveAttribute('data-status', 'verified');
    expect(screen.getByTestId('overall-status')).toHaveTextContent('pages.verify.resultSummary.demoOnlyMain');
    await waitFor(() => expect(recordVerificationObservation).toHaveBeenCalledOnce());
  });

  it('withholds an observation when pagehide ends the view during the summary commit', async () => {
    vi.mocked(getVerification).mockResolvedValue(prepareVerificationSession('success'));
    let hidden = false;
    render(
      <Profiler
        id="verification"
        onRender={() => {
          if (!hidden && screen.queryByTestId('result-summary')) {
            hidden = true;
            window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
          }
        }}
      >
        <VerifyPage />
      </Profiler>,
    );
    await waitFor(() => expect(screen.getByTestId('result-summary')).toHaveAttribute('data-status', 'verified'));
    expect(hidden).toBe(true);
    expect(recordVerificationObservation).not.toHaveBeenCalled();
  });

  it('keeps the capability out of the page controller result', async () => {
    const session = getSessionData();
    if (!session) throw new Error('Expected active session');
    const { result } = renderHook(() => useVerificationController(mocks.t), { wrapper: VerificationSessionBoundary });
    await waitFor(() => expect(result.current.data).not.toBeNull());
    expect(JSON.stringify(result.current).includes(session.capabilityToken)).toBe(false);
  });

  it('keeps the isolation alert visible when an outstanding GET succeeds', async () => {
    const resource = prepareVerificationSession();
    const session = getSessionData();
    if (!session) throw new Error('Expected active session');
    const pending = Promise.withResolvers<Awaited<ReturnType<typeof getVerification>>>();
    vi.mocked(getVerification).mockReturnValueOnce(pending.promise);
    render(<VerifyPage />);
    expect(getVerification).toHaveBeenCalledOnce();
    await act(async () => {
      initializeSession({
        ...admitSessionIdentity({ sessionId: session.sessionId, capabilityToken: 'replacement' }),
        electionId: session.electionId,
        electionConfigHash: session.electionConfigHash,
        logId: session.logId,
      });
    });
    expect(screen.getByRole('alert')).toHaveTextContent('pages.verify.sessionReplaced');
    expect(getKnowledgeValue('proofBundleStatus')).toBeUndefined();
    await act(async () => pending.resolve(resource));
    expect(getKnowledgeValue('proofBundleStatus')).toBeUndefined();
    expect(screen.getByRole('alert')).toHaveTextContent('pages.verify.sessionReplaced');
    expect(screen.queryByTestId('result-summary')).not.toBeInTheDocument();
    expect(getKnowledgeValue('user.voteReceipt')).toBeUndefined();
    expect(recordVerificationObservation).not.toHaveBeenCalled();
  });

  it('hides the rendered result after a fatal artifact authorization failure', async () => {
    vi.mocked(downloadBundle).mockRejectedValue(
      new VerificationClientApiError('Capability lost', {
        responseStatus: 403,
        invalidation: 'clear_session_authority',
      }),
    );
    render(<VerifyPage />);
    await screen.findByTestId('result-summary');
    fireEvent.click(screen.getByRole('button', { name: 'pages.verify.download.cta' }));
    await waitFor(() => expect(screen.queryByTestId('result-summary')).not.toBeInTheDocument());
    expect(screen.getByRole('alert')).toHaveTextContent('Capability lost');
    expect(fetchVerificationReport).not.toHaveBeenCalled();
    expect(getKnowledgeValue('proofBundleStatus')).not.toBe('downloaded');
  });

  it('discards a bundle completion after the finalization changes', async () => {
    const pending = Promise.withResolvers<void>();
    vi.mocked(downloadBundle).mockReturnValueOnce(pending.promise);
    render(<VerifyPage />);
    await screen.findByTestId('result-summary');
    fireEvent.click(screen.getByRole('button', { name: 'pages.verify.download.cta' }));
    const finalizeResult = getSessionData()?.finalizeResult;
    if (!finalizeResult) throw new Error('Expected a finalization');
    await act(async () => {
      saveSessionData({ finalizeResult: { ...finalizeResult, finalizationId: 'other' } });
      pending.resolve();
    });
    expect(fetchVerificationReport).not.toHaveBeenCalled();
    expect(getKnowledgeValue('proofBundleStatus')).not.toBe('downloaded');
  });

  it('does not record a completed download when the protected report fails after the bundle', async () => {
    vi.mocked(fetchVerificationReport).mockRejectedValue(new Error('Report unavailable'));
    render(<VerifyPage />);
    await screen.findByTestId('result-summary');
    fireEvent.click(screen.getByRole('button', { name: 'pages.verify.download.cta' }));
    expect(await screen.findByText('Report unavailable')).toBeInTheDocument();
    expect(downloadBundle).toHaveBeenCalledOnce();
    expect(fetchVerificationReport).toHaveBeenCalledOnce();
    expect(getKnowledgeValue('proofBundleStatus')).not.toBe('downloaded');
  });

  it('hides a previous session result without removing the replacement session', async () => {
    render(<VerifyPage />);
    await screen.findByTestId('result-summary');
    const replacement = resetMockState();
    await act(async () => {
      initializeSession({
        ...admitSessionIdentity({ sessionId: replacement.sessionId, capabilityToken: replacement.capabilityToken }),
        electionId: replacement.electionId,
        electionConfigHash: replacement.electionConfigHash,
        logId: replacement.logId,
      });
      window.dispatchEvent(new StorageEvent('storage', { key: SESSION_STORAGE_KEY }));
    });
    expect(screen.queryByTestId('result-summary')).not.toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('pages.verify.sessionReplaced');
    expect(getSessionData()?.sessionId).toBe(replacement.sessionId);
  });
});

const removeOpening = () => saveSessionData({ myVote: undefined, myRand: undefined, myCommit: undefined });

describe('mounted verdict ownership', () => {
  it.each(['different', 'absent'])('withdraws Verified when the saved cast record is %s', async (change) => {
    vi.mocked(getVerification).mockResolvedValue(prepareVerificationSession('success'));
    render(<VerifyPage />);
    await waitFor(() => expect(screen.getByTestId('result-summary')).toHaveAttribute('data-status', 'verified'));
    await act(async () => {
      saveSessionData(
        change === 'different'
          ? { bulletinIndex: 1 }
          : { voteId: undefined, bulletinIndex: undefined, bulletinRootAtCast: undefined },
      );
    });
    expect(screen.queryByTestId('result-summary')?.getAttribute('data-status')).not.toBe('verified');
    const row = await screen.findByTestId('check-recorded_consistency_proof');
    const note = change === 'different' ? 'castRecordMismatch' : 'castRecordMissing';
    await waitFor(() => expect(row).toHaveTextContent(`pages.verify.stepsCard.notes.${note}`));
  });

  const template = '/api/sessions/:sessionId/bulletin/sth';
  const absolute = `https://${window.location.host}${template}`;
  it.each([
    ['session templates', `${template},${template}?auditorId=b`, true],
    ['absolute HTTPS', absolute, false],
    ['mixed sources', `${template},${absolute}`, false],
    ['absent sources', '', false],
    ['unknown source', `${template}?unknown=b`, false],
  ] as const)(
    'describes the configured STH source for %s without changing the verdict',
    async (_, sources, hasNote) => {
      setPublicRuntimeEnvForTests('VITE_STH_SOURCES', sources);
      try {
        vi.mocked(getVerification).mockResolvedValue(prepareVerificationSession('success'));
        render(<VerifyPage />);
        await waitFor(() => expect(screen.getByTestId('result-summary')).toHaveAttribute('data-status', 'verified'));
        const row = screen.getByTestId('check-recorded_sth_third_party');
        expect(row).toHaveAttribute('data-status', 'success');
        expect(row.textContent?.includes('pages.verify.stepsCard.notes.sessionTreeHead')).toBe(hasNote);
      } finally {
        clearPublicRuntimeEnvForTests();
      }
    },
  );

  it.each(['immediate', 'after refresh'])('renders an eligible S0 verdict in Strict Mode %s', async (timing) => {
    const success = prepareVerificationSession('success');
    const initial = timing === 'immediate' ? success : verificationResource('running');
    const admission = Promise.withResolvers<Awaited<ReturnType<typeof getVerification>>>();
    vi.mocked(getVerification).mockReturnValue(admission.promise);
    render(
      <StrictMode>
        <VerifyPage />
      </StrictMode>,
    );
    vi.mocked(getVerification).mockResolvedValue(success);
    await act(async () => admission.resolve(initial));
    if (timing === 'after refresh')
      expect(vi.mocked(getVerification).mock.results.some((call) => call.value !== admission.promise)).toBe(true);
    await waitFor(() => expect(screen.getByTestId('result-summary')).toHaveAttribute('data-status', 'verified'));
    const admittedReads = vi.mocked(getVerification).mock.calls.length;
    await act(async () => {
      updateLastActivityForIdentity(getSessionData());
      window.dispatchEvent(new StorageEvent('storage', { key: SESSION_STORAGE_KEY }));
      window.dispatchEvent(new StorageEvent('storage', { key: 'unrelated' }));
    });
    expect(screen.getByTestId('result-summary')).toHaveAttribute('data-status', 'verified');
    expect(getVerification).toHaveBeenCalledTimes(admittedReads);
  });

  it('uses the opening held when the verification response arrives', async () => {
    const success = prepareVerificationSession('success');
    const pending = Promise.withResolvers<Awaited<ReturnType<typeof getVerification>>>();
    vi.mocked(getVerification).mockReturnValue(pending.promise);
    render(<VerifyPage />);
    expect(getVerification).toHaveBeenCalledOnce();
    await act(async () => {
      removeOpening();
      window.dispatchEvent(new StorageEvent('storage', { key: SESSION_STORAGE_KEY }));
      pending.resolve(success);
    });
    expect(await screen.findByTestId('result-summary')).not.toHaveAttribute('data-status', 'verified');
    expect(getVerification).toHaveBeenCalledOnce();
  });

  it.each(['whole-store clear', 'same-tab finalization', 'same-tab opening'])(
    'withdraws the displayed Verified summary on %s',
    async (change) => {
      vi.mocked(getVerification).mockResolvedValue(prepareVerificationSession('success'));
      render(<VerifyPage />);
      await waitFor(() => expect(screen.getByTestId('result-summary')).toHaveAttribute('data-status', 'verified'));
      await act(async () => {
        if (change === 'whole-store clear') {
          localStorage.clear();
          window.dispatchEvent(new StorageEvent('storage', { key: null }));
        } else if (change === 'same-tab opening') {
          removeOpening();
        } else {
          const finalizeResult = getSessionData()?.finalizeResult;
          if (!finalizeResult) throw new Error('Expected a finalization');
          saveSessionData({ finalizeResult: { ...finalizeResult, finalizationId: 'other' } });
        }
      });
      expect(screen.queryByTestId('result-summary')?.getAttribute('data-status')).not.toBe('verified');
      if (change === 'same-tab opening') {
        expect(vi.mocked(recordVerificationObservation).mock.lastCall?.[2].castChecks.cast_commitment_match).toBe(
          'not_run',
        );
      }
      if (change !== 'same-tab opening') expect(screen.getByRole('alert')).toHaveTextContent('pages.verify.session');
    },
  );

  it('keeps the stored expiry when the session heartbeat cannot be persisted', async () => {
    vi.mocked(getVerification).mockResolvedValue(prepareVerificationSession('success'));
    const stored = getSessionData();
    if (!stored) throw new Error('Expected a session');
    const now = vi.spyOn(Date, 'now').mockReturnValue(stored.lastActivity + 100);
    const write = Storage.prototype.setItem;
    const writes = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key, value) {
      if (key === SESSION_STORAGE_KEY) throw new DOMException('Session store full', 'QuotaExceededError');
      write.call(this, key, value);
    });
    try {
      render(<VerifyPage />);
      await waitFor(() => expect(screen.getByTestId('result-summary')).toHaveAttribute('data-status', 'verified'));
      expect(writes.mock.calls.some(([key]) => key === SESSION_STORAGE_KEY)).toBe(true);
      expect(getSessionData()?.expiresAt).toBe(stored.expiresAt);
      now.mockReturnValue(stored.expiresAt + 1);
      await act(async () => window.dispatchEvent(new Event('focus')));
      expect(screen.queryByTestId('result-summary')).not.toBeInTheDocument();
      expect(getSessionData()).toBeNull();
    } finally {
      writes.mockRestore();
      now.mockRestore();
    }
  });

  it('ends loading with the knowledge storage error for the valid owner', async () => {
    const write = Storage.prototype.setItem;
    const spy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key, value) {
      if (key === 'stark-ballot-knowledge') throw new DOMException('Knowledge store full', 'QuotaExceededError');
      write.call(this, key, value);
    });
    try {
      render(<VerifyPage />);
      expect(await screen.findByText(/Knowledge store full/)).toBeInTheDocument();
      expect(screen.queryByTestId('result-summary')).not.toBeInTheDocument();
      expect(recordVerificationObservation).not.toHaveBeenCalled();
      expect(getSessionData()?.finalizeResult).toBeDefined();
    } finally {
      spy.mockRestore();
    }
  });

  it.each(['during GET', 'after direct access is blocked'])('honors a same-owner start granted %s', async (timing) => {
    const resource = prepareVerificationSession('not_run');
    saveSessionData({ verificationRequestedAt: undefined });
    const pending = Promise.withResolvers<Awaited<ReturnType<typeof getVerification>>>();
    vi.mocked(getVerification)
      .mockReturnValueOnce(pending.promise)
      .mockReturnValue(new Promise(() => {}));
    render(<VerifyPage />);
    if (timing !== 'during GET') {
      await act(async () => pending.resolve(resource));
      expect(screen.getByRole('alert')).toHaveTextContent('pages.verify.directAccess');
      expect(runVerification).not.toHaveBeenCalled();
    }
    await act(async () => {
      saveSessionData({ verificationRequestedAt: Date.now() });
      window.dispatchEvent(new StorageEvent('storage', { key: SESSION_STORAGE_KEY }));
      pending.resolve(resource);
    });
    expect(runVerification).toHaveBeenCalledOnce();
    expect(screen.queryByText('pages.verify.directAccess')).not.toBeInTheDocument();
  });

  it('waits for a start if a running refresh returns to not_run', async () => {
    vi.useFakeTimers();
    try {
      const running = prepareVerificationSession('running');
      const waiting = verificationResource('not_run');
      saveSessionData({ verificationRequestedAt: undefined });
      vi.mocked(getVerification).mockResolvedValueOnce(running).mockResolvedValue(waiting);
      render(<VerifyPage />);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1_000);
      });
      expect(screen.getByRole('alert')).toHaveTextContent('pages.verify.directAccess');
      expect(runVerification).not.toHaveBeenCalled();
      expect(getVerification).toHaveBeenCalledTimes(2);
      await act(async () => saveSessionData({ verificationRequestedAt: Date.now() }));
      expect(runVerification).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it('revalidates a restored page and discards work started before pagehide', async () => {
    const pending = Promise.withResolvers<Awaited<ReturnType<typeof getVerification>>>();
    const success = prepareVerificationSession('success');
    vi.mocked(getVerification).mockReturnValueOnce(pending.promise).mockResolvedValue(success);
    render(<VerifyPage />);
    await act(async () => {
      window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
      pending.resolve(success);
    });
    expect(getKnowledgeValue('proofBundleStatus')).toBeUndefined();
    expect(recordVerificationObservation).not.toHaveBeenCalled();
    await act(async () => {
      window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
    });
    await waitFor(() => expect(screen.getByTestId('result-summary')).toHaveAttribute('data-status', 'verified'));
  });

  it('preserves finalization when a refresh reports unavailable after leaving', async () => {
    const pending = Promise.withResolvers<Awaited<ReturnType<typeof getVerification>>>();
    vi.mocked(getVerification)
      .mockResolvedValueOnce(prepareVerificationSession('running'))
      .mockReturnValueOnce(pending.promise);
    const page = render(<VerifyPage />);
    await waitFor(() => expect(getVerification).toHaveBeenCalledTimes(2));
    page.unmount();
    await act(async () =>
      pending.resolve({
        availability: 'unavailable',
        responseStatus: 404,
        finalizationId: 'page-finalization',
        message: 'Unavailable',
      }),
    );
    expect(getSessionData()?.finalizeResult?.finalizationId).toBe('page-finalization');
  });

  it('preserves the session when a run rejects its capability after leaving', async () => {
    vi.mocked(getVerification).mockResolvedValue(prepareVerificationSession('not_run'));
    const pending = Promise.withResolvers<Awaited<ReturnType<typeof runVerification>>>();
    vi.mocked(runVerification).mockReturnValueOnce(pending.promise);
    const page = render(<VerifyPage />);
    await waitFor(() => expect(runVerification).toHaveBeenCalledOnce());
    page.unmount();
    await act(async () =>
      pending.reject(
        new ApiClientError(
          'Forbidden',
          403,
          {
            error: { code: 'SESSION_CAPABILITY_INVALID', message: 'Capability invalid' },
            meta: { requestId: 'test-request' },
          },
          'Forbidden',
        ),
      ),
    );
    expect(getSessionData()?.finalizeResult?.finalizationId).toBe('page-finalization');
  });

  it.each([
    ['bundle', 200],
    ['report', 200],
    ['bundle', 403],
    ['report', 403],
  ] as const)('cancels an outstanding %s HTTP %i body when the view ends', async (kind, status) => {
    const artifacts = await vi.importActual<typeof import('@stark-ballot/web/api/artifacts')>(
      '@stark-ballot/web/api/artifacts',
    );
    if (kind === 'bundle') vi.mocked(downloadBundle).mockImplementationOnce(artifacts.downloadBundle);
    else vi.mocked(fetchVerificationReport).mockImplementationOnce(artifacts.fetchVerificationReport);
    let deliver: (() => void) | undefined;
    const cancel = vi.fn();
    const pull = vi.fn((controller: ReadableStreamDefaultController<Uint8Array>) => {
      deliver = () => controller.enqueue(new Uint8Array([1]));
    });
    vi.mocked(apiFetch).mockResolvedValueOnce(
      new Response(new ReadableStream({ pull, cancel }, { highWaterMark: 0 }), { status }),
    );
    const page = render(<VerifyPage />);
    await screen.findByTestId('result-summary');
    fireEvent.click(screen.getByRole('button', { name: 'pages.verify.download.cta' }));
    await waitFor(() => expect(pull).toHaveBeenCalledOnce());
    page.unmount();
    await act(async () => {
      if (!cancel.mock.calls.length) deliver?.();
    });
    expect.soft(pull).toHaveBeenCalledOnce();
    expect.soft(cancel).toHaveBeenCalledOnce();
    expect(vi.mocked(apiFetch).mock.lastCall?.[1]?.signal?.aborted).toBe(true);
    expect(getKnowledgeValue('proofBundleStatus')).not.toBe('downloaded');
  });

  it('discards bundle bytes delivered after leaving the page', async () => {
    const artifacts = await vi.importActual<typeof import('@stark-ballot/web/api/artifacts')>(
      '@stark-ballot/web/api/artifacts',
    );
    vi.mocked(downloadBundle).mockImplementationOnce(artifacts.downloadBundle);
    const response = Promise.withResolvers<Response>();
    vi.mocked(apiFetch).mockReturnValueOnce(response.promise);
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const url = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:bundle');
    try {
      const page = render(<VerifyPage />);
      await screen.findByTestId('result-summary');
      fireEvent.click(screen.getByRole('button', { name: 'pages.verify.download.cta' }));
      await waitFor(() => expect(apiFetch).toHaveBeenCalledOnce());
      page.unmount();
      await act(async () => response.resolve(new Response(new Uint8Array([1]))));
      expect(click).not.toHaveBeenCalled();
      expect(fetchVerificationReport).not.toHaveBeenCalled();
      expect(getKnowledgeValue('proofBundleStatus')).not.toBe('downloaded');
    } finally {
      click.mockRestore();
      url.mockRestore();
    }
  });
});

function renderVerificationLayout() {
  return render(
    <LanguageProvider>
      <LayoutProvider>
        <VerifyPage />
      </LayoutProvider>
    </LanguageProvider>,
  );
}

describe('verification evidence in the application layout', () => {
  it('reveals the current receipt, inclusion path and proof vote count on completion', async () => {
    const running = prepareVerificationSession('running');
    const success = verificationResource('success');
    const pending = Promise.withResolvers<Awaited<ReturnType<typeof getVerification>>>();
    vi.mocked(getVerification).mockResolvedValueOnce(running).mockReturnValue(pending.promise);
    renderVerificationLayout();
    await waitFor(() => expect(getVerification).toHaveBeenCalledTimes(2));
    fireEvent.click(screen.getByRole('button', { name: 'knowledge.controls.expand' }));
    const panel = screen.getByRole('complementary');
    for (const key of ['user.voteReceipt', 'user.merklePath'] as const) {
      expect(panel.querySelector(`[data-key="${key}"]`)).toBeNull();
      expect(getKnowledgeValue(key)).toBeUndefined();
    }
    expect(success.journal.representation).toBe('omitted');
    await act(async () => pending.resolve(success));
    await screen.findByTestId('result-summary');
    fireEvent.click(screen.getByRole('button', { name: 'knowledge.controls.expand' }));
    if (success.voterEvidence.availability !== 'available') throw new Error('Expected available voter evidence');
    const receipt = success.voterEvidence.voteReceipt;
    expect.soft(panel.querySelector('[data-key="user.voteReceipt"]')).toHaveTextContent(`#${receipt.bulletinIndex}`);
    const validVotes = success.proofAuthority.verifiedTally.reduce((sum, votes) => sum + votes, 0);
    expect.soft(panel.querySelector('[data-key="validVotes"] .knowledge-value')).toHaveTextContent(String(validVotes));
    fireEvent.click(screen.getByTestId('check-recorded_inclusion_proof'));
    const check = document.getElementById('evidence-recorded_inclusion_proof');
    expect.soft(check?.querySelector('[data-key="user.voteReceipt"]')).toHaveTextContent(`#${receipt.bulletinIndex}`);
    expect(check?.querySelector('[data-key="user.merklePath"]')).toBeInTheDocument();
  });

  it('withholds a previous receipt and path during admission on re-entry', async () => {
    const previous = renderVerificationLayout();
    await screen.findByTestId('result-summary');
    expect(getKnowledgeValue('user.voteReceipt')).toBeDefined();
    expect(getKnowledgeValue('user.merklePath')).toBeDefined();
    previous.unmount();
    vi.mocked(getVerification).mockReturnValue(new Promise(() => {}));
    renderVerificationLayout();
    fireEvent.click(screen.getByRole('button', { name: 'knowledge.controls.expand' }));
    const panel = screen.getByRole('complementary');
    expect(panel.querySelector('[data-key="user.voteReceipt"]')).toBeNull();
    expect(panel.querySelector('[data-key="user.merklePath"]')).toBeNull();
  });

  it('shows the admitted choice in both the sidebar and the expanded cast check', async () => {
    vi.mocked(getVerification).mockResolvedValue(prepareVerificationSession('success'));
    renderVerificationLayout();
    await screen.findByTestId('result-summary');
    await act(async () => {
      saveKnowledgeData({ 'user.choice': 'E' });
    });
    fireEvent.click(screen.getByTestId('check-cast_choice_range'));
    fireEvent.click(screen.getByRole('button', { name: 'knowledge.controls.expand' }));
    const values = document.querySelectorAll('[data-key="user.choice"] .knowledge-value');
    expect(values).toHaveLength(2);
    for (const value of values) expect(value).toHaveTextContent('A');
  });
});

describe('verification sequence deadline', () => {
  it.each(['refresh GET', 'run POST'])(
    'shows the timeout while the %s is outstanding and discards its reply',
    async (operation) => {
      vi.useFakeTimers();
      try {
        const refresh = Promise.withResolvers<Awaited<ReturnType<typeof getVerification>>>();
        const run = Promise.withResolvers<Awaited<ReturnType<typeof runVerification>>>();
        vi.mocked(getVerification)
          .mockResolvedValueOnce(prepareVerificationSession(operation === 'refresh GET' ? 'running' : 'not_run'))
          .mockReturnValue(refresh.promise);
        if (operation === 'run POST') vi.mocked(runVerification).mockReturnValue(run.promise);
        render(<VerifyPage />);
        await act(async () => {
          await vi.advanceTimersByTimeAsync(0);
        });
        if (operation === 'refresh GET') expect(getVerification).toHaveBeenCalledTimes(2);
        else expect(runVerification).toHaveBeenCalledOnce();
        await act(async () => {
          await vi.advanceTimersByTimeAsync(35_000);
        });
        expect(screen.getByRole('alert')).toHaveTextContent('pages.verify.status.timeout');
        expect(screen.queryByTestId('result-summary')).not.toBeInTheDocument();

        await act(async () => {
          if (operation === 'refresh GET') {
            refresh.resolve({
              availability: 'unavailable',
              responseStatus: 404,
              finalizationId: 'page-finalization',
              message: 'Delayed response',
            });
          } else {
            run.reject(
              new ApiClientError(
                'Forbidden',
                403,
                {
                  error: { code: 'SESSION_CAPABILITY_INVALID', message: 'Capability invalid' },
                  meta: { requestId: 'test-request' },
                },
                'Forbidden',
              ),
            );
          }
        });
        expect(getSessionData()?.finalizeResult?.finalizationId).toBe('page-finalization');
        expect(screen.getByRole('alert')).toHaveTextContent('pages.verify.status.timeout');
        expect(screen.queryByTestId('result-summary')).not.toBeInTheDocument();
        expect(recordVerificationObservation).not.toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    },
  );
});
