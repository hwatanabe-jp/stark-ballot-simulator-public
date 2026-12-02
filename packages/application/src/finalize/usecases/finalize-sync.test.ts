import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SessionVotingRecord, StoredVoteRecord } from '@stark-ballot/domain/types/sessionRecords';
import { SimpleBulletinBoard } from '@stark-ballot/domain/bulletin/simple-bulletin-board';
import type { FinalizationResultAuthority } from '@stark-ballot/application/finalize/finalization-types';
import type {
  ProofBundleService,
  ProofBundleVerificationResult,
} from '@stark-ballot/application/finalize/proof-bundle-service';
import type { ZkVMExecutionResult } from '@stark-ballot/zkvm-contract/zkvm/host-io';
import { CURRENT_METHOD_VERSION, type ZkVMInput } from '@stark-ballot/zkvm-contract/zkvm/types';
import type { FinalizeScenarioContext } from '@stark-ballot/application/finalize/usecases/types';
import {
  buildDefaultElectionConfig,
  getDefaultElectionConfigHash,
} from '@stark-ballot/zkvm-contract/zkvm/election-config';
import { finalizeSync } from '@stark-ballot/application/finalize/usecases/finalize-sync';
import { ApplicationErrorCode } from '@stark-ballot/application';
import { admitFinalizationResultAuthority } from '@stark-ballot/application/finalize/finalization-storage';
import { finalizationRecordCodec } from '@stark-ballot/application/finalize/finalization-record';
import { createMockVoteStore, type MockVoteStore } from '../test-support/mockVoteStore';
import { computeBitmapRoot } from '@stark-ballot/zkvm-contract/zkvm/bitmap';
import { createTestJournal } from '@stark-ballot/test-support/testing/test-helpers';
import { logger } from '@stark-ballot/diagnostics/logger';
import { asSessionId } from '@stark-ballot/domain/types/identifiers';
import { asFinalizationId } from '@stark-ballot/application/finalize/finalization-id';

function strictDefined<T>(value: T, label = 'value'): NonNullable<T> {
  if (value === undefined || value === null) {
    throw new Error(`Expected ${label} to be defined`);
  }
  return value;
}

const TEST_ELECTION_ID = '550e8400-e29b-41d4-a716-446655440000';
const SESSION_ID = asSessionId('session-1');
const FINALIZATION_ID = asFinalizationId('01JCGXZ8M00000000000000000');
const QUEUED_AT_MS = 1_730_000_000_000;

const { buildUserVoteArtifactsMock, UserVoteArtifactsUnavailableErrorMock } = vi.hoisted(() => ({
  buildUserVoteArtifactsMock: vi.fn(),
  UserVoteArtifactsUnavailableErrorMock: class UserVoteArtifactsUnavailableErrorMock extends Error {},
}));

function readDetailsMessage(details: unknown): string | undefined {
  if (typeof details !== 'object' || details === null || Array.isArray(details)) {
    return undefined;
  }
  const value = (details as { details?: unknown }).details;
  return typeof value === 'string' ? value : undefined;
}

function createUserVoteArtifacts() {
  return {
    bulletinRoot: '0x' + '11'.repeat(32),
    inputCommitment: '0x' + '22'.repeat(32),
    voteReceipt: {
      voteId: 'vote-1',
      commitment: '0x' + '33'.repeat(32),
      bulletinIndex: 0,
      bulletinRootAtCast: '0x' + '44'.repeat(32),
      timestamp: Date.now(),
      inputCommitment: '0x' + '22'.repeat(32),
    },
    userVoteProof: {
      commitment: '0x' + '33'.repeat(32),
      voteId: 'vote-1',
      proof: {
        leafIndex: 0,
        merklePath: ['0x' + '55'.repeat(32)],
        treeSize: 1,
        bulletinRootAtCast: '0x' + '44'.repeat(32),
      },
    },
  };
}

vi.mock('@stark-ballot/application/finalize/usecases/user-vote-artifacts', () => ({
  buildUserVoteArtifacts: buildUserVoteArtifactsMock,
  UserVoteArtifactsUnavailableError: UserVoteArtifactsUnavailableErrorMock,
}));

const createVote = (vote: StoredVoteRecord['vote']): StoredVoteRecord => ({
  voteId: '00000000-0000-4000-8000-000000000001',
  vote,
  rand: '0x' + '1'.repeat(64),
  commit: '0x' + '2'.repeat(64),
  timestamp: QUEUED_AT_MS - 1,
  rootAtCast: '0x' + 'a'.repeat(64),
});

const createSession = (votes: Map<number, StoredVoteRecord>): SessionVotingRecord => ({
  sessionId: SESSION_ID,
  votes,
  bulletin: new SimpleBulletinBoard('0x' + 'b'.repeat(64)),
  bulletinRootHistory: [],
  botCount: 64,
  userParticipation: { status: 'cast', voteIndex: 0 },
  lastActivityMs: QUEUED_AT_MS,
});

