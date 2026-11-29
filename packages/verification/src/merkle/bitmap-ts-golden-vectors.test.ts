import { describe, expect, it } from 'vitest';
import goldenVectorsJson from '../../../../zkvm/contract-core/testdata/bitmap-ts-golden-vectors.json';
import { computeBitmapRoot } from '@stark-ballot/zkvm-contract/zkvm/bitmap';
import {
  parseCurrentBitmapGoldenVectors,
  type BitmapGoldenCase,
} from '@stark-ballot/zkvm-contract/zkvm/bitmap-golden-vectors';
import { generateBitmapMerkleProof } from './bitmap-merkle-tree';

const goldenVectors = parseCurrentBitmapGoldenVectors(goldenVectorsJson);

function buildBitmap(testCase: BitmapGoldenCase): boolean[] {
  const trueIndices = new Set(testCase.trueIndices);
  return Array.from({ length: testCase.bitLength }, (_, index) => trueIndices.has(index));
}

describe('bitmap TypeScript golden vectors', () => {
  it.each(goldenVectors.cases)('$name root and proofs match current TypeScript implementation', (testCase) => {
    const bitmap = buildBitmap(testCase);

    expect(computeBitmapRoot(bitmap, { seed: testCase.seed, kind: testCase.kind })).toBe(testCase.root);

    for (const expectedProof of testCase.proofs) {
      expect(
        generateBitmapMerkleProof(bitmap, expectedProof.bitIndex, { seed: testCase.seed, kind: testCase.kind }),
      ).toEqual(expectedProof);
    }
  });
});
