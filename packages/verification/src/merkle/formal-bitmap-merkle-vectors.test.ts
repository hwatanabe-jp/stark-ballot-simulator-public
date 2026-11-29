import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import bitmapCasesJson from '../../../../docs/formal/generated-vectors/bitmap-cases.json';
import {
  computeBitmapRoot,
  buildBitmapMerkleTreeHexLevels,
  hashBitmapLeaf,
} from '@stark-ballot/zkvm-contract/zkvm/bitmap-core';
import { parseCurrentFormalVectorEnvelope } from '@stark-ballot/zkvm-contract/zkvm/formal-vectors';
import {
  buildAuthenticatedBitmapProofContext,
  generateBitmapMerkleProof,
  verifyBitmapMerkleProof,
} from './bitmap-merkle-tree';

const cases = parseCurrentFormalVectorEnvelope(bitmapCasesJson, 'bitmap-cases').payload;

describe('Lean individual bitmap Merkle vectors', () => {
  it.each(cases.flatMap((testCase) => testCase.commitments.map((commitment) => ({ testCase, commitment }))))(
    '$testCase.name $commitment.kind matches the independently generated nonce, preimage, leaf, root and path',
    ({ testCase, commitment }) => {
      const trueIndices = new Set(testCase.trueIndices);
      const bitmap = Array.from({ length: testCase.bitLength }, (_, index) => trueIndices.has(index));
      const context = { seed: commitment.seed, kind: commitment.kind };
      expect(commitment.leafCount).toBe(bitmap.length);
      expect(buildBitmapMerkleTreeHexLevels(bitmap, context)[0]).toHaveLength(commitment.leafCount);
      expect(computeBitmapRoot(bitmap, context)).toBe(commitment.root);
      expect(commitment.proofs.map((proof) => proof.bitIndex)).toEqual(testCase.probes.map((probe) => probe.bitIndex));
      for (const expected of commitment.proofs) {
        const leaf = { value: expected.value, nonce: expected.nonce };
        expect(hashBitmapLeaf(leaf, expected.bitIndex, commitment.kind)).toBe(expected.leafHash);
        expect(createHash('sha256').update(Buffer.from(expected.leafPreimageHex, 'hex')).digest('hex')).toBe(
          expected.leafHash,
        );
        expect(generateBitmapMerkleProof(bitmap, expected.bitIndex, context)).toEqual({
          leaf,
          bitIndex: expected.bitIndex,
          leafIndex: expected.leafIndex,
          auditPath: expected.auditPath,
        });
        expect(
          verifyBitmapMerkleProof(
            leaf,
            expected.auditPath,
            buildAuthenticatedBitmapProofContext({
              bitIndex: expected.bitIndex,
              treeSize: testCase.bitLength,
              expectedRoot: commitment.root,
              kind: commitment.kind,
            }),
          ),
        ).toEqual({ valid: true, included: expected.value, leafIndex: expected.bitIndex });
      }
      expect(() => generateBitmapMerkleProof(bitmap, bitmap.length, context)).toThrow('Index out of range');
    },
  );

  it('covers both kinds and the demo boundary as 64 separate leaves with six siblings', () => {
    for (const testCase of cases) {
      expect(testCase.commitments.map(({ kind }) => kind)).toEqual(
        testCase.bitLength === 0 ? [] : ['included', 'seen'],
      );
      if (testCase.bitLength === 0) {
        expect(() => generateBitmapMerkleProof([], 0, { seed: '42'.repeat(32), kind: 'included' })).toThrow();
      }
    }
    const demo = cases.find(({ bitLength }) => bitLength === 64);
    expect(demo).toBeDefined();
    for (const commitment of demo?.commitments ?? []) {
      expect(commitment.leafCount).toBe(64);
      expect(commitment.proofs.every(({ auditPath }) => auditPath.length === 6)).toBe(true);
    }
  });
});
