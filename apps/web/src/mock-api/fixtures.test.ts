import {
  buildBulletinProofResponse,
  buildBulletinResponse,
  buildConsistencyProofResponse,
  buildCurrentFinalizationResponse,
  buildFinalizationCancelResponse,
  buildFinalizationResponse,
  buildMockBitmapEvidence,
  buildSessionResponse,
  buildVerificationResourceResponse,
  MOCK_FINALIZATION_ID,
} from './fixtures';
import { VERIFICATION_CHECK_DEFINITIONS, type VerificationCheck } from '@stark-ballot/verification/checks';
import { deriveVerificationPresentationPolicy } from '@stark-ballot/verification/presentation-policy';
import {
  CurrentFinalizationResponseSchema,
  FinalizationResponseSchema,
} from '@stark-ballot/api-contract/schemas/finalizations';
import { VerificationResourceResponseSchema } from '@stark-ballot/api-contract/schemas/verification';
import { t } from '@stark-ballot/web/i18n';
import { en } from '@stark-ballot/web/i18n/translations/en';
import { projectVerificationResource } from '@stark-ballot/web/routes/verify/lib/verification-data';
import { resolveVerificationPagePresentation } from '@stark-ballot/web/routes/verify/lib/verification-presentation';
import { CURRENT_METHOD_VERSION } from '@stark-ballot/zkvm-contract/zkvm/types';
import { computeBitmapRoot } from '@stark-ballot/zkvm-contract/zkvm/bitmap-core';
import verifyS0Fixture from './fixtures/json/verification.get.S0.json';
import verifyS1Fixture from './fixtures/json/verification.get.S1.json';
import verifyS2Fixture from './fixtures/json/verification.get.S2.json';
import verifyS3Fixture from './fixtures/json/verification.get.S3.json';
import verifyS4Fixture from './fixtures/json/verification.get.S4.json';
import verifyS5Fixture from './fixtures/json/verification.get.S5.json';
import type { MockState } from './state';

const baseState: MockState = {
  sessionId: '11111111-2222-3333-4444-555555555555',
  capabilityToken: 'mock-capability-token-for-test',
  electionId: '550e8400-e29b-41d4-a716-446655440000',
  electionConfigHash: '0x' + 'a'.repeat(64),
  logId: '0x' + 'b'.repeat(64),
  animationSeed: '0xcccccccccccccccc',
  scenarioId: 'S3',
};

const cloneValue = <T>(value: T): T => structuredClone(value);

const withPatchedVerificationFixtureData = <T>(
  fixture: { data: Record<string, unknown> },
  mutate: (data: Record<string, unknown>) => void,
  run: () => T,
): T => {
  const originalData = cloneValue(fixture.data);
  mutate(fixture.data);
  try {
    return run();
  } finally {
    fixture.data = originalData;
  }
};

