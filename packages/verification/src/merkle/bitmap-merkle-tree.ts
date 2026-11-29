import {
  buildBitmapMerkleTreeHexLevels,
  createBitmapLeaf,
  hashBitmapInternalNodeHex,
  hashBitmapLeaf,
  isBitmapHashHex,
  type BitmapCommitmentContext,
  type BitmapCommitmentKind,
  type BitmapLeaf,
} from '@stark-ballot/zkvm-contract/zkvm/bitmap-core';
import {
  asAuthenticatedBitmapTreeSize,
  asBitmapBitIndex,
  asBitmapRoot,
  type AuthenticatedBitmapProofContext,
  type BitmapProofResponse,
  type BitmapVerificationResult,
} from '@stark-ballot/verification/bitmap-proof-types';

interface BitmapMerkleProof extends BitmapProofResponse {
  leafIndex: number;
  bitIndex: number;
}

export function generateBitmapMerkleProof(
  bitmap: boolean[],
  bitIndex: number,
  context: BitmapCommitmentContext,
): BitmapMerkleProof {
  const value = bitmap[bitIndex];
  if (!Number.isSafeInteger(bitIndex) || bitIndex < 0 || value === undefined) throw new Error('Index out of range');
  const levels = buildBitmapMerkleTreeHexLevels(bitmap, context);
  const auditPath: BitmapProofResponse['auditPath'] = [];
  let current = bitIndex;
  for (const level of levels.slice(0, -1)) {
    const sibling = level[current % 2 === 0 ? current + 1 : current - 1];
    if (sibling !== undefined) auditPath.push({ hash: sibling, position: current % 2 === 0 ? 'right' : 'left' });
    current = Math.floor(current / 2);
  }
  return { leaf: createBitmapLeaf(value, bitIndex, context), auditPath, leafIndex: bitIndex, bitIndex };
}

export function buildAuthenticatedBitmapProofContext(input: {
  bitIndex: number;
  treeSize: number;
  expectedRoot: string;
  kind: BitmapCommitmentKind;
}): AuthenticatedBitmapProofContext {
  if (input.kind !== 'included' && input.kind !== 'seen') throw new Error('Invalid bitmap kind');
  return {
    bitIndex: asBitmapBitIndex(input.bitIndex),
    treeSize: asAuthenticatedBitmapTreeSize(input.treeSize),
    expectedRoot: asBitmapRoot(input.expectedRoot),
    kind: input.kind,
  };
}

export function verifyBitmapMerkleProof(
  leaf: BitmapLeaf,
  auditPath: BitmapProofResponse['auditPath'],
  context: AuthenticatedBitmapProofContext,
): BitmapVerificationResult {
  const invalid = { valid: false, included: false, leafIndex: context.bitIndex };
  if (!Number.isSafeInteger(context.treeSize) || context.treeSize <= 0 || context.bitIndex >= context.treeSize)
    return invalid;
  const positions = deriveAuditPathPositions(context.bitIndex, context.treeSize);
  if (
    auditPath.length !== positions.length ||
    auditPath.some((node, index) => node.position !== positions[index] || !isBitmapHashHex(node.hash))
  )
    return invalid;
  try {
    let current = hashBitmapLeaf(leaf, context.bitIndex, context.kind);
    for (const node of auditPath) {
      current =
        node.position === 'left'
          ? hashBitmapInternalNodeHex(node.hash, current)
          : hashBitmapInternalNodeHex(current, node.hash);
    }
    if (current !== context.expectedRoot.replace(/^0x/, '').toLowerCase()) return invalid;
    return { valid: true, included: leaf.value, leafIndex: context.bitIndex };
  } catch {
    return invalid;
  }
}

function deriveAuditPathPositions(index: number, count: number): Array<'left' | 'right'> {
  const positions: Array<'left' | 'right'> = [];
  while (count > 1) {
    if ((index % 2 === 0 ? index + 1 : index - 1) < count) positions.push(index % 2 === 0 ? 'right' : 'left');
    index = Math.floor(index / 2);
    count = Math.ceil(count / 2);
  }
  return positions;
}