const createZkvmInput = (): ZkVMInput => ({
  bitmapSeed: '0x' + '42'.repeat(32),
  electionId: TEST_ELECTION_ID,
  electionConfigHash: getDefaultElectionConfigHash(),
  bulletinRoot: '0x' + 'aa'.repeat(32),
  treeSize: 1,
  totalExpected: 64,
  logId: '0x' + 'bb'.repeat(32),
  timestamp: Date.now(),
  votes: [
    {
      index: 0,
      commitment: '0x' + 'cc'.repeat(32),
      choice: 0,
      random: '0x' + 'dd'.repeat(32),
      merklePath: ['0x' + 'ee'.repeat(32)],
    },
  ],
});

const createZkvmResult = (): ZkVMExecutionResult => ({
  ...createTestJournal({
    totalExpected: 1,
    validVotes: 1,
    missingSlots: 0,
    invalidPresentedSlots: 0,
    seenIndicesCount: 1,
  }),
  electionId: TEST_ELECTION_ID,
  electionConfigHash: getDefaultElectionConfigHash(),
  bulletinRoot: '0x' + 'aa'.repeat(32),
  treeSize: 1,
  totalExpected: 64,
  sthDigest: '0x' + 'bb'.repeat(32),
  verifiedTally: [1, 0, 0, 0, 0],
  totalVotes: 1,
  validVotes: 1,
  invalidVotes: 0,
  seenIndicesCount: 1,
  missingSlots: 0,
  invalidPresentedSlots: 0,
  rejectedRecords: 0,
  seenBitmapRoot: '0x' + 'cc'.repeat(32),
  includedBitmapRoot: '0x' + 'cc'.repeat(32),
  excludedSlots: 0,
  inputCommitment: '0x' + 'dd'.repeat(32),
  methodVersion: CURRENT_METHOD_VERSION,
  imageId: '0x' + 'ee'.repeat(32),
  receipt: {
    imageId: '0x' + 'ee'.repeat(32),
    payload: {
      inner: { Fake: {} },
      seal: 'seal',
      journal: { fake: true },
    },
    raw: {},
  },
});

const createVerificationResult = (): ProofBundleVerificationResult => ({
  status: 'dev_mode' as const,
  report: {
    status: 'dev_mode' as const,
    verifier_version: 'mock-bundle',
    verified_at: '2026-01-01T00:00:00.000Z',
    duration_ms: 0,
    expected_image_id: '0x' + 'ee'.repeat(32),
    receipt_image_id: '0x' + 'ee'.repeat(32),
    dev_mode_receipt: true,
  },
});

const createProofBundleSuccess = (
  verificationResult: ProofBundleVerificationResult = createVerificationResult(),
  finalizationId = FINALIZATION_ID,
): Awaited<ReturnType<ProofBundleService['createBundle']>> => ({
  ok: true,
  verificationResult,
  finalizationId,
});

function assertAuthorityResult(result: unknown): asserts result is FinalizationResultAuthority {
  if (!admitFinalizationResultAuthority(result)?.journal) {
    throw new Error('Expected canonical finalization result payload');
  }
}

function readStoredAuthority(record: unknown): FinalizationResultAuthority {
  const parsed = finalizationRecordCodec.admit(record);
  if (!parsed || parsed.state.status !== 'succeeded' || !parsed.finalizationResult) {
    throw new Error('Expected exact succeeded finalization record');
  }
  const { finalizationId, ...authority } = parsed.finalizationResult;
  expect(finalizationId).toBe(FINALIZATION_ID);
  assertAuthorityResult(authority);
  return authority;
}

