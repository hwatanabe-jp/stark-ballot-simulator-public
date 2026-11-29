import { buildDefaultElectionConfig, hashElectionConfig } from '@stark-ballot/zkvm-contract/zkvm/election-config';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { RFC6962MerkleTree } from '@stark-ballot/merkle/rfc6962-merkle-tree';
import { computeBitmapRoot } from '@stark-ballot/zkvm-contract/zkvm/bitmap';
import { computeCommitment } from '@stark-ballot/zkvm-contract/zkvm/types';
import {
  parseIncludedBitmapArtifact,
  parseSeenBitmapArtifact,
} from '@stark-ballot/zkvm-contract/zkvm/bitmap-artifacts';
import { normalizeHexString } from '@stark-ballot/crypto-primitives';

interface FixtureVote {
  commitment: number[];
  choice: number;
  random: number[];
  index: number;
  merkle_path: number[][];
}

interface ZkvmFixture {
  election_config_hash: number[];
  bitmap_seed: number[];
  election_id: number[];
  bulletin_root: number[];
  tree_size: number;
  votes: FixtureVote[];
}

function fixturePath(fileName: string): string {
  return path.resolve(process.cwd(), 'zkvm', 'test-data', fileName);
}

function loadFixture(fileName: string): ZkvmFixture {
  return JSON.parse(readFileSync(fixturePath(fileName), 'utf-8')) as ZkvmFixture;
}

function toHex(bytes: number[]): string {
  return `0x${Buffer.from(bytes).toString('hex')}`;
}

function toUuid(bytes: number[]): string {
  const hex = Buffer.from(bytes).toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

describe('checked-in zkVM fixtures', () => {
  it('binds both eight-slot elections to their config and corrupts only the first ballot path', () => {
    const valid = loadFixture('test-fixture-valid.json');
    const tampered = loadFixture('test-fixture-tampered.json');
    expect(valid.tree_size).toBe(8);
    expect(toHex(valid.election_config_hash)).toBe(
      hashElectionConfig({
        ...buildDefaultElectionConfig(),
        totalExpected: 8,
        botCount: 7,
        merkleTreeDepth: 3,
      }),
    );
    expect(tampered).toEqual({
      ...valid,
      votes: valid.votes.map((vote, i) =>
        i === 0
          ? {
              ...vote,
              merkle_path: [Array(32).fill(0), ...vote.merkle_path.slice(1)],
            }
          : vote,
      ),
    });
    expect(tampered.votes[0]?.merkle_path).not.toEqual(valid.votes[0]?.merkle_path);
  });

  it('uses the RFC 6962 empty root for both bitmap kinds', () => {
    for (const kind of ['included', 'seen'] as const) {
      expect(computeBitmapRoot([], { seed: '42'.repeat(32), kind })).toBe(
        '0xe3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
      );
    }
  });

  it('admits the private bitmap snapshots against the valid input seed and tree size', () => {
    const fixture = loadFixture('test-fixture-valid.json');
    const bitmapSeed = toHex(fixture.bitmap_seed);
    const expected = { bitmapSeed, treeSize: fixture.tree_size };
    const included = parseIncludedBitmapArtifact(
      JSON.parse(readFileSync(fixturePath('test-fixture-valid-bitmap.json'), 'utf8')),
    );
    const seen = parseSeenBitmapArtifact(
      JSON.parse(readFileSync(fixturePath('test-fixture-valid-seen-bitmap.json'), 'utf8')),
    );
    expect(included).toMatchObject(expected);
    expect(seen).toMatchObject(expected);
  });

  it('keeps test-fixture-valid.json aligned with the current commitment and CT Merkle implementations', () => {
    const fixture = loadFixture('test-fixture-valid.json');
    const electionId = toUuid(fixture.election_id);
    const tree = new RFC6962MerkleTree();

    for (const vote of fixture.votes) {
      const expectedCommitment = computeCommitment(electionId, vote.choice, toHex(vote.random));
      expect(normalizeHexString(toHex(vote.commitment))).toBe(normalizeHexString(expectedCommitment));

      tree.append(toHex(vote.commitment));
    }

    expect(normalizeHexString(toHex(fixture.bulletin_root))).toBe(normalizeHexString(tree.getRoot()));

    for (const vote of fixture.votes) {
      const proof = tree.getInclusionProof(vote.index, fixture.tree_size);
      const expectedNodes = vote.merkle_path.map((node) => normalizeHexString(toHex(node)));
      const actualNodes = proof.proofNodes.map((node) => normalizeHexString(node));
      expect(actualNodes).toEqual(expectedNodes);
    }
  });
});
