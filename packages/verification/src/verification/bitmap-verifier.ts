import type { AuthenticatedBitmapTreeSize, BitmapProofResponse, BitmapVerificationResult } from './bitmap-proof-types';
import { asAuthenticatedBitmapTreeSize, asBitmapBitIndex } from './bitmap-proof-types';
import {
  buildAuthenticatedBitmapProofContext,
  verifyBitmapMerkleProof,
} from '@stark-ballot/verification/merkle/bitmap-merkle-tree';
import type { BitmapCommitmentKind } from '@stark-ballot/zkvm-contract/zkvm/bitmap-core';
import { omitUndefinedProperties } from '@stark-ballot/validation/definedProperties';

/**
 * Options for bitmap verification
 */
interface BitmapVerificationOptions {
  /** Proof materials admitted by the runtime boundary. */
  proof: BitmapProofResponse;
  /** Expected bitmap length supplied by the caller to check the proof shape. */
  treeSize: AuthenticatedBitmapTreeSize;
}

interface ExplainedBitmapVerificationOptions {
  includedProof: BitmapProofResponse;
  seenProof?: BitmapProofResponse;
  treeSize: AuthenticatedBitmapTreeSize;
}

/**
 * Extended verification result with privacy notice
 */
interface ExtendedVerificationResult extends BitmapVerificationResult {
  /** Privacy notice about information disclosure */
  privacyNotice: string;
}

type VoteInclusionStatus = 'counted' | 'presented_but_invalid' | 'not_presented' | 'unknown_excluded';

interface ExplainedVoteInclusionResult extends ExtendedVerificationResult {
  seen?: boolean;
  statusDetail: VoteInclusionStatus;
}

export function verifyBitmapProof(
  proofResponse: BitmapProofResponse,
  bitIndex: number,
  expectedRoot: string,
  options: Pick<BitmapVerificationOptions, 'treeSize'> & { kind: BitmapCommitmentKind },
): BitmapVerificationResult {
  let context;
  try {
    context = buildAuthenticatedBitmapProofContext({
      bitIndex,
      treeSize: options.treeSize,
      expectedRoot,
      kind: options.kind,
    });
  } catch {
    return {
      valid: false,
      included: false,
      leafIndex: Number.isSafeInteger(bitIndex) && bitIndex >= 0 ? bitIndex : 0,
    };
  }
  return verifyBitmapMerkleProof(proofResponse.leaf, proofResponse.auditPath, context);
}

/**
 * Verify whether a vote was counted from admitted bitmap proof material
 *
 * @param myIndex - My vote index (bulletin index)
 * @param includedBitmapRoot - Expected counted bitmap root supplied by the caller
 * @param options - Verification options
 * @returns Extended verification result with privacy warning
 */
export function verifyMyVoteWasCounted(
  myIndex: number,
  includedBitmapRoot: string,
  options: BitmapVerificationOptions,
): ExtendedVerificationResult {
  const result = verifyAdmittedBitmapProof(myIndex, includedBitmapRoot, options.proof, options.treeSize, 'included');

  return {
    ...result,
    privacyNotice: '証明は対象の1票の状態だけを開示します。',
  };
}

export function explainVoteInclusionStatus(
  myIndex: number,
  input: {
    includedBitmapRoot: string;
    seenBitmapRoot?: string;
  },
  options: ExplainedBitmapVerificationOptions,
): ExplainedVoteInclusionResult {
  const includedResult = verifyMyVoteWasCounted(myIndex, input.includedBitmapRoot, {
    proof: options.includedProof,
    treeSize: options.treeSize,
  });
  if (!includedResult.valid) {
    return {
      ...includedResult,
      statusDetail: 'unknown_excluded',
    };
  }

  if (includedResult.included) {
    return {
      ...includedResult,
      ...omitUndefinedProperties({ seen: true }),
      statusDetail: 'counted',
    };
  }

  if (!input.seenBitmapRoot) {
    return {
      ...includedResult,
      statusDetail: 'unknown_excluded',
    };
  }

  if (!options.seenProof) {
    return {
      ...includedResult,
      statusDetail: 'unknown_excluded',
    };
  }
  const seenResult = verifyAdmittedBitmapProof(
    myIndex,
    input.seenBitmapRoot,
    options.seenProof,
    options.treeSize,
    'seen',
  );
  return {
    ...includedResult,
    valid: includedResult.valid,
    ...omitUndefinedProperties({ seen: seenResult.valid ? seenResult.included : undefined }),
    statusDetail: seenResult.valid
      ? seenResult.included
        ? 'presented_but_invalid'
        : 'not_presented'
      : 'unknown_excluded',
  };
}

function verifyAdmittedBitmapProof(
  myIndex: number,
  expectedRoot: string,
  proof: BitmapProofResponse,
  treeSizeValue: AuthenticatedBitmapTreeSize,
  kind: BitmapCommitmentKind,
): BitmapVerificationResult {
  const bitIndex = asBitmapBitIndex(myIndex);
  const treeSize = asAuthenticatedBitmapTreeSize(treeSizeValue);

  return verifyBitmapProof(proof, bitIndex, expectedRoot, { treeSize, kind });
}
