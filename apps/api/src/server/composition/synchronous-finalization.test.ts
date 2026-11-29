import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { MockSessionStore } from '@stark-ballot/aws-adapters/store/mockSessionStore';
import { BOT_COUNT } from '@stark-ballot/domain/shared/constants';
import { localRuntimeProfile } from '@stark-ballot/runtime-config/env/test-support/runtimeProfileFixtures';
import { createFinalizationDependencies } from './finalizationDependencies';

it.each([
  { start: -3, finish: 2, expectedStart: 0, expectedFinish: 2 },
  { start: 4, finish: 1, expectedStart: 4, expectedFinish: 4 },
  { start: 3, finish: 7, expectedStart: 3, expectedFinish: 7 },
])(
  'commits sync finalization with clock offsets $start ms at start and $finish ms at completion',
  async ({ start, finish, expectedStart, expectedFinish }) => {
    const store = new MockSessionStore();
    const identity = await store.createSession();
    const { sessionId } = identity;
    const bots = Array.from({ length: BOT_COUNT }, (_, index) => ({
      vote: 'B' as const,
      rand: '0x' + index.toString(16).padStart(64, '0'),
    }));
    await store.addVote(sessionId, {
      voteId: randomUUID(),
      vote: 'A',
      rand: '0x' + 'ab'.repeat(32),
      timestamp: Date.now(),
    });
    await store.addBotVotes(sessionId, bots);
    const voting = await store.getVotingRecord(sessionId);
    if (!voting) throw new Error('Missing voting record');

    const deps = createFinalizationDependencies(localRuntimeProfile());
    const queuedAtMs = Date.now();
    const now = vi
      .fn<() => number>()
      .mockReturnValueOnce(queuedAtMs)
      .mockReturnValueOnce(queuedAtMs + start)
      .mockReturnValue(queuedAtMs + finish);
    const outcome = await deps.finalizeSession(
      {
        sessionId,
        identity,
        voting,
        currentFinalization: null,
        scenarioId: 'S0',
        expectedImageId: await deps.resolveExpectedImageId(),
        finalizationMode: { kind: 'sync' },
        publishMaxAttempts: 1,
        allowDevMode: false,
        debugFinalize: false,
      },
      {
        store,
        now,
        getExecutor: deps.getExecutor,
        finalizationQueue: deps.finalizationQueue,
        proofBundleService: deps.createProofBundleService(store),
      },
    );
    const state = {
      status: 'succeeded',
      queuedAtMs,
      startedAtMs: queuedAtMs + expectedStart,
      completedAtMs: queuedAtMs + expectedFinish,
    };
    expect(outcome).toMatchObject({ ok: true, value: { kind: 'sync', payload: { state } } });
    await expect(store.getCurrentFinalizationRecord(sessionId)).resolves.toMatchObject({ state });
  },
);