describe('finalizeSync (scenario overrides)', () => {
  beforeEach(() => {
    buildUserVoteArtifactsMock.mockReset();
    buildUserVoteArtifactsMock.mockImplementation(() => createUserVoteArtifacts());
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('does not override missing/invalid for claim tampering', async () => {
    const votes = new Map<number, StoredVoteRecord>([[0, createVote('A')]]);
    const session = createSession(votes);
    const zkvmInput = createZkvmInput();
    const zkvmResult = createZkvmResult();

    const scenario: FinalizeScenarioContext = {
      scenarios: ['S2'],
      scenariosApplied: ['S2'],
      tamperMode: 'claim',
      claimedCounts: { A: 0, B: 1, C: 0, D: 0, E: 0 },
      claimedTotalVotes: 1,
      summary: { ignoredCount: 0, recountedCount: 1, userRecountChoice: 'B' },
      scenarioResult: null,
    };
    const createBundle = vi.fn<ProofBundleService['createBundle']>().mockResolvedValue(createProofBundleSuccess());

    const result = await finalizeSync(
      {
        sessionId: SESSION_ID,
        finalizationId: FINALIZATION_ID,
        queuedAtMs: QUEUED_AT_MS,
        voting: session,
        zkvmInput,
        electionConfig: buildDefaultElectionConfig(),
        expectedImageId: zkvmResult.imageId ?? '',
        scenario,
        allowDevMode: true,
        debugFinalize: false,
      },
      {
        store: createMockVoteStore(),
        getExecutor: () =>
          Promise.resolve({
            type: 'mock',
            execute: () => Promise.resolve(zkvmResult),
            version: '1.0',
          }),
        proofBundleService: { createBundle },
      },
    );

    expect(result.ok).toBe(true);
    expect(createBundle).toHaveBeenCalledWith(
      expect.objectContaining({
        verificationMode: 'mock',
      }),
    );
    if (result.ok) {
      expect(createBundle.mock.calls[0]?.[0].expectedJournal).toEqual(result.value.finalizationResult.journal);
      expect(result.value.finalizationResult.journal.missingSlots).toBe(0);
      expect(result.value.finalizationResult.journal.invalidPresentedSlots).toBe(0);
      expect(result.value.finalizationResult.journal.validVotes).toBe(1);
    }
  });

  it('returns finalization facts for claim tampering responses', async () => {
    const votes = new Map<number, StoredVoteRecord>([[0, createVote('A')]]);
    const session = createSession(votes);
    const zkvmInput = createZkvmInput();
    const zkvmResult = createZkvmResult();

    const scenario: FinalizeScenarioContext = {
      scenarios: ['S2'],
      scenariosApplied: ['S2'],
      tamperMode: 'claim',
      claimedCounts: { A: 0, B: 1, C: 0, D: 0, E: 0 },
      claimedTotalVotes: 1,
      summary: { ignoredCount: 0, recountedCount: 1, userRecountChoice: 'B' },
      scenarioResult: null,
    };
    const createBundle = vi.fn<ProofBundleService['createBundle']>().mockResolvedValue(createProofBundleSuccess());
    const store = createMockVoteStore();

    const result = await finalizeSync(
      {
        sessionId: SESSION_ID,
        finalizationId: FINALIZATION_ID,
        queuedAtMs: QUEUED_AT_MS,
        voting: session,
        zkvmInput,
        electionConfig: buildDefaultElectionConfig(),
        expectedImageId: zkvmResult.imageId ?? '',
        scenario,
        allowDevMode: true,
        debugFinalize: false,
      },
      {
        store,
        getExecutor: () =>
          Promise.resolve({
            type: 'mock',
            execute: () => Promise.resolve(zkvmResult),
            version: '1.0',
          }),
        proofBundleService: { createBundle },
      },
    );

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.finalizationResult).not.toHaveProperty('verificationResult');
      expect(result.value.finalizationResult.tally.counts).toEqual(scenario.claimedCounts);
    }
    await expect(store.getVerificationResultRecord(SESSION_ID, FINALIZATION_ID)).resolves.toMatchObject({
      verificationResult: { status: 'dev_mode' },
    });
  });

  it('persists tamperDetected when rejected records are present without excluded slots', async () => {
    const votes = new Map<number, StoredVoteRecord>([[0, createVote('A')]]);
    const session = createSession(votes);
    const zkvmInput = createZkvmInput();
    const zkvmResult = {
      ...createZkvmResult(),
      bitmapSeed: '0x' + '42'.repeat(32),
      totalVotes: 2,
      invalidVotes: 1,
      invalidPresentedSlots: 0,
      rejectedRecords: 1,
      excludedSlots: 0,
    } satisfies ZkVMExecutionResult;
    const store = createMockVoteStore();
    const createBundle = vi.fn<ProofBundleService['createBundle']>().mockResolvedValue(createProofBundleSuccess());

    const result = await finalizeSync(
      {
        sessionId: SESSION_ID,
        finalizationId: FINALIZATION_ID,
        queuedAtMs: QUEUED_AT_MS,
        voting: session,
        zkvmInput,
        electionConfig: buildDefaultElectionConfig(),
        expectedImageId: zkvmResult.imageId ?? '',
        scenario: {
          scenarios: [],
          scenariosApplied: [],
          tamperMode: 'none',
          claimedCounts: { A: 1, B: 0, C: 0, D: 0, E: 0 },
          claimedTotalVotes: 1,
          summary: { ignoredCount: 0, recountedCount: 0, userRecountChoice: null },
          scenarioResult: null,
        },
        allowDevMode: true,
        debugFinalize: false,
      },
      {
        store,
        getExecutor: () =>
          Promise.resolve({
            type: 'mock',
            execute: () => Promise.resolve(zkvmResult),
            version: '1.0',
          }),
        proofBundleService: { createBundle },
      },
    );

    expect(result.ok).toBe(true);
    const storedRecord = strictDefined(await store.getCurrentFinalizationRecord(SESSION_ID));
    const calledResult = readStoredAuthority(storedRecord);
    expect(storedRecord.sessionId).toBe('session-1');
    expect(calledResult.tamperDetected).toBe(true);
    expect(calledResult.journal.rejectedRecords).toBe(1);
    expect(calledResult.journal.excludedSlots).toBe(0);
  });

  it('commits receipt publication, sync verification, and bitmap disposition through one required primitive', async () => {
    const votes = new Map<number, StoredVoteRecord>([[0, createVote('A')]]);
    const session = createSession(votes);
    const zkvmResult = createZkvmResult();
    const receiptPublication = {
      receiptHash: '0x' + '12'.repeat(32),
      boardIndex: 100,
      timestamp: 1234,
    };
    const commitSuccessfulFinalization = vi
      .fn<MockVoteStore['commitSuccessfulFinalization']>()
      .mockImplementation((input) =>
        Promise.resolve({
          record: {
            ...input.record,
            finalizationResult: {
              ...input.record.finalizationResult,
              artifacts: {
                ...input.record.finalizationResult.artifacts,
                receiptPublication: { availability: 'available', publication: receiptPublication },
              },
            },
          },
          bitmap: input.bitmap,
          receiptPublication,
        }),
      );
    const createBundle = vi.fn<ProofBundleService['createBundle']>().mockResolvedValue(createProofBundleSuccess());
    const store = createMockVoteStore();
    Reflect.set(store, 'commitSuccessfulFinalization', commitSuccessfulFinalization);

    const result = await finalizeSync(
      {
        sessionId: SESSION_ID,
        finalizationId: FINALIZATION_ID,
        queuedAtMs: QUEUED_AT_MS,
        voting: session,
        zkvmInput: createZkvmInput(),
        electionConfig: buildDefaultElectionConfig(),
        expectedImageId: zkvmResult.imageId ?? '',
        scenario: {
          scenarios: ['S0'],
          scenariosApplied: ['S0'],
          tamperMode: 'none',
          claimedCounts: { A: 1, B: 0, C: 0, D: 0, E: 0 },
          claimedTotalVotes: 1,
          summary: { ignoredCount: 0, recountedCount: 0, userRecountChoice: null },
          scenarioResult: null,
        },
        allowDevMode: true,
        debugFinalize: false,
      },
      {
        store,
        getExecutor: () =>
          Promise.resolve({
            type: 'mock',
            execute: () => Promise.resolve(zkvmResult),
            version: '1.0',
          }),
        proofBundleService: { createBundle },
        now: () => 1234,
      },
    );

    expect(result.ok).toBe(true);
    expect(commitSuccessfulFinalization).toHaveBeenCalledOnce();
    const [commitInput] = strictDefined(commitSuccessfulFinalization.mock.calls[0]);
    const storedRecord = commitInput.record;
    expect(storedRecord).toMatchObject({
      sessionId: SESSION_ID,
      finalizationId: FINALIZATION_ID,
      scenarioContext: {
        scenarios: ['S0'],
        tamperMode: 'none',
      },
      state: {
        status: 'succeeded',
        finalizationId: FINALIZATION_ID,
        queuedAtMs: QUEUED_AT_MS,
        startedAtMs: QUEUED_AT_MS,
        completedAtMs: QUEUED_AT_MS,
      },
    });
    expect(storedRecord.finalizationResult.finalizationId).toBe(FINALIZATION_ID);
    expect(typeof commitInput.receipt?.receipt).toBe('string');
    expect(commitInput.receipt?.timestamp).toBe(1234);
    expect(commitInput).toMatchObject({
      bitmap: { availability: 'unavailable' },
      verificationResult: { status: 'dev_mode' },
    });
    readStoredAuthority(storedRecord);
    if (result.ok) {
      expect(result.value.finalizationResult.artifacts.receiptPublication).toEqual({
        availability: 'available',
        publication: {
          receiptHash: '0x' + '12'.repeat(32),
          boardIndex: 100,
          timestamp: 1234,
        },
      });
      expect(result.value.state).toEqual(storedRecord.state);
    }
  });

  it('does not mutate proof-derived counts for input tampering before bundle creation', async () => {
    const votes = new Map<number, StoredVoteRecord>([[0, createVote('A')]]);
    const session = createSession(votes);
    const zkvmInput = createZkvmInput();
    const zkvmResult = {
      ...createZkvmResult(),
      bitmapSeed: '0x' + '42'.repeat(32),
      validVotes: 1,
      invalidVotes: 0,
      missingSlots: 0,
      invalidPresentedSlots: 0,
      rejectedRecords: 0,
      excludedSlots: 0,
    } satisfies ZkVMExecutionResult;
    const createBundle = vi
      .fn<ProofBundleService['createBundle']>()
      .mockResolvedValue(createProofBundleSuccess({ status: 'success' }));

    const scenario: FinalizeScenarioContext = {
      scenarios: ['S5'],
      scenariosApplied: ['S5'],
      tamperMode: 'input',
      claimedCounts: { A: 0, B: 1, C: 0, D: 0, E: 0 },
      claimedTotalVotes: 1,
      summary: { ignoredCount: 3, recountedCount: 2, userRecountChoice: 'B' },
      scenarioResult: null,
    };

    const result = await finalizeSync(
      {
        sessionId: SESSION_ID,
        finalizationId: FINALIZATION_ID,
        queuedAtMs: QUEUED_AT_MS,
        voting: session,
        zkvmInput,
        electionConfig: buildDefaultElectionConfig(),
        expectedImageId: zkvmResult.imageId ?? '',
        scenario,
        allowDevMode: true,
        debugFinalize: false,
      },
      {
        store: createMockVoteStore(),
        getExecutor: () =>
          Promise.resolve({
            type: 'real',
            execute: () => Promise.resolve(zkvmResult),
            version: '1.0',
          }),
        proofBundleService: { createBundle },
      },
    );

    expect(result.ok).toBe(true);
    expect(createBundle).toHaveBeenCalledOnce();
    const bundleOptions = strictDefined(createBundle.mock.calls[0])[0];
    expect(bundleOptions.zkvmResult.validVotes).toBe(1);
    expect(bundleOptions.zkvmResult.invalidVotes).toBe(0);
    expect(bundleOptions.zkvmResult.missingSlots).toBe(0);
    expect(bundleOptions.zkvmResult.invalidPresentedSlots).toBe(0);
    expect(bundleOptions.zkvmResult.rejectedRecords).toBe(0);
    expect(bundleOptions.zkvmResult.excludedSlots).toBe(0);
  });

  it('keeps verifier status separate from the sync finalization response', async () => {
    const votes = new Map<number, StoredVoteRecord>([[0, createVote('A')]]);
    const session = createSession(votes);
    const zkvmInput = createZkvmInput();
    const zkvmResult = createZkvmResult();
    const createBundle = vi.fn<ProofBundleService['createBundle']>().mockResolvedValue(
      createProofBundleSuccess({
        status: 'success',
        report: {
          status: 'success',
          verifier_version: '0.1.0',
          verified_at: '2026-01-01T00:00:00.000Z',
          duration_ms: 42,
          expected_image_id: zkvmResult.imageId ?? '',
          receipt_image_id: zkvmResult.imageId ?? '',
          dev_mode_receipt: false,
        },
      }),
    );
    const store = createMockVoteStore();

    const result = await finalizeSync(
      {
        sessionId: SESSION_ID,
        finalizationId: FINALIZATION_ID,
        queuedAtMs: QUEUED_AT_MS,
        voting: session,
        zkvmInput,
        electionConfig: buildDefaultElectionConfig(),
        expectedImageId: zkvmResult.imageId ?? '',
        scenario: {
          scenarios: ['S0'],
          scenariosApplied: ['S0'],
          tamperMode: 'none',
          claimedCounts: { A: 1, B: 0, C: 0, D: 0, E: 0 },
          claimedTotalVotes: 1,
          summary: { ignoredCount: 0, recountedCount: 0, userRecountChoice: null },
          scenarioResult: null,
        },
        allowDevMode: true,
        debugFinalize: false,
      },
      {
        store,
        getExecutor: () =>
          Promise.resolve({
            type: 'real',
            execute: () => Promise.resolve(zkvmResult),
            version: '1.0',
          }),
        proofBundleService: { createBundle },
      },
    );

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.finalizationResult).not.toHaveProperty('verificationResult');
    }
    await expect(store.getVerificationResultRecord(SESSION_ID, FINALIZATION_ID)).resolves.toMatchObject({
      verificationResult: { status: 'success' },
    });
  });

  it('fails closed on an unsupported zkVM journal contract before persisting success', async () => {
    const votes = new Map<number, StoredVoteRecord>([[0, createVote('A')]]);
    const session = createSession(votes);
    const commitSuccessfulFinalization = vi.fn<MockVoteStore['commitSuccessfulFinalization']>();
    const createBundle = vi.fn();
    const zkvmResult = {
      ...createZkvmResult(),
      bitmapSeed: '0x' + '42'.repeat(32),
      methodVersion: CURRENT_METHOD_VERSION - 1,
    } satisfies ZkVMExecutionResult;

    const scenario: FinalizeScenarioContext = {
      scenarios: ['S0'],
      scenariosApplied: ['S0'],
      tamperMode: 'none',
      claimedCounts: { A: 1, B: 0, C: 0, D: 0, E: 0 },
      claimedTotalVotes: 1,
      summary: { ignoredCount: 0, recountedCount: 0, userRecountChoice: null },
      scenarioResult: null,
    };

    const result = await finalizeSync(
      {
        sessionId: SESSION_ID,
        finalizationId: FINALIZATION_ID,
        queuedAtMs: QUEUED_AT_MS,
        voting: session,
        zkvmInput: createZkvmInput(),
        electionConfig: buildDefaultElectionConfig(),
        expectedImageId: zkvmResult.imageId ?? '',
        scenario,
        allowDevMode: true,
        debugFinalize: false,
      },
      {
        store: createMockVoteStore({ commitSuccessfulFinalization }),
        getExecutor: () =>
          Promise.resolve({
            type: 'real',
            execute: () => Promise.resolve(zkvmResult),
            version: '1.0',
          }),
        proofBundleService: { createBundle },
      },
    );

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.kind).toBe('api');
      if (result.error.kind === 'api') {
        expect(result.error.code).toBe(ApplicationErrorCode.INTERNAL_ERROR);
        expect(readDetailsMessage(result.error.details)).toContain('Unsupported zkVM journal contract');
      }
    }
    expect(createBundle).not.toHaveBeenCalled();
    expect(commitSuccessfulFinalization).not.toHaveBeenCalled();
  });

  it('fails before verifier, publication, persistence, or bitmap side effects when exact user vote artifacts are unavailable', async () => {
    const votes = new Map<number, StoredVoteRecord>([[0, createVote('A')]]);
    const session = createSession(votes);
    const createBundle = vi.fn<ProofBundleService['createBundle']>();
    const store = createMockVoteStore();
    const commitSuccessfulFinalization = vi.spyOn(store, 'commitSuccessfulFinalization');
    const zkvmResult = createZkvmResult();

    buildUserVoteArtifactsMock.mockImplementationOnce(() => {
      throw new UserVoteArtifactsUnavailableErrorMock('Exact cast-time bulletin root is missing for user vote');
    });

    const result = await finalizeSync(
      {
        sessionId: SESSION_ID,
        finalizationId: FINALIZATION_ID,
        queuedAtMs: QUEUED_AT_MS,
        voting: session,
        zkvmInput: createZkvmInput(),
        electionConfig: buildDefaultElectionConfig(),
        expectedImageId: zkvmResult.imageId ?? '',
        scenario: {
          scenarios: ['S0'],
          scenariosApplied: ['S0'],
          tamperMode: 'none',
          claimedCounts: { A: 1, B: 0, C: 0, D: 0, E: 0 },
          claimedTotalVotes: 1,
          summary: { ignoredCount: 0, recountedCount: 0, userRecountChoice: null },
          scenarioResult: null,
        },
        allowDevMode: true,
        debugFinalize: false,
      },
      {
        store,
        getExecutor: () =>
          Promise.resolve({
            type: 'real',
            execute: () => Promise.resolve(zkvmResult),
            version: '1.0',
          }),
        proofBundleService: { createBundle },
      },
    );

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.kind).toBe('api');
      if (result.error.kind === 'api') {
        expect(result.error.code).toBe(ApplicationErrorCode.VERIFICATION_FAILED);
        expect(readDetailsMessage(result.error.details)).toContain('Exact cast-time bulletin root is missing');
      }
    }
    expect(createBundle).not.toHaveBeenCalled();
    expect(commitSuccessfulFinalization).not.toHaveBeenCalled();
    expect(session.votes.size).toBe(1);
  });

  it('returns an internal error when unexpected user vote artifact assembly fails', async () => {
    const votes = new Map<number, StoredVoteRecord>([[0, createVote('A')]]);
    const session = createSession(votes);
    const createBundle = vi.fn<ProofBundleService['createBundle']>();
    const store = createMockVoteStore();
    const commitSuccessfulFinalization = vi.spyOn(store, 'commitSuccessfulFinalization');
    const zkvmResult = createZkvmResult();
    const unexpectedError = new Error('unexpected artifact failure');
    const errorLog = vi.spyOn(logger, 'error').mockImplementation(() => undefined);

    buildUserVoteArtifactsMock.mockImplementationOnce(() => {
      throw unexpectedError;
    });

    const result = await finalizeSync(
      {
        sessionId: SESSION_ID,
        finalizationId: FINALIZATION_ID,
        queuedAtMs: QUEUED_AT_MS,
        voting: session,
        zkvmInput: createZkvmInput(),
        electionConfig: buildDefaultElectionConfig(),
        expectedImageId: zkvmResult.imageId ?? '',
        scenario: {
          scenarios: ['S0'],
          scenariosApplied: ['S0'],
          tamperMode: 'none',
          claimedCounts: { A: 1, B: 0, C: 0, D: 0, E: 0 },
          claimedTotalVotes: 1,
          summary: { ignoredCount: 0, recountedCount: 0, userRecountChoice: null },
          scenarioResult: null,
        },
        allowDevMode: true,
        debugFinalize: false,
      },
      {
        store,
        getExecutor: () =>
          Promise.resolve({
            type: 'real',
            execute: () => Promise.resolve(zkvmResult),
            version: '1.0',
          }),
        proofBundleService: { createBundle },
      },
    );

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.kind).toBe('api');
      if (result.error.kind === 'api') {
        expect(result.error.code).toBe(ApplicationErrorCode.INTERNAL_ERROR);
        expect(readDetailsMessage(result.error.details)).toBe('Failed to build exact user vote artifacts');
      }
    }
    expect(createBundle).not.toHaveBeenCalled();
    expect(commitSuccessfulFinalization).not.toHaveBeenCalled();
    expect(session.votes.size).toBe(1);
    expect(errorLog).toHaveBeenCalledOnce();
    expect(errorLog).toHaveBeenCalledWith('[API] Failed to build exact user vote artifacts', unexpectedError);
  });

  it('returns verifier failures with safe public details only', async () => {
    const votes = new Map<number, StoredVoteRecord>([[0, createVote('A')]]);
    const session = createSession(votes);
    const zkvmResult = createZkvmResult();
    const createBundle = vi.fn<ProofBundleService['createBundle']>().mockResolvedValue({
      ok: false,
      error: {
        type: 'verifier_failed',
        finalizationId: asFinalizationId('exec-1'),
        status: 'failed',
        report: {
          status: 'failed',
          verifier_version: '0.1.0',
          verified_at: '2026-01-01T00:00:00.000Z',
          duration_ms: 42,
          expected_image_id: zkvmResult.imageId ?? '',
          receipt_image_id: null,
          dev_mode_receipt: false,
          errors: ['ImageID mismatch'],
        },
      },
    });

    const result = await finalizeSync(
      {
        sessionId: SESSION_ID,
        finalizationId: FINALIZATION_ID,
        queuedAtMs: QUEUED_AT_MS,
        voting: session,
        zkvmInput: createZkvmInput(),
        electionConfig: buildDefaultElectionConfig(),
        expectedImageId: zkvmResult.imageId ?? '',
        scenario: {
          scenarios: ['S0'],
          scenariosApplied: ['S0'],
          tamperMode: 'none',
          claimedCounts: { A: 1, B: 0, C: 0, D: 0, E: 0 },
          claimedTotalVotes: 1,
          summary: { ignoredCount: 0, recountedCount: 0, userRecountChoice: null },
          scenarioResult: null,
        },
        allowDevMode: true,
        debugFinalize: false,
      },
      {
        store: createMockVoteStore(),
        getExecutor: () =>
          Promise.resolve({
            type: 'real',
            execute: () => Promise.resolve(zkvmResult),
            version: '1.0',
          }),
        proofBundleService: { createBundle },
      },
    );

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.kind).toBe('api');
      if (result.error.kind === 'api') {
        expect(result.error.code).toBe(ApplicationErrorCode.VERIFICATION_FAILED);
        expect(result.error.details).toMatchObject({
          status: 'failed',
          finalizationId: asFinalizationId('exec-1'),
          verificationReport: {
            status: 'failed',
            verifier_version: '0.1.0',
            duration_ms: 42,
            errors: ['ImageID mismatch'],
          },
        });
        expect(result.error.details).not.toHaveProperty('bundlePath');
        expect(result.error.details).not.toHaveProperty('reportPath');
        expect(result.error.details).not.toHaveProperty('bundleArchivePath');
        expect(result.error.details).not.toHaveProperty('bundleUrl');
        expect(result.error.details).not.toHaveProperty('reportUrl');
      }
    }
  });

  it('persists the exact included and seen bitmaps for real flows', async () => {
    const votes = new Map<number, StoredVoteRecord>([[0, createVote('A')]]);
    const session = createSession(votes);
    const zkvmInput = createZkvmInput();
    const exactBitmap = [false, true, true, true];
    const seenBitmap = [true, true, true, true];
    const store = createMockVoteStore();
    const zkvmResult = {
      bitmapSeed: '0x' + '42'.repeat(32),
      ...createZkvmResult(),
      treeSize: exactBitmap.length,
      verifiedTally: [3, 0, 0, 0, 0],
      validVotes: 3,
      invalidVotes: 1,
      totalVotes: 4,
      seenIndicesCount: 4,
      missingSlots: 0,
      invalidPresentedSlots: 1,
      rejectedRecords: 1,
      excludedSlots: 1,
      seenBitmapRoot: computeBitmapRoot(seenBitmap, { seed: '42'.repeat(32), kind: 'seen' }),
      includedBitmapRoot: computeBitmapRoot(exactBitmap, { seed: '42'.repeat(32), kind: 'included' }),
      seenBitmap,
      includedBitmap: exactBitmap,
      methodVersion: CURRENT_METHOD_VERSION,
    } satisfies ZkVMExecutionResult;

    const scenario: FinalizeScenarioContext = {
      scenarios: ['S0'],
      scenariosApplied: ['S0'],
      tamperMode: 'none',
      claimedCounts: { A: 3, B: 0, C: 0, D: 0, E: 0 },
      claimedTotalVotes: 4,
      summary: { ignoredCount: 0, recountedCount: 0, userRecountChoice: null },
      scenarioResult: null,
    };

    const result = await finalizeSync(
      {
        sessionId: SESSION_ID,
        finalizationId: FINALIZATION_ID,
        queuedAtMs: QUEUED_AT_MS,
        voting: session,
        zkvmInput: { ...zkvmInput, treeSize: exactBitmap.length },
        electionConfig: buildDefaultElectionConfig(),
        expectedImageId: zkvmResult.imageId ?? '',
        scenario,
        allowDevMode: true,
        debugFinalize: false,
      },
      {
        store,
        now: () => QUEUED_AT_MS + 1,
        getExecutor: () =>
          Promise.resolve({
            type: 'real',
            execute: () => Promise.resolve(zkvmResult),
            version: '1.0',
          }),
        proofBundleService: {
          createBundle: vi.fn().mockResolvedValue(createProofBundleSuccess({ status: 'success' })),
        },
      },
    );

    expect(result.ok).toBe(true);
    await expect(store.getBitmapData(SESSION_ID, FINALIZATION_ID)).resolves.toMatchObject({
      bitmapSeed: '0x' + '42'.repeat(32),
      includedBitmap: exactBitmap,
      includedBitmapRoot: computeBitmapRoot(exactBitmap, { seed: '42'.repeat(32), kind: 'included' }),
      seenBitmap,
      seenBitmapRoot: computeBitmapRoot(seenBitmap, { seed: '42'.repeat(32), kind: 'seen' }),
      treeSize: exactBitmap.length,
    });
    if (result.ok) {
      expect(result.value.finalizationResult.journal.seenBitmapRoot).toBe(
        computeBitmapRoot(seenBitmap, { seed: '42'.repeat(32), kind: 'seen' }),
      );
    }
  });

  it('stores a sanitized journal while keeping bitmap authority aligned with its sidecar', async () => {
    const votes = new Map<number, StoredVoteRecord>([[0, createVote('A')]]);
    const session = createSession(votes);
    const exactBitmap = [true];
    const zkvmResult = {
      ...createZkvmResult(),
      bitmapSeed: '0x' + '42'.repeat(32),
      seenBitmapRoot: computeBitmapRoot(exactBitmap, { seed: '42'.repeat(32), kind: 'seen' }),
      includedBitmapRoot: computeBitmapRoot(exactBitmap, { seed: '42'.repeat(32), kind: 'included' }),
      includedBitmap: exactBitmap,
    } satisfies ZkVMExecutionResult;

    const scenario: FinalizeScenarioContext = {
      scenarios: ['S0'],
      scenariosApplied: ['S0'],
      tamperMode: 'none',
      claimedCounts: { A: 1, B: 0, C: 0, D: 0, E: 0 },
      claimedTotalVotes: 1,
      summary: { ignoredCount: 0, recountedCount: 0, userRecountChoice: null },
      scenarioResult: null,
    };
    const createBundle = vi.fn<ProofBundleService['createBundle']>().mockResolvedValue(createProofBundleSuccess());
    const store = createMockVoteStore();

    const result = await finalizeSync(
      {
        sessionId: SESSION_ID,
        finalizationId: FINALIZATION_ID,
        queuedAtMs: QUEUED_AT_MS,
        voting: session,
        zkvmInput: createZkvmInput(),
        electionConfig: buildDefaultElectionConfig(),
        expectedImageId: zkvmResult.imageId ?? '',
        scenario,
        allowDevMode: true,
        debugFinalize: false,
      },
      {
        store,
        getExecutor: () =>
          Promise.resolve({
            type: 'mock',
            execute: () => Promise.resolve(zkvmResult),
            version: '1.0',
          }),
        proofBundleService: { createBundle },
      },
    );

    expect(result.ok).toBe(true);
    const storedRecord = strictDefined(await store.getCurrentFinalizationRecord(SESSION_ID));
    expect(storedRecord.sessionId).toBe('session-1');
    const authority = readStoredAuthority(storedRecord);
    expect(authority.journal.includedBitmapRoot).toBe(
      computeBitmapRoot(exactBitmap, { seed: '42'.repeat(32), kind: 'included' }),
    );
    expect(authority).not.toHaveProperty('verificationResult');
    expect(storedRecord.state).toMatchObject({
      status: 'succeeded',
      finalizationId: FINALIZATION_ID,
      queuedAtMs: QUEUED_AT_MS,
    });
    if (result.ok) {
      expect(result.value.finalizationId).toBe(FINALIZATION_ID);
    }
    expect(authority.artifacts.bitmap).toMatchObject({
      availability: 'available',
      proofSource: 'mock',
      data: {
        includedBitmap: exactBitmap,
        includedBitmapRoot: computeBitmapRoot(exactBitmap, { seed: '42'.repeat(32), kind: 'included' }),
      },
    });
    await expect(store.getBitmapData(SESSION_ID, FINALIZATION_ID)).resolves.toMatchObject({
      includedBitmap: exactBitmap,
      includedBitmapRoot: computeBitmapRoot(exactBitmap, { seed: '42'.repeat(32), kind: 'included' }),
    });
    expect('includedBitmap' in authority.journal).toBe(false);
  });

  it('fails closed before persistence when bundle creation returns a missing top-level finalization authority', async () => {
    const votes = new Map<number, StoredVoteRecord>([[0, createVote('A')]]);
    const session = createSession(votes);
    const commitSuccessfulFinalization = vi.fn<MockVoteStore['commitSuccessfulFinalization']>();
    const createBundle = vi
      .fn<ProofBundleService['createBundle']>()
      .mockResolvedValue(createProofBundleSuccess(undefined, '' as typeof FINALIZATION_ID));

    const result = await finalizeSync(
      {
        sessionId: SESSION_ID,
        finalizationId: FINALIZATION_ID,
        queuedAtMs: QUEUED_AT_MS,
        voting: session,
        zkvmInput: createZkvmInput(),
        electionConfig: buildDefaultElectionConfig(),
        expectedImageId: createZkvmResult().imageId ?? '',
        scenario: {
          scenarios: ['S0'],
          scenariosApplied: ['S0'],
          tamperMode: 'none',
          claimedCounts: { A: 1, B: 0, C: 0, D: 0, E: 0 },
          claimedTotalVotes: 1,
          summary: { ignoredCount: 0, recountedCount: 0, userRecountChoice: null },
          scenarioResult: null,
        },
        allowDevMode: true,
        debugFinalize: false,
      },
      {
        store: createMockVoteStore({ commitSuccessfulFinalization }),
        getExecutor: () =>
          Promise.resolve({
            type: 'mock',
            execute: () => Promise.resolve(createZkvmResult()),
            version: '1.0',
          }),
        proofBundleService: { createBundle },
      },
    );

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.kind).toBe('api');
      if (result.error.kind === 'api') {
        expect(result.error.code).toBe(ApplicationErrorCode.INVALID_FINALIZATION_ARTIFACT);
      }
    }
    expect(commitSuccessfulFinalization).not.toHaveBeenCalled();
  });
});
