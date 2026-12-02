import { normalizeHexString } from '@stark-ballot/crypto-primitives';
import type { VoteReceipt } from '../shared/types';
import type { VerificationCheck } from './verification-checks';

export type CastRecord = Pick<VoteReceipt, 'voteId' | 'bulletinIndex' | 'bulletinRootAtCast'>;
export type CastRecordComparison = 'match' | 'mismatch' | 'missing_saved_record' | 'missing_server_receipt';

/** Bind the admitted server consistency result to the record retained by the voter. */
export function applyRecordedCastChecks(
  checks: readonly VerificationCheck[],
  saved: CastRecord | undefined,
  receipt: CastRecord | undefined,
): { checks: VerificationCheck[]; comparison: CastRecordComparison } {
  let comparison: CastRecordComparison;
  if (!saved) {
    comparison = 'missing_saved_record';
  } else if (!receipt) {
    comparison = 'missing_server_receipt';
  } else if (
    saved.voteId === receipt.voteId &&
    saved.bulletinIndex === receipt.bulletinIndex &&
    normalizeHexString(saved.bulletinRootAtCast) === normalizeHexString(receipt.bulletinRootAtCast)
  ) {
    return { checks: [...checks], comparison: 'match' };
  } else {
    comparison = 'mismatch';
  }
  const serverStatus = checks.find((check) => check.id === 'recorded_consistency_proof')?.status;
  const status = comparison === 'mismatch' || serverStatus === 'failed' ? 'failed' : 'not_run';
  return {
    comparison,
    checks: checks.map((check) =>
      check.id === 'recorded_consistency_proof' || check.id === 'recorded_root_at_cast_consistent'
        ? { ...check, status }
        : check,
    ),
  };
}
