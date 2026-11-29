import { describe, expect, it } from 'vitest';
import { computeBitmapRoot, createBitmapLeaf, hashBitmapLeaf } from '@stark-ballot/zkvm-contract/zkvm/bitmap-core';
import {
  buildAuthenticatedBitmapProofContext,
  generateBitmapMerkleProof,
  verifyBitmapMerkleProof,
} from './bitmap-merkle-tree';

const seed = '42'.repeat(32);
const commitment = { seed, kind: 'included' as const };
function fixture(bits: boolean[], index: number) {
  return {
    proof: generateBitmapMerkleProof(bits, index, commitment),
    context: buildAuthenticatedBitmapProofContext({
      bitIndex: index,
      treeSize: bits.length,
      expectedRoot: computeBitmapRoot(bits, commitment),
      kind: 'included',
    }),
  };
}
describe('individual bitmap leaf proofs', () => {
  it.each([1, 2, 3, 7, 8, 9, 31, 32, 33, 63, 64, 65, 255, 256, 257, 511, 512, 513, 1025])(
    'authenticates boundary and middle slots in a %i leaf tree, including odd-node promotion',
    (length) => {
      const bits = Array.from({ length }, (_, i) => i % 3 === 0);
      for (const index of new Set([0, Math.floor(length / 2), length - 1])) {
        const { proof, context } = fixture(bits, index);
        expect(proof.leafIndex).toBe(index);
        expect(verifyBitmapMerkleProof(proof.leaf, proof.auditPath, context)).toEqual({
          valid: true,
          included: bits[index],
          leafIndex: index,
        });
      }
    },
  );
  it('returns one opening and six sibling hashes for the 64-vote demo', () => {
    const { proof, context } = fixture(Array(64).fill(true), 0);
    expect(proof.auditPath).toHaveLength(6);
    expect(Object.keys(proof.leaf).sort()).toEqual(['nonce', 'value']);
    expect(JSON.stringify(proof)).not.toContain(seed);
    const other = createBitmapLeaf(true, 1, commitment);
    expect(other.nonce).not.toBe(proof.leaf.nonce);
    for (const value of [false, true]) {
      expect(hashBitmapLeaf({ value, nonce: proof.leaf.nonce }, 1, 'included')).not.toBe(proof.auditPath[0]?.hash);
    }
    expect(verifyBitmapMerkleProof(other, proof.auditPath, context).valid).toBe(false);
  });
  it('separates seeds and bitmap kinds even when all values agree', () => {
    const bits = [true, true];
    expect(computeBitmapRoot(bits, commitment)).not.toBe(computeBitmapRoot(bits, { seed, kind: 'seen' }));
    expect(computeBitmapRoot(bits, commitment)).not.toBe(
      computeBitmapRoot(bits, { seed: '43'.repeat(32), kind: 'included' }),
    );
    const { proof, context } = fixture(bits, 0);
    expect(verifyBitmapMerkleProof(proof.leaf, proof.auditPath, { ...context, kind: 'seen' }).valid).toBe(false);
  });
  it('rejects wrong values, nonces, roots, indices, tree shapes and malformed hashes', () => {
    const { proof, context } = fixture([true, false, true], 0);
    expect(verifyBitmapMerkleProof({ ...proof.leaf, value: false }, proof.auditPath, context).valid).toBe(false);
    expect(verifyBitmapMerkleProof({ ...proof.leaf, nonce: '00'.repeat(32) }, proof.auditPath, context).valid).toBe(
      false,
    );
    expect(verifyBitmapMerkleProof({ ...proof.leaf, nonce: 'aa' }, proof.auditPath, context).valid).toBe(false);
    for (const patch of [{ bitIndex: 1 }, { bitIndex: 3 }, { treeSize: 1 }, { expectedRoot: '00'.repeat(32) }]) {
      expect(
        verifyBitmapMerkleProof(
          proof.leaf,
          proof.auditPath,
          buildAuthenticatedBitmapProofContext({ ...context, ...patch }),
        ).valid,
      ).toBe(false);
    }
    expect(verifyBitmapMerkleProof(proof.leaf, [], context).valid).toBe(false);
    expect(
      verifyBitmapMerkleProof(
        proof.leaf,
        proof.auditPath.map((n) => ({ ...n, position: 'left' })),
        context,
      ).valid,
    ).toBe(false);
    expect(
      verifyBitmapMerkleProof(
        proof.leaf,
        proof.auditPath.map((n) => ({ ...n, hash: 'ff' })),
        context,
      ).valid,
    ).toBe(false);
  });
  it('requires a real slot, valid seed and an authenticated positive tree size', () => {
    expect(() => generateBitmapMerkleProof([], 0, commitment)).toThrow();
    expect(() => generateBitmapMerkleProof([true], -1, commitment)).toThrow();
    expect(() => generateBitmapMerkleProof([true], 0.5, commitment)).toThrow();
    expect(() => computeBitmapRoot([true], { ...commitment, seed: '' })).toThrow();
    expect(() =>
      buildAuthenticatedBitmapProofContext({
        bitIndex: 0,
        treeSize: 0,
        expectedRoot: '00'.repeat(32),
        kind: 'included',
      }),
    ).toThrow();
  });
});
