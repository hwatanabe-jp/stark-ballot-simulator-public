import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { computeBitmapRoot } from '@stark-ballot/zkvm-contract/zkvm/bitmap-core';
import {
  buildAuthenticatedBitmapProofContext,
  generateBitmapMerkleProof,
  verifyBitmapMerkleProof,
} from './bitmap-merkle-tree';

describe('individual bitmap proof properties', () => {
  it('authenticates only the selected value, index and kind under independent random seeds', () => {
    fc.assert(
      fc.property(
        fc.array(fc.boolean(), { minLength: 1, maxLength: 1030 }),
        fc.nat(),
        fc.uint8Array({ minLength: 32, maxLength: 32 }),
        fc.constantFrom('included' as const, 'seen' as const),
        (bitmap, selector, bytes, kind) => {
          const seed = Buffer.from(bytes).toString('hex');
          const index = selector % bitmap.length;
          const commitment = { seed, kind };
          const proof = generateBitmapMerkleProof(bitmap, index, commitment);
          const context = buildAuthenticatedBitmapProofContext({
            bitIndex: index,
            treeSize: bitmap.length,
            expectedRoot: computeBitmapRoot(bitmap, commitment),
            kind,
          });
          expect(verifyBitmapMerkleProof(proof.leaf, proof.auditPath, context)).toEqual({
            valid: true,
            included: bitmap[index],
            leafIndex: index,
          });
          expect(
            verifyBitmapMerkleProof({ ...proof.leaf, value: !proof.leaf.value }, proof.auditPath, context).valid,
          ).toBe(false);
          expect(
            verifyBitmapMerkleProof(proof.leaf, proof.auditPath, {
              ...context,
              kind: kind === 'seen' ? 'included' : 'seen',
            }).valid,
          ).toBe(false);
          if (bitmap.length > 1) {
            const neighbor = generateBitmapMerkleProof(bitmap, (index + 1) % bitmap.length, commitment);
            expect(proof.leaf.nonce).not.toBe(neighbor.leaf.nonce);
            expect(verifyBitmapMerkleProof(neighbor.leaf, proof.auditPath, context).valid).toBe(false);
          }
        },
      ),
      { numRuns: 64 },
    );
  });
});
