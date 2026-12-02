import {
  createContext,
  createElement,
  type ReactNode,
  useContext,
  useLayoutEffect,
  useState,
  useSyncExternalStore,
} from 'react';
import {
  captureSessionIdentity,
  getSessionData,
  getSessionDataForIdentity,
  isSessionReplacedForIdentity,
  isSessionReplaced,
  SESSION_STORAGE_KEY,
} from '@stark-ballot/web/session';
import type { SessionData } from '@stark-ballot/web/session/types';

import { browserCastOpening, browserCastRecord } from '../lib/local-cast-evidence';

type ReadSession = (options?: { bindCastEvidence: true }) => SessionData | null;

export interface VerificationRequest {
  signal: AbortSignal;
  readSession: ReadSession;
}

interface VerificationView {
  key: number;
  readSession: ReadSession;
  sessionError: () => 'pages.verify.sessionReplaced' | 'pages.verify.sessionError';
  canContinue: boolean;
}

export function hasVerificationStart(session: SessionData | null) {
  return typeof session?.verificationRequestedAt === 'number';
}

function createSessionReader() {
  const initial = getSessionData();
  const identity = initial ? captureSessionIdentity(initial) : null;
  const finalizationId = initial?.finalizeResult?.finalizationId;
  const readOwner = () => {
    const session = getSessionDataForIdentity(identity);
    return finalizationId && session?.finalizeResult?.finalizationId === finalizationId ? session : null;
  };
  const sessionError = () =>
    isSessionReplacedForIdentity(identity) || isSessionReplaced()
      ? 'pages.verify.sessionReplaced'
      : 'pages.verify.sessionError';
  function createView(session: SessionData | null, key: number): VerificationView {
    // Projection binds the voter evidence admitted when the response arrives.
    let boundEvidence: string | undefined;
    let startGranted = hasVerificationStart(session);
    const readSession: ReadSession = (options) => {
      const current = readOwner();
      if (!current || (startGranted && !hasVerificationStart(current))) return null;
      startGranted = hasVerificationStart(current);
      const evidence = JSON.stringify([
        browserCastOpening(current),
        browserCastRecord(current),
        current.finalizeResult?.receiptPublication,
      ]);
      if (boundEvidence !== undefined && boundEvidence !== evidence) return null;
      if (options?.bindCastEvidence) boundEvidence = evidence;
      return current;
    };
    return { key, readSession, sessionError, canContinue: hasVerificationStart(session) };
  }
  const session = readOwner();
  let available = Boolean(session);
  let snapshot = createView(session, 0);
  const read = () => {
    const current = readOwner();
    if (Boolean(current) !== available || (current && !snapshot.readSession())) {
      available = Boolean(current);
      snapshot = createView(current, snapshot.key + 1);
    } else {
      const canContinue = hasVerificationStart(current);
      if (snapshot.canContinue !== canContinue) snapshot = { ...snapshot, canContinue };
    }
    return snapshot;
  };
  function subscribe(listener: () => void) {
    const changed = (event: StorageEvent) => {
      if (event.key === null || event.key === SESSION_STORAGE_KEY) listener();
    };
    const restored = (event: PageTransitionEvent) => {
      if (event.persisted) snapshot = createView(readOwner(), snapshot.key + 1);
      listener();
    };
    window.addEventListener('storage', changed);
    window.addEventListener('pageshow', restored);
    window.addEventListener('focus', listener);
    return () => {
      window.removeEventListener('storage', changed);
      window.removeEventListener('pageshow', restored);
      window.removeEventListener('focus', listener);
    };
  }
  return { subscribe, read };
}

type MountedView = Pick<VerificationView, 'sessionError' | 'canContinue'> & {
  beginRequest: () => VerificationRequest;
};

const ViewContext = createContext<MountedView | null>(null);

function createRequestLifetime(readSession: ReadSession) {
  let controller = new AbortController();
  const beginRequest = (): VerificationRequest => {
    const { signal } = controller;
    return { signal, readSession: (options) => (signal.aborted ? null : readSession(options)) };
  };
  const mount = () => {
    if (controller.signal.aborted) controller = new AbortController();
    const abort = () => controller.abort();
    window.addEventListener('pagehide', abort);
    return () => {
      window.removeEventListener('pagehide', abort);
      abort();
    };
  };
  return { beginRequest, mount };
}

function MountedVerificationView({ view, children }: { view: VerificationView; children?: ReactNode }) {
  const [{ beginRequest, mount }] = useState(() => createRequestLifetime(view.readSession));
  useLayoutEffect(mount, [mount]);
  const { sessionError, canContinue } = view;
  return createElement(ViewContext.Provider, { value: { beginRequest, sessionError, canContinue } }, children);
}

export function VerificationSessionBoundary({ children }: { children: ReactNode }) {
  const [{ subscribe, read }] = useState(createSessionReader);
  const view = useSyncExternalStore(subscribe, read, read);
  return createElement(MountedVerificationView, { key: view.key, view }, children);
}

export function useVerificationSession() {
  const view = useContext(ViewContext);
  if (!view) throw new Error('Verification session boundary is missing');
  return view;
}
