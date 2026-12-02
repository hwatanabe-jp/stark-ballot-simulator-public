import type { VerificationReadResult } from '@stark-ballot/web/api/verification-read';
import type {
  AvailableVerificationResource,
  CurrentZkVMJournal,
} from '@stark-ballot/api-contract/schemas/verification';
import type { DownloadCandidate, ReportCandidate } from '@stark-ballot/web/api/artifacts';
import {
  buildAuthenticatedBundleDownloadUrl,
  buildAuthenticatedReportDownloadUrl,
} from '@stark-ballot/web/api/artifacts';
import type { VerificationStepId, VerificationStepStatus } from '@stark-ballot/web/knowledge';
import type { SessionData } from '@stark-ballot/web/session/types';
import { type VerificationCheck } from '@stark-ballot/verification/checks';
import {
  deriveVerificationPresentationPolicy,
  projectVerificationPresentationSteps,
  type VerificationPresentationPolicyResult,
} from '@stark-ballot/verification/presentation-policy';
import type { PublicVerificationReport } from '@stark-ballot/verification/public-result';
import type { VerificationStatus, VoteReceipt } from '@stark-ballot/verification/shared/types';
import type { Receipt as DetectionReceipt, VoteData as DetectionVoteData } from '@stark-ballot/verification/types';
import type { VoteChoice } from '@stark-ballot/verification/shared/constants';
import { isSafeVerifierSegment } from '@stark-ballot/validation/safe-verifier-segment';
import { omitUndefinedProperties } from '@stark-ballot/validation/definedProperties';
import { evaluateBrowserLocalCastEvidence } from './local-cast-evidence';
import type { CastRecordComparison } from '@stark-ballot/verification/recorded-cast-checks';

export interface VerificationPayload {
  castRecordComparison?: CastRecordComparison;
  electionId?: string;
  electionConfigHash?: string;
  tally?: {
    counts?: Record<VoteChoice, number>;
    totalVotes?: number;
    tamperedCount?: number;
  };
  totalVotes?: number;
  scenarioId?: string;
  verificationStatus?: VerificationStatus;
  verificationReport?: PublicVerificationReport;
  verificationSteps?: Array<{
    id: VerificationStepId;
    status: VerificationStepStatus;
    inputs?: string[];
    error?: string;
  }>;
  verificationChecks?: VerificationCheck[];
  presentationPolicy?: VerificationPresentationPolicyResult;
  imageId?: string;
  tamperDetected?: boolean;
  verifiedTally?: number[];
  bulletinRoot?: string;
  missingSlots?: number;
  invalidPresentedSlots?: number;
  rejectedRecords?: number;
  validVotes?: number;
  totalExpected?: number;
  treeSize?: number;
  excludedSlots?: number;
  sthDigest?: string;
  seenBitmapRoot?: string;
  includedBitmapRoot?: string;
  inputCommitment?: string;
  seenIndicesCount?: number;
  journalStatus?: 'available' | 'omitted';
  journal?: CurrentZkVMJournal;
  voteReceipt?: VoteReceipt;
  userVote?: {
    commitment: string;
    voteId?: string;
    proof?: {
      leafIndex: number;
      treeSize: number;
      merklePath: string[];
      bulletinRootAtCast: string;
    };
  };
  botVotesSummary?: {
    total?: number;
    affectedBotIds?: number[];
    source: string;
  };
  finalizationId?: string;
}

type VerificationResourceProjection =
  | {
      availability: 'available';
      data: VerificationPayload;
    }
  | {
      availability: 'unavailable' | 'corrupt';
      data: null;
      message: string;
      responseStatus: number;
    };

interface VerificationProjectionOptions {
  sthSourcesConfigured?: boolean;
}

export function resolveStarkStatus(
  verificationStatus?: VerificationStatus,
  verificationReport?: { status?: VerificationStatus },
): VerificationStatus {
  if (verificationStatus === 'running' || verificationStatus === 'not_run') {
    return verificationStatus;
  }
  return verificationReport?.status ?? verificationStatus ?? 'not_run';
}