describe('mock api fixtures', () => {
  it.each([
    ['S0', verifyS0Fixture],
    ['S1', verifyS1Fixture],
    ['S2', verifyS2Fixture],
    ['S3', verifyS3Fixture],
    ['S4', verifyS4Fixture],
    ['S5', verifyS5Fixture],
  ] as const)('admits the %s verification fixture without retired flat fields', (_scenarioId, fixture) => {
    const parsed = VerificationResourceResponseSchema.parse(fixture);

    expect(parsed.data.availability).toBe('available');
    expect(Object.keys(fixture.data).sort()).toEqual(
      [
        'availability',
        'finalizationId',
        'journal',
        'presentation',
        'proofAuthority',
        'verification',
        'verifierResult',
        'voterEvidence',
      ].sort(),
    );
    expect(JSON.stringify(fixture)).not.toMatch(
      /"(?:journalStatus|verificationChecks|verificationReport|verificationStatus|verificationSteps)"/,
    );
  });

  it('buildSessionResponse overrides session identifiers', () => {
    const payload = buildSessionResponse(baseState) as { data?: Record<string, unknown> };
    const data = payload.data as Record<string, unknown>;
    expect(data['sessionId']).toBe(baseState.sessionId);
    expect(data['capabilityToken']).toBe(baseState.capabilityToken);
    expect(data).not.toHaveProperty('artifactContractId');
    expect(data['electionId']).toBe(baseState.electionId);
    expect(data['electionConfigHash']).toBe(baseState.electionConfigHash);
    expect(data['logId']).toBe(baseState.logId);
  });

  it('buildVerificationResourceResponse groups scenario authority and presentation fields', () => {
    const parsed = VerificationResourceResponseSchema.parse(
      buildVerificationResourceResponse(baseState, 1730000000000),
    );
    const data = parsed.data;
    expect(data.availability).toBe('available');
    expect(data.presentation.scenarioId).toBe('S3');
    expect(data.proofAuthority.logId).toBe(baseState.logId);
    expect(data.proofAuthority.missingSlots).toBe(1);
    expect(data.proofAuthority.invalidPresentedSlots).toBe(0);
    expect(data.proofAuthority.rejectedRecords).toBe(0);
    expect(data.proofAuthority.excludedSlots).toBe(1);
    expect(data.presentation.botVotesSummary?.affectedBotIds).toEqual([1]);
  });

  it('buildVerificationResourceResponse maps stark step status from state', () => {
    const parsed = VerificationResourceResponseSchema.parse(
      buildVerificationResourceResponse(
        {
          ...baseState,
          scenarioId: 'S0',
          verificationStatus: 'success',
        },
        1730000000000,
      ),
    );
    const starkStep = parsed.data.verification.steps.find((step) => step.id === 'stark_verification');
    expect(starkStep?.status).toBe('success');
  });

  it('buildVerificationResourceResponse derives verification checks from scenario evidence', () => {
    const parsed = VerificationResourceResponseSchema.parse(
      buildVerificationResourceResponse(
        {
          ...baseState,
          scenarioId: 'S2',
          verificationStatus: 'success',
        },
        1730000000000,
      ),
    );
    const checks = parsed.data.verification.checks;
    const countedCheck = checks.find((check) => check.id === 'counted_tally_consistent');
    expect(checks).toHaveLength(VERIFICATION_CHECK_DEFINITIONS.length);
    expect(countedCheck?.status).toBe('failed');
    expect(parsed.data.presentation.policy.fullyVerifiedLabelEligible).toBe(false);
  });

  it('explains the missing voter record in the S1 verification resource and page summary', () => {
    const { data: resource } = VerificationResourceResponseSchema.parse(
      buildVerificationResourceResponse(
        { ...baseState, scenarioId: 'S1', verificationStatus: 'dev_mode' },
        1730000000000,
      ),
    );
    expect(resource.verification.checks.find((check) => check.id === 'counted_my_vote_included')).toMatchObject({
      status: 'failed',
      noteKey: 'pages.verify.stepsCard.notes.myVoteIncluded.notPresented',
    });

    const { data } = projectVerificationResource(resource, null);
    const { summary } = resolveVerificationPagePresentation({
      data,
      starkStep: { status: 'success' },
      sthSourcesConfigured: false,
      verificationStarted: true,
      sequenceComplete: true,
      t: (key) => t('en', key),
    });
    expect(summary?.subMessage).toBe(en.pages.verify.resultSummary.userVoteMissingSub);
  });

  it.each([
    ['S0', 'fully_verified', true],
    ['S1', 'user_vote_excluded', false],
    ['S2', 'published_tally_mismatch', false],
    ['S3', 'votes_excluded', false],
    ['S4', 'published_tally_mismatch', false],
    ['S5', 'votes_excluded', false],
  ] as const)(
    'preserves %s presentation semantics after browser-local cast checks',
    (scenarioId, expectedSummary, expectedEligibility) => {
      const parsed = VerificationResourceResponseSchema.parse(
        buildVerificationResourceResponse(
          {
            ...baseState,
            scenarioId,
            verificationStatus: 'success',
          },
          1730000000000,
        ),
      );
      const resource = parsed.data;
      const checks: VerificationCheck[] = resource.verification.checks.map((check) => {
        const status = check.id.startsWith('cast_') ? 'success' : check.status;
        const baseCheck = {
          id: check.id,
          evidence: check.evidence,
          inputs: [...check.inputs],
          ...(check.derivedFrom !== undefined ? { derivedFrom: check.derivedFrom } : {}),
        };
        if ('noteKey' in check && (status === 'failed' || status === 'not_run')) {
          return { ...baseCheck, status, noteKey: check.noteKey };
        }
        return { ...baseCheck, status };
      });
      const policy = deriveVerificationPresentationPolicy({
        availability: 'available',
        checks,
        context: {
          missingSlots: resource.proofAuthority.missingSlots,
          invalidPresentedSlots: resource.proofAuthority.invalidPresentedSlots,
          rejectedRecords: resource.proofAuthority.rejectedRecords,
          excludedSlots: resource.proofAuthority.excludedSlots,
        },
        verificationStatus: resource.verifierResult.status,
        ...(resource.verifierResult.report ? { verificationReportStatus: resource.verifierResult.report.status } : {}),
      });

      expect(policy.summary?.status).toBe(expectedSummary);
      expect(policy.fullyVerifiedLabelEligible).toBe(expectedEligibility);
    },
  );

  it('buildVerificationResourceResponse returns a canonical current journal when requested', () => {
    const parsed = VerificationResourceResponseSchema.parse(
      buildVerificationResourceResponse(baseState, 1730000000000, { includeJournal: true }),
    );
    const data = parsed.data;

    expect(data.journal.representation).toBe('included');
    if (data.journal.representation !== 'included') {
      throw new Error('Expected canonical journal to be included');
    }
    expect(data.journal.value.methodVersion).toBe(CURRENT_METHOD_VERSION);
    expect(data.journal.value.bulletinRoot).toBe(data.proofAuthority.bulletinRoot);
    expect(data.journal.value.missingSlots).toBe(data.proofAuthority.missingSlots);
    expect(data.journal.value.invalidPresentedSlots).toBe(data.proofAuthority.invalidPresentedSlots);
    expect(data.journal.value.validVotes).toBe(
      data.proofAuthority.verifiedTally.reduce((sum, count) => sum + count, 0),
    );
    expect(data.journal.value.excludedSlots).toBe(data.proofAuthority.excludedSlots);
  });

  it('fails closed when a current-contract fixture is missing verifiedTally', () => {
    expect(() =>
      withPatchedVerificationFixtureData(
        verifyS0Fixture as { data: Record<string, unknown> },
        (data) => {
          delete (data['proofAuthority'] as Record<string, unknown>)['verifiedTally'];
        },
        () =>
          buildVerificationResourceResponse({ ...baseState, scenarioId: 'S0' }, 1730000000000, {
            includeJournal: true,
          }),
      ),
    ).toThrow('data.proofAuthority.verifiedTally');
  });

  it('derives journal totalVotes from counted and rejected records', () => {
    const payload = withPatchedVerificationFixtureData(
      verifyS5Fixture as { data: Record<string, unknown> },
      (data) => {
        const authority = data['proofAuthority'] as Record<string, unknown>;
        authority['rejectedRecords'] = 3;
      },
      () =>
        buildVerificationResourceResponse({ ...baseState, scenarioId: 'S5' }, 1730000000000, { includeJournal: true }),
    );
    const parsed = VerificationResourceResponseSchema.parse(payload);

    if (parsed.data.journal.representation !== 'included') {
      throw new Error('Expected canonical journal to be included');
    }

    expect(parsed.data.proofAuthority.rejectedRecords).toBe(3);
    expect(parsed.data.journal.value.validVotes).toBe(63);
    expect(parsed.data.journal.value.invalidVotes).toBe(3);
    expect(parsed.data.journal.value.totalVotes).toBe(66);
    expect(parsed.data.journal.value.totalVotes).toBe(
      parsed.data.journal.value.validVotes + parsed.data.journal.value.invalidVotes,
    );
  });

  it('buildCurrentFinalizationResponse returns a canonical succeeded finalization resource', () => {
    const now = 1730000245000;
    const parsed = CurrentFinalizationResponseSchema.parse(
      buildCurrentFinalizationResponse(
        {
          ...baseState,
          finalizationId: MOCK_FINALIZATION_ID,
          finalizationQueuedAtMs: now - 22000,
          finalizationStartedAtMs: now - 20000,
          finalizationCompletedAtMs: now - 1000,
        },
        now,
      ),
    );
    const resource = parsed.data;

    expect(resource?.status).toBe('succeeded');
    if (resource?.status !== 'succeeded') {
      throw new Error('Expected succeeded finalization resource');
    }
    expect(resource.result.authority.journal.methodVersion).toBe(CURRENT_METHOD_VERSION);
    expect(resource.result.authority.journal.missingSlots).toBe(resource.result.presentation.missingSlots);
    expect(resource.result.authority.journal.invalidPresentedSlots).toBe(
      resource.result.presentation.invalidPresentedSlots,
    );
    expect(resource.result.authority.journal.validVotes).toBe(
      resource.result.presentation.verifiedTally.reduce((sum: number, count: number) => sum + count, 0),
    );
    expect(resource.result.authority.journal.excludedSlots).toBe(resource.result.presentation.excludedSlots);
  });

  it.each([
    { scenarioId: 'S0', expectedUserIncluded: true },
    { scenarioId: 'S1', expectedUserIncluded: false },
    { scenarioId: 'S2', expectedUserIncluded: true },
    { scenarioId: 'S3', expectedUserIncluded: true },
    { scenarioId: 'S4', expectedUserIncluded: true },
    { scenarioId: 'S5', expectedUserIncluded: true },
  ] as const)(
    'derives canonical bitmap evidence for $scenarioId from the same authority as verification resources',
    ({ scenarioId, expectedUserIncluded }) => {
      const state: MockState = { ...baseState, scenarioId, bulletinIndex: 0 };
      const evidence = buildMockBitmapEvidence(state, 64);
      const verification = VerificationResourceResponseSchema.parse(
        buildVerificationResourceResponse(state, 1730000000000),
      );

      expect(evidence.includedBitmap).toHaveLength(verification.data.proofAuthority.treeSize);
      expect(evidence.seenBitmap).toHaveLength(verification.data.proofAuthority.treeSize);
      expect(evidence.includedBitmap[0]).toBe(expectedUserIncluded);
      expect(evidence.seenBitmap[0]).toBe(expectedUserIncluded);
      expect(evidence.includedBitmap.filter(Boolean)).toHaveLength(
        verification.data.proofAuthority.verifiedTally.reduce((sum, count) => sum + count, 0),
      );
      expect(evidence.seenBitmap.filter(Boolean)).toHaveLength(verification.data.proofAuthority.seenIndicesCount);
      expect(evidence.includedBitmapRoot).toBe(
        computeBitmapRoot(evidence.includedBitmap, { seed: '42'.repeat(32), kind: 'included' }),
      );
      expect(evidence.seenBitmapRoot).toBe(
        computeBitmapRoot(evidence.seenBitmap, { seed: '42'.repeat(32), kind: 'seen' }),
      );
      expect(evidence.includedBitmapRoot).toBe(verification.data.proofAuthority.includedBitmapRoot);
      expect(evidence.seenBitmapRoot).toBe(verification.data.proofAuthority.seenBitmapRoot);
    },
  );

  it('buildFinalizationResponse returns resource identity without a retired status URL', () => {
    const payload = buildFinalizationResponse(
      {
        ...baseState,
        finalizationId: MOCK_FINALIZATION_ID,
        finalizationQueuedAtMs: 1730000000000,
        finalizationStartedAtMs: 1730000002000,
        finalizationCompletedAtMs: 1730000362000,
      },
      1730000000000,
    );
    const parsed = FinalizationResponseSchema.parse(payload);

    expect(parsed.data.finalizationId).toBe(MOCK_FINALIZATION_ID);
    expect(parsed.data).not.toHaveProperty('statusUrl');
  });

  it('omits the scheduled start on a failure before admission, including later reads', () => {
    const { data } = CurrentFinalizationResponseSchema.parse(
      buildCurrentFinalizationResponse(
        {
          ...baseState,
          finalizationId: MOCK_FINALIZATION_ID,
          finalizationQueuedAtMs: 1000,
          finalizationStartedAtMs: 2000,
          finalizationFailedAtMs: 1500,
        },
        3000,
      ),
    );
    expect(data?.status).toBe('failed');
    expect(data).not.toHaveProperty('startedAtMs');
  });

  it('buildFinalizationResponse derives presentation mirrors from the journal', () => {
    const parsed = FinalizationResponseSchema.parse(
      buildFinalizationResponse(
        {
          ...baseState,
          scenarioId: 'S0',
          finalizationId: MOCK_FINALIZATION_ID,
          finalizationQueuedAtMs: 1,
          finalizationStartedAtMs: 2,
          finalizationCompletedAtMs: 3,
        },
        4,
      ),
    );
    if (parsed.data.status !== 'succeeded') {
      throw new Error('Expected succeeded finalization resource');
    }
    const { authority, presentation } = parsed.data.result;

    expect(authority.journal.methodVersion).toBe(CURRENT_METHOD_VERSION);
    expect(authority.journal.bulletinRoot).toBe(presentation.bulletinRoot);
    expect(authority.journal.missingSlots).toBe(presentation.missingSlots);
    expect(authority.journal.invalidPresentedSlots).toBe(presentation.invalidPresentedSlots);
    expect(authority.journal.validVotes).toBe(
      presentation.verifiedTally.reduce((sum: number, count: number) => sum + count, 0),
    );
    expect(authority.journal.excludedSlots).toBe(presentation.excludedSlots);
    expect(authority.journal.seenIndicesCount).toBe(presentation.seenIndicesCount);
  });

  it('buildBulletinResponse returns paged commitments and metadata', () => {
    const state: MockState = {
      ...baseState,
      commitment: '0x' + 'e'.repeat(64),
      bulletinIndex: 3,
    };
    const response = buildBulletinResponse(state, { offset: 0, limit: 10, now: 1730000000000 }) as {
      data?: {
        commitments?: string[];
      };
      meta?: {
        page?: {
          nextOffset?: number | null;
          hasMore?: boolean;
        };
      };
    };
    const payload = response.data as { commitments?: string[] };
    expect(payload.commitments).toHaveLength(10);
    expect(payload.commitments?.[3]).toBe(state.commitment);
    expect(payload).not.toHaveProperty('nextOffset');
    expect(payload).not.toHaveProperty('hasMore');
    expect(response.meta?.page).toEqual({
      nextOffset: 10,
      hasMore: true,
    });
  });

  it('buildBulletinProofResponse returns inclusion proof for user vote', () => {
    const state: MockState = {
      ...baseState,
      commitment: '0x' + 'e'.repeat(64),
      bulletinIndex: 2,
      voteId: '00000000-0000-4000-8000-000000000001',
    };
    const response = buildBulletinProofResponse(state, state.voteId ?? 'missing') as {
      data?: {
        voteId?: string;
        proof?: { leafIndex?: number; merklePath?: string[] };
      };
    };
    const payload = response.data as {
      voteId?: string;
      proof?: { leafIndex?: number; merklePath?: string[] };
    };
    expect(payload.voteId).toBe(state.voteId);
    expect(payload.proof?.leafIndex).toBe(state.bulletinIndex);
    expect((payload.proof?.merklePath ?? []).length).toBeGreaterThan(0);
  });

  it('buildConsistencyProofResponse returns proof metadata', () => {
    const state: MockState = {
      ...baseState,
      commitment: '0x' + 'e'.repeat(64),
      bulletinIndex: 0,
    };
    const response = buildConsistencyProofResponse(state, {
      fromTreeSize: 1,
      toTreeSize: 64,
      now: 1730000000000,
    }) as {
      data?: {
        fromTreeSize?: number;
        toTreeSize?: number;
        rootAtFromTreeSize?: string;
        rootAtToTreeSize?: string;
        proofNodes?: string[];
        generatedAtMs?: number;
      };
    };
    const payload = response.data as {
      fromTreeSize?: number;
      toTreeSize?: number;
      rootAtFromTreeSize?: string;
      rootAtToTreeSize?: string;
      proofNodes?: string[];
      generatedAtMs?: number;
    };
    expect(payload.fromTreeSize).toBe(1);
    expect(payload.toTreeSize).toBe(64);
    expect(payload.rootAtFromTreeSize?.startsWith('0x')).toBe(true);
    expect(payload.rootAtToTreeSize?.startsWith('0x')).toBe(true);
    expect((payload.proofNodes ?? []).length).toBeGreaterThan(0);
    expect(payload.generatedAtMs).toBe(1730000000000);
  });

  it('buildFinalizationCancelResponse returns failed resource', () => {
    const response = buildFinalizationCancelResponse(
      {
        ...baseState,
        finalizationId: MOCK_FINALIZATION_ID,
        finalizationQueuedAtMs: 1729999999000,
        finalizationFailedAtMs: 1730000000000,
        finalizationError: {
          code: 'USER_CANCELLED',
          message: 'Cancelled from test',
        },
      },
      {
        finalizationId: MOCK_FINALIZATION_ID,
        reason: 'Cancelled from test',
        now: 1730000000000,
      },
    );
    const payload = FinalizationResponseSchema.parse(response).data;
    expect(payload.status).toBe('failed');
    if (payload.status !== 'failed') {
      throw new Error('Expected failed finalization resource');
    }
    expect(payload.error.code).toBe('USER_CANCELLED');
    expect(payload.error.message).toContain('Cancelled');
  });
});
