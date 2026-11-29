import { describe, expect, it } from 'vitest';
import { computeBitmapRoot } from '@stark-ballot/zkvm-contract/zkvm/bitmap-core';
import { generateBitmapMerkleProof } from '@stark-ballot/verification/merkle/bitmap-merkle-tree';
import { asAuthenticatedBitmapTreeSize } from './bitmap-proof-types';
import { explainVoteInclusionStatus, verifyBitmapProof } from './bitmap-verifier';

const seed = '42'.repeat(32);
function evidence(included: boolean, seen: boolean) {
  const includedBits = [true, included, false];
  const seenBits = [true, seen, true];
  const inc = { seed, kind: 'included' as const };
  const pres = { seed, kind: 'seen' as const };
  return {
    roots: {
      includedBitmapRoot: computeBitmapRoot(includedBits, inc),
      seenBitmapRoot: computeBitmapRoot(seenBits, pres),
    },
    options: {
      includedProof: generateBitmapMerkleProof(includedBits, 1, inc),
      seenProof: generateBitmapMerkleProof(seenBits, 1, pres),
      treeSize: asAuthenticatedBitmapTreeSize(3),
    },
  };
}
describe('individual vote status explanation', () => {
  it.each([
    [true, true, 'counted'],
    [false, true, 'presented_but_invalid'],
    [false, false, 'not_presented'],
  ] as const)('explains included=%s seen=%s from authenticated leaves', (included, seen, status) => {
    const { roots, options } = evidence(included, seen);
    const result = explainVoteInclusionStatus(1, roots, options);
    expect(result).toMatchObject({ valid: true, included, seen, statusDetail: status });
  });
  it('does not guess exclusion reasons when seen evidence is missing or invalid', () => {
    const { roots, options } = evidence(false, false);
    expect(
      explainVoteInclusionStatus(1, roots, { includedProof: options.includedProof, treeSize: options.treeSize })
        .statusDetail,
    ).toBe('unknown_excluded');
    expect(explainVoteInclusionStatus(1, roots, { ...options, seenProof: options.includedProof }).statusDetail).toBe(
      'unknown_excluded',
    );
    expect(explainVoteInclusionStatus(1, { includedBitmapRoot: roots.includedBitmapRoot }, options).statusDetail).toBe(
      'unknown_excluded',
    );
  });
  it('rejects invalid included proof and invalid requested positions', () => {
    const { roots, options } = evidence(true, true);
    expect(explainVoteInclusionStatus(1, roots, { ...options, includedProof: options.seenProof })).toMatchObject({
      valid: false,
      statusDetail: 'unknown_excluded',
    });
    for (const index of [-1, 0, 3, Number.NaN]) {
      expect(
        verifyBitmapProof(options.includedProof, index, roots.includedBitmapRoot, {
          treeSize: options.treeSize,
          kind: 'included',
        }).valid,
      ).toBe(false);
    }
  });
});