function buildPresentationPolicy(
  resource: AvailableVerificationResource,
  checks: readonly VerificationCheck[],
  options: VerificationProjectionOptions,
): VerificationPresentationPolicyResult {
  return deriveVerificationPresentationPolicy({
    availability: 'available',
    checks,
    context: {
      missingSlots: resource.proofAuthority.missingSlots,
      invalidPresentedSlots: resource.proofAuthority.invalidPresentedSlots,
      rejectedRecords: resource.proofAuthority.rejectedRecords,
      excludedSlots: resource.proofAuthority.excludedSlots,
      sthSourcesConfigured: options.sthSourcesConfigured === true,
      devModeEvidence: resource.verifierResult.report?.dev_mode_receipt === true,
    },
    verificationStatus: resource.verifierResult.status,
    ...(resource.verifierResult.report ? { verificationReportStatus: resource.verifierResult.report.status } : {}),
  });
}

function projectUserVote(resource: AvailableVerificationResource): NonNullable<VerificationPayload['userVote']> {
  const evidence = resource.voterEvidence;
  if (evidence.availability === 'available') {
    return {
      commitment: evidence.userVote.commitment,
      voteId: evidence.userVote.voteId,
      proof: {
        leafIndex: evidence.userVote.proof.leafIndex,
        treeSize: evidence.userVote.proof.treeSize,
        merklePath: [...evidence.userVote.proof.merklePath],
        bulletinRootAtCast: evidence.userVote.proof.bulletinRootAtCast,
      },
    };
  }
  if (evidence.reason === 'exact_proof_unavailable') {
    return {
      commitment: evidence.userVote.commitment,
      voteId: evidence.userVote.voteId,
    };
  }
  return {
    commitment: evidence.userVote.commitment,
  };
}

export function projectVerificationResource(
  resource: VerificationReadResult,
  session: SessionData | null,
  options: VerificationProjectionOptions = {},
): VerificationResourceProjection {
  if (resource.availability !== 'available') {
    return {
      availability: resource.availability,
      data: null,
      message: resource.message,
      responseStatus: resource.responseStatus,
    };
  }

  const localEvidence = evaluateBrowserLocalCastEvidence(resource, session);
  if (!localEvidence) {
    return {
      availability: 'corrupt',
      data: null,
      message: 'Verification checks are incomplete or duplicated',
      responseStatus: 200,
    };
  }

  const policy = buildPresentationPolicy(resource, localEvidence.checks, options);
  const journal = resource.journal.representation === 'included' ? resource.journal.value : undefined;
  const proof = resource.proofAuthority;
  const report = resource.verifierResult.report;

  return {
    availability: 'available',
    data: {
      electionId: proof.electionId,
      electionConfigHash: proof.electionConfigHash,
      tally: {
        counts: { ...resource.presentation.tally.counts },
        totalVotes: resource.presentation.tally.totalVotes,
        tamperedCount: resource.presentation.tally.tamperedCount,
      },
      totalVotes: resource.presentation.tally.totalVotes,
      scenarioId: resource.presentation.scenarioId,
      verificationStatus: resource.verifierResult.status,
      ...(report
        ? {
            verificationReport: {
              ...report,
              ...('errors' in report && report.errors ? { errors: [...report.errors] } : {}),
            },
          }
        : {}),
      verificationSteps: projectVerificationPresentationSteps(resource.verification.steps, policy),
      verificationChecks: localEvidence.checks,
      castRecordComparison: localEvidence.comparison,
      presentationPolicy: policy,
      imageId: proof.imageId,
      ...omitUndefinedProperties({ tamperDetected: resource.presentation.tamperDetected }),
      verifiedTally: [...proof.verifiedTally],
      bulletinRoot: proof.bulletinRoot,
      missingSlots: proof.missingSlots,
      invalidPresentedSlots: proof.invalidPresentedSlots,
      rejectedRecords: proof.rejectedRecords,
      validVotes: proof.verifiedTally.reduce((sum, votes) => sum + votes, 0),
      totalExpected: proof.totalExpected,
      treeSize: proof.treeSize,
      excludedSlots: proof.excludedSlots,
      sthDigest: proof.sthDigest,
      ...omitUndefinedProperties({ seenBitmapRoot: proof.seenBitmapRoot }),
      includedBitmapRoot: proof.includedBitmapRoot,
      inputCommitment: proof.inputCommitment,
      seenIndicesCount: proof.seenIndicesCount,
      journalStatus: journal ? 'available' : 'omitted',
      ...omitUndefinedProperties({ journal }),
      ...omitUndefinedProperties({ voteReceipt: localEvidence.voteReceipt }),
      userVote: projectUserVote(resource),
      ...omitUndefinedProperties({
        botVotesSummary: resource.presentation.botVotesSummary
          ? {
              source: resource.presentation.botVotesSummary.source,
              ...omitUndefinedProperties({ total: resource.presentation.botVotesSummary.total }),
              ...(resource.presentation.botVotesSummary.affectedBotIds
                ? { affectedBotIds: [...resource.presentation.botVotesSummary.affectedBotIds] }
                : {}),
            }
          : undefined,
      }),
      finalizationId: resource.finalizationId,
    },
  };
}

