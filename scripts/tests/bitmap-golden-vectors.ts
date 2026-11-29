import {
  CURRENT_BITMAP_GOLDEN_VECTOR_GENERATOR,
  CURRENT_BITMAP_GOLDEN_VECTOR_TYPE,
  type BitmapGoldenCase,
  type CurrentBitmapGoldenVectors,
} from '@stark-ballot/zkvm-contract/zkvm/bitmap-golden-vectors';
import { computeBitmapRoot } from '@stark-ballot/zkvm-contract/zkvm/bitmap';
import { generateBitmapMerkleProof } from '@stark-ballot/verification/merkle/bitmap-merkle-tree';

interface BitmapGoldenSeed {
  readonly bitLength: number;
  readonly trueIndices: readonly number[];
  readonly probes: readonly number[];
}

const BITMAP_GOLDEN_SEEDS: readonly BitmapGoldenSeed[] = [
  { bitLength: 1, trueIndices: [0], probes: [0] },
  {
    bitLength: 255,
    trueIndices: [0, 254],
    probes: [0, 254],
  },
  {
    bitLength: 256,
    trueIndices: Array.from({ length: 256 }, (_, index) => index),
    probes: [0, 127, 255],
  },
  {
    bitLength: 257,
    trueIndices: [0, 255, 256],
    probes: [0, 255, 256],
  },
  {
    bitLength: 511,
    trueIndices: [0, 255, 256, 510],
    probes: [0, 255, 256, 510],
  },
  {
    bitLength: 512,
    trueIndices: [255, 256, 511],
    probes: [0, 255, 256, 511],
  },
  {
    bitLength: 513,
    trueIndices: [0, 256, 512],
    probes: [0, 255, 256, 512],
  },
  {
    bitLength: 1_025,
    trueIndices: [0, 512, 1_024],
    probes: [0, 255, 256, 512, 1_024],
  },
];

function buildCase(seed: BitmapGoldenSeed, kind: BitmapGoldenCase['kind']): BitmapGoldenCase {
  const trueIndices = new Set(seed.trueIndices);
  const bitmap = Array.from({ length: seed.bitLength }, (_, index) => trueIndices.has(index));
  return {
    seed: '42'.repeat(32),
    kind,
    name: `${seed.bitLength}-slots-${kind}`,
    bitLength: seed.bitLength,
    trueIndices: [...seed.trueIndices],
    probes: [...seed.probes],
    root: computeBitmapRoot(bitmap, { seed: '42'.repeat(32), kind }),
    proofs: seed.probes.map((bitIndex) => generateBitmapMerkleProof(bitmap, bitIndex, { seed: '42'.repeat(32), kind })),
  };
}

export function buildBitmapGoldenVectors(): CurrentBitmapGoldenVectors {
  return {
    envelopeType: CURRENT_BITMAP_GOLDEN_VECTOR_TYPE,
    generatedBy: CURRENT_BITMAP_GOLDEN_VECTOR_GENERATOR,
    cases: BITMAP_GOLDEN_SEEDS.flatMap((seed) => [buildCase(seed, 'included'), buildCase(seed, 'seen')]),
  };
}
