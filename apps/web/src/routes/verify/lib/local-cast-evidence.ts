import type { AvailableVerificationResource } from '@stark-ballot/api-contract/schemas/verification';
import type { SessionData } from '@stark-ballot/web/session/types';
import {
  evaluateLocalCastChecks,
  overlayLocalCastChecks,
  type LocalCastCheckResults,
} from '@stark-ballot/verification/local-cast-checks';
import type { VerificationCheck } from '@stark-ballot/verification/checks';
import type { VoteReceipt } from '@stark-ballot/verification/shared/types';
import {
  applyRecordedCastChecks,
  type CastRecord,
  type CastRecordComparison,
} from '@stark-ballot/verification/recorded-cast-checks';

interface BrowserLocalCastEvidence {
  checks: VerificationCheck[];
  results: LocalCastCheckResults;
  comparison: CastRecordComparison;
  voteReceipt?: VoteReceipt;
}

function projectVoteReceipt(resource: AvailableVerificationResource): VoteReceipt | undefined {
  if (resource.voterEvidence.availability !== 'available') {
    return undefined;
  }
  const receipt = resource.voterEvidence.voteReceipt;
  return {
    voteId: receipt.voteId,
    commitment: receipt.commitment,
    bulletinIndex: receipt.bulletinIndex,
    bulletinRootAtCast: receipt.bulletinRootAtCast,
    timestamp: receipt.castAtMs,
    ...(receipt.inputCommitment ? { inputCommitment: receipt.inputCommitment } : {}),
  };
}

export function browserCastOpening(session: SessionData | null) {
  return {
    ...(session?.electionId ? { electionId: session.electionId } : {}),
    ...(session?.myVote ? { choice: session.myVote } : {}),
    ...(session?.myRand ? { random: session.myRand } : {}),
  };
}

export function browserCastRecord(session: SessionData | null): CastRecord | undefined {
  if (session?.voteId === undefined) return undefined;
  const { voteId, bulletinIndex, bulletinRootAtCast } = session;
  return { voteId, bulletinIndex, bulletinRootAtCast };
}

export function evaluateBrowserLocalCastEvidence(
  resource: AvailableVerificationResource,
  session: SessionData | null,
): BrowserLocalCastEvidence | null {
  const voteReceipt = projectVoteReceipt(resource);
  const results = evaluateLocalCastChecks({
    ...browserCastOpening(session),
    ...(voteReceipt ? { voteReceipt } : {}),
  });
  const serverChecks: VerificationCheck[] = resource.verification.checks.map((check) => {
    const baseCheck = {
      id: check.id,
      evidence: check.evidence,
      inputs: [...check.inputs],
      ...(check.derivedFrom ? { derivedFrom: check.derivedFrom } : {}),
    };
    if ('noteKey' in check) {
      return { ...baseCheck, status: check.status, noteKey: check.noteKey };
    }
    return { ...baseCheck, status: check.status };
  });
  const checks = overlayLocalCastChecks(serverChecks, results);
  if (!checks) {
    return null;
  }
  return {
    ...applyRecordedCastChecks(checks, browserCastRecord(session), voteReceipt),
    results,
    ...(voteReceipt ? { voteReceipt } : {}),
  };
}