export function resolveBundleCandidate(data: VerificationPayload | null, sessionId?: string): DownloadCandidate | null {
  if (
    !data?.finalizationId ||
    !sessionId ||
    !isSafeVerifierSegment(sessionId) ||
    !isSafeVerifierSegment(data.finalizationId)
  ) {
    return null;
  }
  return {
    kind: 'bundle',
    url: buildAuthenticatedBundleDownloadUrl(sessionId, data.finalizationId),
    source: 'authenticated-endpoint',
    sessionId,
    finalizationId: data.finalizationId,
  };
}

export function resolveReportCandidate(data: VerificationPayload | null, sessionId?: string): ReportCandidate | null {
  if (
    !data?.finalizationId ||
    !sessionId ||
    !isSafeVerifierSegment(sessionId) ||
    !isSafeVerifierSegment(data.finalizationId)
  ) {
    return null;
  }
  return {
    kind: 'report',
    url: buildAuthenticatedReportDownloadUrl(sessionId, data.finalizationId),
    source: 'authenticated-endpoint',
    sessionId,
    finalizationId: data.finalizationId,
  };
}

export function buildDetectionReceipt(data: VerificationPayload): DetectionReceipt | null {
  const bulletinRoot = data.bulletinRoot || data.voteReceipt?.bulletinRootAtCast;
  const tally = data.tally;
  const counts = tally?.counts;
  if (!bulletinRoot || !counts) {
    return null;
  }
  return omitUndefinedProperties({
    tally: counts,
    bulletinRoot,
    totalVotes: tally.totalVotes ?? 0,
    tamperedCount: tally.tamperedCount ?? 0,
    missingSlots: data.missingSlots,
    invalidPresentedSlots: data.invalidPresentedSlots,
    rejectedRecords: data.rejectedRecords,
    excludedSlots: data.excludedSlots,
    validVotes: data.validVotes,
    verifiedTally: data.verifiedTally,
  });
}

export function buildDetectionVote(data: VerificationPayload, session: SessionData | null): DetectionVoteData | null {
  const proof = data.userVote?.proof;
  if (!data.userVote || !proof || !session?.myVote || !session.myRand) {
    return null;
  }
  return {
    commitment: data.userVote.commitment,
    path: proof.merklePath,
    leafIndex: proof.leafIndex,
    choice: session.myVote,
    random: session.myRand,
    treeSize: proof.treeSize,
  };
}
