import { describe, expect, it } from 'vitest';
import bitmapArtifactsSentinel from '../../../../zkvm/contract-core/testdata/current-bitmap-artifacts-sentinel.json';
import { computeBitmapRoot } from './bitmap';
import {
  createIncludedBitmapArtifact,
  createSeenBitmapArtifact,
  parseIncludedBitmapArtifact,
  parseSeenBitmapArtifact,
} from './bitmap-artifacts';

describe('bitmap artifact contract', () => {
  it('admits the Rust-owned current bitmap artifact sentinel', () => {
    expect(parseIncludedBitmapArtifact(bitmapArtifactsSentinel.included)).toEqual(bitmapArtifactsSentinel.included);
    expect(parseSeenBitmapArtifact(bitmapArtifactsSentinel.seen)).toEqual(bitmapArtifactsSentinel.seen);
  });

  it.each([
    {
      create: (bitmap: boolean[], root: string) =>
        createIncludedBitmapArtifact({
          bitmapSeed: '0x' + '42'.repeat(32),
          includedBitmap: bitmap,
          includedBitmapRoot: root,
          treeSize: bitmap.length,
        }),
      parse: parseIncludedBitmapArtifact,
      bitmapKey: 'includedBitmap',
    },
    {
      create: (bitmap: boolean[], root: string) =>
        createSeenBitmapArtifact({
          bitmapSeed: '0x' + '42'.repeat(32),
          seenBitmap: bitmap,
          seenBitmapRoot: root,
          treeSize: bitmap.length,
        }),
      parse: parseSeenBitmapArtifact,
      bitmapKey: 'seenBitmap',
    },
  ] as const)('creates and exactly admits the $bitmapKey artifact', ({ create, parse, bitmapKey }) => {
    const bitmap = [true, false, true];
    const artifact = create(
      bitmap,
      computeBitmapRoot(bitmap, { seed: '42'.repeat(32), kind: bitmapKey === 'seenBitmap' ? 'seen' : 'included' }),
    );

    expect(parse(artifact)).toEqual(artifact);
    const { bitmapSeed: _seed, ...unblindedArtifact } = artifact;
    void _seed;
    expect(parse(unblindedArtifact)).toBeNull();
    expect(parse({ ...artifact, bitmapSeed: '0x' + '43'.repeat(32) })).toBeNull();
    expect(parse({ ...artifact, compatibilityMarker: 'retired' })).toBeNull();
  });
});
