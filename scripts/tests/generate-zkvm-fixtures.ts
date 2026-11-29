#!/usr/bin/env tsx

/**
 * Generate the valid and tampered host inputs, and the valid input's private bitmap artifacts.
 */

import { writeFileSync } from 'node:fs';
import { formatSource } from '../formatting/format-source';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { buildCommitmentTree } from './lib/commitment-tree';
import { computeBitmapRoot } from '@stark-ballot/zkvm-contract/zkvm/bitmap';
import {
  createIncludedBitmapArtifact,
  createSeenBitmapArtifact,
} from '@stark-ballot/zkvm-contract/zkvm/bitmap-artifacts';
import { serializeZkvmAggregatorInput } from '@stark-ballot/zkvm-contract/zkvm/host-io';
import type { ZkVMInput, VoteWithProof } from '@stark-ballot/zkvm-contract/zkvm/types';
import {
  asUnixTimestampMillis,
  computeCommitment,
  computeInputCommitment,
  computeSTHDigest,
  CURRENT_METHOD_VERSION,
} from '@stark-ballot/zkvm-contract/zkvm/types';
import { generateElectionConfigHash } from '@stark-ballot/test-support/testing/test-helpers';
import { addHexPrefix, hexToBytesStrict } from '@stark-ballot/crypto-primitives';

function strictDefined<T>(value: T, label = 'value'): NonNullable<T> {
  if (value === undefined || value === null) {
    throw new Error(`Expected ${label} to be defined`);
  }
  return value;
}

const OUTPUT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../zkvm/test-data');

type HexString = `0x${string}`;

const ELECTION_ID: string = '550e8400-e29b-41d4-a716-446655440000';
const TOTAL_VOTES = 8;

const RANDOM_VALUES: HexString[] = [];
for (let i = 0; i < TOTAL_VOTES; i += 1) {
  RANDOM_VALUES.push(`0x${(i + 1).toString(16).padStart(2, '0').repeat(32)}`);
}

const CHOICES = [0, 1, 2, 3, 4, 0, 1, 2];

function bufferToHex(buf: Buffer): HexString {
  return `0x${buf.toString('hex')}`;
}

function buildVotes(): {
  votes: VoteWithProof[];
  bulletinRoot: HexString;
} {
  const commitments: HexString[] = RANDOM_VALUES.map(
    (rand, i) => computeCommitment(ELECTION_ID, strictDefined(CHOICES[i]), rand) as HexString,
  );
  const tree = buildCommitmentTree(commitments);

  const votes: VoteWithProof[] = commitments.map((commitment, index) => ({
    commitment,
    choice: strictDefined(CHOICES[index]),
    random: strictDefined(RANDOM_VALUES[index]),
    index,
    merklePath: tree.getInclusionProof(index, commitments.length).proofNodes.map((node) => addHexPrefix(node)),
  }));

  return {
    votes,
    bulletinRoot: addHexPrefix(tree.getRoot()) as HexString,
  };
}

function buildInput(): ZkVMInput {
  const { votes, bulletinRoot } = buildVotes();
  const logId = computeLogId();
  const timestamp = 1_725_000_000;
  const totalExpected = votes.length;
  const electionConfigHash = generateElectionConfigHash({ totalExpected });

  return {
    bitmapSeed: '0x' + '42'.repeat(32),
    electionId: ELECTION_ID,
    bulletinRoot,
    treeSize: votes.length,
    logId,
    timestamp,
    totalExpected,
    electionConfigHash,
    votes,
  };
}

function computeLogId(): HexString {
  const hash = createHash('sha256');
  hash.update('stark-ballot:fixture-log');
  return bufferToHex(hash.digest());
}

// The fixture presents every slot once. Its tampered variant corrupts only the first audit path.
function expectedJournal(input: ZkVMInput, tampered: boolean, sthDigest: string) {
  const wire = serializeZkvmAggregatorInput(input);
  const included = input.votes.map((_, index) => !tampered || index !== 0);
  const seen = input.votes.map(() => true);
  const tally = Array.from(
    { length: 5 },
    (_, choice) => input.votes.filter((vote, index) => included[index] && vote.choice === choice).length,
  );
  const rejected = tampered ? 1 : 0;
  return {
    election_id: wire.election_id,
    election_config_hash: wire.election_config_hash,
    bulletin_root: wire.bulletin_root,
    tree_size: input.treeSize,
    total_expected: input.totalExpected,
    sth_digest: [...hexToBytesStrict(sthDigest)],
    verified_tally: tally,
    total_votes: input.votes.length,
    valid_votes: input.votes.length - rejected,
    invalid_votes: rejected,
    seen_indices_count: input.treeSize,
    missing_slots: 0,
    invalid_presented_slots: rejected,
    rejected_records: rejected,
    seen_bitmap_root: [...hexToBytesStrict(computeBitmapRoot(seen, { seed: input.bitmapSeed, kind: 'seen' }))],
    included_bitmap_root: [
      ...hexToBytesStrict(computeBitmapRoot(included, { seed: input.bitmapSeed, kind: 'included' })),
    ],
    excluded_slots: rejected,
    input_commitment: [...hexToBytesStrict(computeInputCommitment(input))],
    method_version: CURRENT_METHOD_VERSION,
  };
}

async function writeFixture(filePath: string, value: unknown) {
  writeFileSync(filePath, await formatSource(filePath, JSON.stringify(value)));
}

async function generateFixtures() {
  const input = buildInput();

  const sthDigest = computeSTHDigest(
    input.logId,
    input.treeSize,
    asUnixTimestampMillis(input.timestamp),
    input.bulletinRoot,
  );

  console.log('Expected STH digest:', sthDigest);

  const validJson = serializeZkvmAggregatorInput(input);

  const tamperedInput: ZkVMInput = {
    ...input,
    votes: input.votes.map((vote, index) =>
      index === 0 && vote.merklePath.length > 0
        ? {
            ...vote,
            merklePath: ['0x' + '00'.repeat(32), ...vote.merklePath.slice(1)],
          }
        : vote,
    ),
  };
  const tamperedJson = serializeZkvmAggregatorInput(tamperedInput);

  await writeFixture(path.join(OUTPUT_DIR, 'test-fixture-valid.json'), validJson);
  await writeFixture(path.join(OUTPUT_DIR, 'test-fixture-tampered.json'), tamperedJson);
  const journals = {
    valid: expectedJournal(input, false, sthDigest),
    tampered: expectedJournal(tamperedInput, true, sthDigest),
  };
  const journalPath = path.join(OUTPUT_DIR, '../methods/guest/testdata/fixture-journals.json');
  await writeFixture(journalPath, journals);
  const { bitmapSeed, treeSize } = input;
  const bitmap = Array.from({ length: treeSize }, () => true);
  const included = createIncludedBitmapArtifact({
    bitmapSeed,
    treeSize,
    includedBitmap: bitmap,
    includedBitmapRoot: computeBitmapRoot(bitmap, { seed: bitmapSeed, kind: 'included' }),
  });
  const seen = createSeenBitmapArtifact({
    bitmapSeed,
    treeSize,
    seenBitmap: bitmap,
    seenBitmapRoot: computeBitmapRoot(bitmap, { seed: bitmapSeed, kind: 'seen' }),
  });
  await writeFixture(path.join(OUTPUT_DIR, 'test-fixture-valid-bitmap.json'), included);
  await writeFixture(path.join(OUTPUT_DIR, 'test-fixture-valid-seen-bitmap.json'), seen);
}

await generateFixtures();
