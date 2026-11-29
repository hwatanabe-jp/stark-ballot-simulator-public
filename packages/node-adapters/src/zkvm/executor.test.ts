import { mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { HostProcessResult } from './host-process';
import { CURRENT_METHOD_VERSION, type ZkVMInput, type VoteWithProof } from '@stark-ballot/zkvm-contract/zkvm/types';
import {
  MAX_GUEST_MERKLE_PATH_NODES_PER_RECORD,
  MAX_GUEST_TOTAL_EXPECTED,
  MAX_GUEST_TOTAL_PATH_NODES,
  MAX_GUEST_TREE_SIZE,
  MAX_GUEST_VOTE_COUNT,
} from '@stark-ballot/zkvm-contract/zkvm/work-budget';

const BOT_COUNT = 63;
const CURRENT_VALID_BITMAP_ROOT = `0x${'40'.repeat(32)}`;

const completedHostProcess: HostProcessResult = {
  outcome: 'success',
  stage: 'output_decoded',
  startedAt: '2026-09-05T00:00:00.000Z',
  durationMs: 10,
  timeoutMs: 600_000,
  exitCode: 0,
  signal: null,
  errorCode: null,
  stderrPresent: false,
  cleanup: 'complete',
};

const { mockFs, mockHostProcess } = vi.hoisted(() => ({
  mockFs: {
    mkdir: vi.fn().mockResolvedValue(undefined),
    writeFile: vi.fn().mockResolvedValue(undefined),
    readFile: vi.fn().mockResolvedValue('{}'),
    unlink: vi.fn().mockResolvedValue(undefined),
  },
  mockHostProcess:
    vi.fn<
      (executable: string, args: readonly string[], options: { env: NodeJS.ProcessEnv }) => Promise<HostProcessResult>
    >(),
}));

vi.mock('./host-process', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./host-process')>()),
  runHostProcess: mockHostProcess,
}));

vi.mock('fs/promises', () => ({
  default: mockFs,
  ...mockFs,
}));

import { executeZkVM as executeRisc0ZkVM, hostArtifactPath } from './executor';

const PRODUCTION_PROOF_PROFILE = {
  executor: 'risc0',
  evidence: 'production',
} as const;

function executeZkVM(input: ZkVMInput) {
  return executeRisc0ZkVM(input, PRODUCTION_PROOF_PROFILE);
}

function createBaseInput(): ZkVMInput {
  return {
    bitmapSeed: '0x' + '42'.repeat(32),
    votes: [
      {
        choice: 0,
        commitment: '0x1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef',
        random: '0xabcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789',
        index: 0,
        merklePath: [],
      },
    ],
    bulletinRoot: '0x9876543210fedcba9876543210fedcba9876543210fedcba9876543210fedcba',
    treeSize: 1,
    totalExpected: 1,
    electionId: '550e8400-e29b-41d4-a716-446655440000',
    electionConfigHash: '0x' + '00'.repeat(32),
    logId: '0x' + '00'.repeat(32),
    timestamp: Date.now(),
  };
}

function createValidCurrentHostOutput(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    verifiedTally: [1, 0, 0, 0, 0],
    totalVotes: 1,
    validVotes: 1,
    invalidVotes: 0,
    seenIndicesCount: 1,
    missingSlots: 0,
    invalidPresentedSlots: 0,
    rejectedRecords: 0,
    seenBitmapRoot: CURRENT_VALID_BITMAP_ROOT,
    includedBitmapRoot: CURRENT_VALID_BITMAP_ROOT,
    excludedSlots: 0,
    inputCommitment: '0x' + '4'.repeat(64),
    methodVersion: CURRENT_METHOD_VERSION,
    electionId: '550e8400-e29b-41d4-a716-446655440000',
    electionConfigHash: '0x' + '0'.repeat(64),
    bulletinRoot: '0x' + '1'.repeat(64),
    treeSize: 1,
    totalExpected: 1,
    sthDigest: '0x' + '2'.repeat(64),
    imageId: '0x' + 'a'.repeat(64),
    ...overrides,
  };
}

function missingOptionalHostArtifact(filePath: unknown): Promise<never> {
  const pathValue = String(filePath);
  if (!pathValue.endsWith('-seen-bitmap.json') && !pathValue.endsWith('-bitmap.json')) {
    throw new Error(`Unexpected zkVM host artifact read: ${pathValue}`);
  }
  return Promise.reject(Object.assign(new Error('Optional zkVM host artifact not found'), { code: 'ENOENT' }));
}

function mockHostArtifacts(output: Record<string, unknown>, receipt: Record<string, unknown> = {}) {
  mockFs.readFile.mockImplementation((filePath: unknown) => {
    const pathValue = String(filePath);
    if (pathValue.endsWith('-output.json')) {
      return Promise.resolve(JSON.stringify(output));
    }
    if (pathValue.endsWith('-receipt.json')) {
      return Promise.resolve(
        JSON.stringify({
          receipt: { journal: { bytes: [1, 2, 3] } },
          image_id: '0x' + 'a'.repeat(64),
          ...receipt,
        }),
      );
    }
    return missingOptionalHostArtifact(filePath);
  });
}

function requireFirstVote(input: ZkVMInput): VoteWithProof {
  const vote = input.votes[0];
  if (!vote) {
    throw new Error('base input vote missing');
  }
  return vote;
}

function repeatVote(vote: VoteWithProof, count: number): VoteWithProof[] {
  return Array.from({ length: count }, () => vote);
}

function requireLastChildEnvironment(): NodeJS.ProcessEnv {
  const options = mockHostProcess.mock.calls.at(-1)?.[2];
  if (!options || typeof options === 'function') {
    throw new Error('zkVM host execution options were not captured');
  }
  return options.env;
}

describe('zkVM Executor', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockHostProcess.mockResolvedValue(completedHostProcess);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
    vi.unstubAllEnvs();
  });

  describe('executeZkVM', () => {
    it('translates development evidence to RISC0_DEV_MODE only in the child environment', async () => {
      vi.stubEnv('RISC0_DEV_MODE', 'stale-parent-value');
      mockHostArtifacts(createValidCurrentHostOutput());

      await executeRisc0ZkVM(createBaseInput(), {
        executor: 'risc0',
        evidence: 'development',
      });

      const childEnvironment = requireLastChildEnvironment();
      expect(childEnvironment['RISC0_DEV_MODE']).toBe('1');
      expect(process.env['RISC0_DEV_MODE']).toBe('stale-parent-value');
    });

    it('removes inherited RISC0_DEV_MODE from production child execution without mutating the parent', async () => {
      vi.stubEnv('RISC0_DEV_MODE', '1');
      mockHostArtifacts(createValidCurrentHostOutput());

      await executeRisc0ZkVM(createBaseInput(), {
        executor: 'risc0',
        evidence: 'production',
      });

      const childEnvironment = requireLastChildEnvironment();
      expect(childEnvironment['RISC0_DEV_MODE']).toBeUndefined();
      expect(process.env['RISC0_DEV_MODE']).toBe('1');
    });

    it('rejects over-budget aggregate Merkle paths before writing input or spawning the host', async () => {
      const input = createBaseInput();
      const voteCount = 50_000;
      const pathLength = Math.floor(MAX_GUEST_TOTAL_PATH_NODES / voteCount) + 1;
      input.votes = repeatVote(
        {
          ...requireFirstVote(input),
          merklePath: Array.from({ length: pathLength }, () => '0x' + '11'.repeat(32)),
        },
        voteCount,
      );

      await expect(executeZkVM(input)).rejects.toThrow(
        `zkVM input exceeds total Merkle path node budget: ${voteCount * pathLength} > ${MAX_GUEST_TOTAL_PATH_NODES}`,
      );
      expect(mockFs.writeFile).not.toHaveBeenCalled();
      expect(mockHostProcess).not.toHaveBeenCalled();
    });

    it.each([
      [
        'treeSize',
        (input: ZkVMInput) => (input.treeSize = MAX_GUEST_TREE_SIZE + 1),
        `zkVM input treeSize exceeds guest contract bounds: ${MAX_GUEST_TREE_SIZE + 1} not in 1..${MAX_GUEST_TREE_SIZE}`,
      ],
      [
        'totalExpected',
        (input: ZkVMInput) => (input.totalExpected = MAX_GUEST_TOTAL_EXPECTED + 1),
        `zkVM input totalExpected exceeds guest contract bound: ${MAX_GUEST_TOTAL_EXPECTED + 1} > ${MAX_GUEST_TOTAL_EXPECTED}`,
      ],
      [
        'vote count',
        (input: ZkVMInput) => {
          input.votes = repeatVote(requireFirstVote(input), MAX_GUEST_VOTE_COUNT + 1);
        },
        `zkVM input vote count exceeds guest contract bound: ${MAX_GUEST_VOTE_COUNT + 1} > ${MAX_GUEST_VOTE_COUNT}`,
      ],
      [
        'per-record Merkle path length',
        (input: ZkVMInput) => {
          requireFirstVote(input).merklePath = Array.from(
            { length: MAX_GUEST_MERKLE_PATH_NODES_PER_RECORD + 1 },
            () => '0x' + '11'.repeat(32),
          );
        },
        `zkVM input votes[0] Merkle path length exceeds per-record budget: ${MAX_GUEST_MERKLE_PATH_NODES_PER_RECORD + 1} > ${MAX_GUEST_MERKLE_PATH_NODES_PER_RECORD}`,
      ],
    ])(
      'rejects over-bound semantic guest input before writing input or spawning the host: %s',
      async (_name, mutate, message) => {
        const input = createBaseInput();
        mutate(input);

        await expect(executeZkVM(input)).rejects.toThrow(message);
        expect(mockFs.writeFile).not.toHaveBeenCalled();
        expect(mockHostProcess).not.toHaveBeenCalled();
      },
    );

    it('rejects malformed Rust wire numerics before writing input or spawning the host', async () => {
      const input = createBaseInput();
      input.timestamp = Number.MAX_SAFE_INTEGER + 1;

      await expect(executeZkVM(input)).rejects.toThrow('timestamp must be a JavaScript safe integer');
      expect(mockFs.writeFile).not.toHaveBeenCalled();
      expect(mockHostProcess).not.toHaveBeenCalled();
    });

    it('does not preflight-reject guest-accounted invalid records that fit Rust wire types', async () => {
      const input = createBaseInput();
      const vote = input.votes[0];
      if (!vote) {
        throw new Error('base input vote missing');
      }
      vote.choice = 5;
      vote.index = 2;
      mockHostArtifacts(
        createValidCurrentHostOutput({
          verifiedTally: [0, 0, 0, 0, 0],
          totalVotes: 1,
          validVotes: 0,
          invalidVotes: 1,
          seenIndicesCount: 0,
          missingSlots: 1,
          invalidPresentedSlots: 0,
          rejectedRecords: 1,
          excludedSlots: 1,
        }),
      );

      await expect(executeZkVM(input)).resolves.toMatchObject({
        invalidVotes: 1,
        rejectedRecords: 1,
      });
      expect(mockFs.writeFile).toHaveBeenCalled();
      expect(mockHostProcess).toHaveBeenCalled();
    });

    it('should execute zkVM and return proof receipt', async () => {
      const imageId = '0x' + 'a'.repeat(64);
      const mockOutput = {
        verifiedTally: [1, BOT_COUNT, 0, 0, 0],
        totalVotes: BOT_COUNT + 1,
        validVotes: BOT_COUNT + 1,
        invalidVotes: 0,
        seenIndicesCount: BOT_COUNT + 1,
        missingSlots: 0,
        invalidPresentedSlots: 0,
        rejectedRecords: 0,
        seenBitmapRoot: CURRENT_VALID_BITMAP_ROOT,
        includedBitmapRoot: CURRENT_VALID_BITMAP_ROOT,
        excludedSlots: 0,
        inputCommitment: '0x' + '4'.repeat(64),
        methodVersion: CURRENT_METHOD_VERSION,
        electionId: '550e8400-e29b-41d4-a716-446655440000',
        electionConfigHash: '0x' + '0'.repeat(64),
        bulletinRoot: '0x' + '1'.repeat(64),
        treeSize: BOT_COUNT + 1,
        totalExpected: BOT_COUNT + 1,
        sthDigest: '0x' + '2'.repeat(64),
        imageId,
      };
      const mockReceipt = {
        receipt: {
          journal: { bytes: [1, 2, 3] },
        },
        image_id: imageId,
      };

      mockFs.readFile.mockImplementation((filePath: unknown) => {
        const pathValue = String(filePath);
        if (pathValue.endsWith('-output.json')) {
          return Promise.resolve(JSON.stringify(mockOutput));
        }
        if (pathValue.endsWith('-receipt.json')) {
          return Promise.resolve(JSON.stringify(mockReceipt));
        }
        return missingOptionalHostArtifact(filePath);
      });
      const votes: VoteWithProof[] = [
        {
          choice: 0, // A
          commitment: '0x1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef',
          random: '0xabcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789',
          index: 0,
          merklePath: [],
        },
        ...Array(BOT_COUNT)
          .fill(null)
          .map((_, i) => ({
            choice: 1, // B
            commitment: '0x567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef1234',
            random: '0xef0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcd',
            index: i + 1,
            merklePath: [],
          })),
      ];

      const input: ZkVMInput = {
        bitmapSeed: '0x' + '42'.repeat(32),
        votes,
        bulletinRoot: '0x9876543210fedcba9876543210fedcba9876543210fedcba9876543210fedcba',
        treeSize: votes.length,
        totalExpected: votes.length,
        electionId: '550e8400-e29b-41d4-a716-446655440000',
        electionConfigHash: '0x' + '00'.repeat(32),
        logId: '0x' + '00'.repeat(32),
        timestamp: Date.now(),
      };

      const result = await executeZkVM(input);

      expect(result).toBeDefined();
      expect(result.verifiedTally).toBeDefined();
      expect(result.verifiedTally).toEqual([1, BOT_COUNT, 0, 0, 0]);
      expect(result.totalVotes).toBe(BOT_COUNT + 1);
      expect(result.imageId).toBe(imageId);
    });

    it('should parse host byte-array fields into canonical strings', async () => {
      const imageId = '0x' + 'b'.repeat(64);
      const electionIdBytes = [
        0x55, 0x0e, 0x84, 0x00, 0xe2, 0x9b, 0x41, 0xd4, 0xa7, 0x16, 0x44, 0x66, 0x55, 0x44, 0x00, 0x00,
      ];
      const electionConfigHashBytes = Array.from({ length: 32 }, (_, i) => i);
      const bulletinRootBytes = Array.from({ length: 32 }, (_, i) => 255 - i);
      const sthDigestBytes = Array.from({ length: 32 }, (_, i) => (i * 3) % 256);
      const bitmapRootBytes = Array.from({ length: 32 }, (_, i) => (i * 5) % 256);
      const inputCommitmentBytes = Array.from({ length: 32 }, (_, i) => (i * 7) % 256);

      const mockOutput = {
        verifiedTally: [1, 2, 3, 4, 5],
        totalVotes: 15,
        validVotes: 15,
        invalidVotes: 0,
        seenIndicesCount: 15,
        missingSlots: 0,
        invalidPresentedSlots: 0,
        rejectedRecords: 0,
        excludedSlots: 0,
        methodVersion: CURRENT_METHOD_VERSION,
        electionId: electionIdBytes,
        electionConfigHash: electionConfigHashBytes,
        bulletinRoot: bulletinRootBytes,
        treeSize: 15,
        totalExpected: 15,
        sthDigest: sthDigestBytes,
        seenBitmapRoot: bitmapRootBytes,
        includedBitmapRoot: bitmapRootBytes,
        inputCommitment: inputCommitmentBytes,
        imageId,
      };

      const mockReceipt = {
        receipt: {
          journal: { bytes: [1, 2, 3] },
        },
        image_id: imageId,
      };

      mockFs.readFile.mockImplementation((filePath: unknown) => {
        const pathValue = String(filePath);
        if (pathValue.endsWith('-output.json')) {
          return Promise.resolve(JSON.stringify(mockOutput));
        }
        if (pathValue.endsWith('-receipt.json')) {
          return Promise.resolve(JSON.stringify(mockReceipt));
        }
        return missingOptionalHostArtifact(filePath);
      });

      const input: ZkVMInput = {
        bitmapSeed: '0x' + '42'.repeat(32),
        votes: [
          {
            choice: 0,
            commitment: '0x1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef',
            random: '0xabcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789',
            index: 0,
            merklePath: [],
          },
        ],
        bulletinRoot: '0x9876543210fedcba9876543210fedcba9876543210fedcba9876543210fedcba',
        treeSize: 1,
        totalExpected: 1,
        electionId: '550e8400-e29b-41d4-a716-446655440000',
        electionConfigHash: '0x' + '00'.repeat(32),
        logId: '0x' + '00'.repeat(32),
        timestamp: Date.now(),
      };

      const result = await executeZkVM(input);

      expect(result.electionId).toBe('550e8400-e29b-41d4-a716-446655440000');
      expect(result.electionConfigHash).toBe('0x000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f');
      expect(result.bulletinRoot).toBe('0xfffefdfcfbfaf9f8f7f6f5f4f3f2f1f0efeeedecebeae9e8e7e6e5e4e3e2e1e0');
      expect(result.sthDigest).toBe('0x000306090c0f1215181b1e2124272a2d303336393c3f4245484b4e5154575a5d');
      expect(result.includedBitmapRoot).toBe('0x00050a0f14191e23282d32373c41464b50555a5f64696e73787d82878c91969b');
      expect(result.inputCommitment).toBe('0x00070e151c232a31383f464d545b626970777e858c939aa1a8afb6bdc4cbd2d9');
      expect(result.imageId).toBe(imageId);
    });

    it('should handle tamper scenarios correctly', async () => {
      const imageId = '0x' + 'c'.repeat(64);
      const mockOutput = {
        verifiedTally: [0, 0, BOT_COUNT + 1, 0, 0],
        totalVotes: BOT_COUNT + 1,
        validVotes: BOT_COUNT + 1,
        invalidVotes: 0,
        seenIndicesCount: BOT_COUNT + 1,
        missingSlots: 0,
        invalidPresentedSlots: 0,
        rejectedRecords: 0,
        seenBitmapRoot: CURRENT_VALID_BITMAP_ROOT,
        includedBitmapRoot: CURRENT_VALID_BITMAP_ROOT,
        excludedSlots: 0,
        inputCommitment: '0x' + '4'.repeat(64),
        methodVersion: CURRENT_METHOD_VERSION,
        electionId: '550e8400-e29b-41d4-a716-446655440000',
        electionConfigHash: '0x' + '0'.repeat(64),
        bulletinRoot: '0x' + '1'.repeat(64),
        treeSize: BOT_COUNT + 1,
        totalExpected: BOT_COUNT + 1,
        sthDigest: '0x' + '2'.repeat(64),
        imageId,
      };
      const mockReceipt = {
        receipt: {
          journal: { bytes: [9, 8, 7] },
        },
        image_id: imageId,
      };

      mockFs.readFile.mockImplementation((filePath: unknown) => {
        const pathValue = String(filePath);
        if (pathValue.endsWith('-output.json')) {
          return Promise.resolve(JSON.stringify(mockOutput));
        }
        if (pathValue.endsWith('-receipt.json')) {
          return Promise.resolve(JSON.stringify(mockReceipt));
        }
        return missingOptionalHostArtifact(filePath);
      });
      const votes: VoteWithProof[] = [
        {
          choice: 2, // C
          commitment: '0x1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef',
          random: '0xabcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789',
          index: 0,
          merklePath: [],
        },
        ...Array(BOT_COUNT)
          .fill(null)
          .map((_, i) => ({
            choice: 2, // C
            commitment: '0x567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef1234',
            random: '0xef0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcd',
            index: i + 1,
            merklePath: [],
          })),
      ];

      const input: ZkVMInput = {
        bitmapSeed: '0x' + '42'.repeat(32),
        votes,
        bulletinRoot: '0x9876543210fedcba9876543210fedcba9876543210fedcba9876543210fedcba',
        treeSize: votes.length,
        totalExpected: votes.length,
        electionId: '550e8400-e29b-41d4-a716-446655440000',
        electionConfigHash: '0x' + '00'.repeat(32),
        logId: '0x' + '00'.repeat(32),
        timestamp: Date.now(),
      };

      const result = await executeZkVM(input);

      expect(result.verifiedTally).toEqual([0, 0, BOT_COUNT + 1, 0, 0]); // All votes for C
    });

    it('should fail closed when host output omits methodVersion', async () => {
      const mockOutput = {
        verifiedTally: [1, 0, 0, 0, 0],
        totalVotes: 1,
        validVotes: 1,
        invalidVotes: 0,
        seenIndicesCount: 1,
        missingSlots: 0,
        invalidPresentedSlots: 0,
        rejectedRecords: 0,
        seenBitmapRoot: '0x' + '6'.repeat(64),
        includedBitmapRoot: '0x' + '3'.repeat(64),
        excludedSlots: 0,
        inputCommitment: '0x' + '4'.repeat(64),
        electionId: '550e8400-e29b-41d4-a716-446655440000',
        electionConfigHash: '0x' + '0'.repeat(64),
        bulletinRoot: '0x' + '1'.repeat(64),
        treeSize: 1,
        totalExpected: 1,
        sthDigest: '0x' + '2'.repeat(64),
        imageId: '0x' + 'a'.repeat(64),
      };

      mockFs.readFile.mockImplementation((filePath: unknown) => {
        const pathValue = String(filePath);
        if (pathValue.endsWith('-output.json')) {
          return Promise.resolve(JSON.stringify(mockOutput));
        }
        if (pathValue.endsWith('-receipt.json')) {
          return Promise.resolve(JSON.stringify({ receipt: { journal: { bytes: [1, 2, 3] } } }));
        }
        return missingOptionalHostArtifact(filePath);
      });

      const input: ZkVMInput = {
        bitmapSeed: '0x' + '42'.repeat(32),
        votes: [
          {
            choice: 0,
            commitment: '0x1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef',
            random: '0xabcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789',
            index: 0,
            merklePath: [],
          },
        ],
        bulletinRoot: '0x9876543210fedcba9876543210fedcba9876543210fedcba9876543210fedcba',
        treeSize: 1,
        totalExpected: 1,
        electionId: '550e8400-e29b-41d4-a716-446655440000',
        electionConfigHash: '0x' + '00'.repeat(32),
        logId: '0x' + '00'.repeat(32),
        timestamp: Date.now(),
      };

      await expect(executeZkVM(input)).rejects.toThrow(
        'Current zkVM host output must contain the exact current fields',
      );
    });

    it('should fail closed when host output only provides legacy count fields', async () => {
      const mockOutput = {
        verifiedTally: [1, 0, 0, 0, 0],
        totalVotes: 1,
        validVotes: 1,
        invalidVotes: 0,
        seenIndicesCount: 1,
        missingIndices: 0,
        invalidIndices: 0,
        countedIndices: 1,
        seenBitmapRoot: '0x' + '6'.repeat(64),
        includedBitmapRoot: '0x' + '3'.repeat(64),
        excludedCount: 0,
        inputCommitment: '0x' + '4'.repeat(64),
        methodVersion: CURRENT_METHOD_VERSION,
        electionId: '550e8400-e29b-41d4-a716-446655440000',
        electionConfigHash: '0x' + '0'.repeat(64),
        bulletinRoot: '0x' + '1'.repeat(64),
        treeSize: 1,
        totalExpected: 1,
        sthDigest: '0x' + '2'.repeat(64),
        imageId: '0x' + 'a'.repeat(64),
      };

      mockFs.readFile.mockImplementation((filePath: unknown) => {
        const pathValue = String(filePath);
        if (pathValue.endsWith('-output.json')) {
          return Promise.resolve(JSON.stringify(mockOutput));
        }
        if (pathValue.endsWith('-receipt.json')) {
          return Promise.resolve(JSON.stringify({ receipt: { journal: { bytes: [1, 2, 3] } } }));
        }
        return missingOptionalHostArtifact(filePath);
      });

      const input: ZkVMInput = {
        bitmapSeed: '0x' + '42'.repeat(32),
        votes: [
          {
            choice: 0,
            commitment: '0x1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef',
            random: '0xabcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789',
            index: 0,
            merklePath: [],
          },
        ],
        bulletinRoot: '0x9876543210fedcba9876543210fedcba9876543210fedcba9876543210fedcba',
        treeSize: 1,
        totalExpected: 1,
        electionId: '550e8400-e29b-41d4-a716-446655440000',
        electionConfigHash: '0x' + '00'.repeat(32),
        logId: '0x' + '00'.repeat(32),
        timestamp: Date.now(),
      };

      await expect(executeZkVM(input)).rejects.toThrow(
        'Current zkVM host output must contain the exact current fields',
      );
    });

    it('should fail closed when host output only uses legacy snake_case keys', async () => {
      const mockOutput = {
        verified_tally: [1, 0, 0, 0, 0],
        total_votes: 1,
        valid_votes: 1,
        invalid_votes: 0,
        seen_indices_count: 1,
        missing_slots: 0,
        invalid_presented_slots: 0,
        rejected_records: 0,
        seen_bitmap_root: '0x' + '6'.repeat(64),
        included_bitmap_root: '0x' + '3'.repeat(64),
        excluded_slots: 0,
        input_commitment: '0x' + '4'.repeat(64),
        method_version: CURRENT_METHOD_VERSION,
        election_id: '550e8400-e29b-41d4-a716-446655440000',
        election_config_hash: '0x' + '0'.repeat(64),
        bulletin_root: '0x' + '1'.repeat(64),
        tree_size: 1,
        total_expected: 1,
        sth_digest: '0x' + '2'.repeat(64),
        image_id: '0x' + 'a'.repeat(64),
      };

      mockFs.readFile.mockImplementation((filePath: unknown) => {
        const pathValue = String(filePath);
        if (pathValue.endsWith('-output.json')) {
          return Promise.resolve(JSON.stringify(mockOutput));
        }
        if (pathValue.endsWith('-receipt.json')) {
          return Promise.resolve(JSON.stringify({ receipt: { journal: { bytes: [1, 2, 3] } } }));
        }
        return missingOptionalHostArtifact(filePath);
      });

      const input: ZkVMInput = {
        bitmapSeed: '0x' + '42'.repeat(32),
        votes: [
          {
            choice: 0,
            commitment: '0x1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef',
            random: '0xabcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789',
            index: 0,
            merklePath: [],
          },
        ],
        bulletinRoot: '0x9876543210fedcba9876543210fedcba9876543210fedcba9876543210fedcba',
        treeSize: 1,
        totalExpected: 1,
        electionId: '550e8400-e29b-41d4-a716-446655440000',
        electionConfigHash: '0x' + '00'.repeat(32),
        logId: '0x' + '00'.repeat(32),
        timestamp: Date.now(),
      };

      await expect(executeZkVM(input)).rejects.toThrow(
        'Current zkVM host output must contain the exact current fields',
      );
    });

    it('should fail closed when output omits top-level imageId even if receipt provides image_id', async () => {
      const mockOutput = {
        verifiedTally: [1, 0, 0, 0, 0],
        totalVotes: 1,
        validVotes: 1,
        invalidVotes: 0,
        seenIndicesCount: 1,
        missingSlots: 0,
        invalidPresentedSlots: 0,
        rejectedRecords: 0,
        seenBitmapRoot: '0x' + '6'.repeat(64),
        includedBitmapRoot: '0x' + '3'.repeat(64),
        excludedSlots: 0,
        inputCommitment: '0x' + '4'.repeat(64),
        methodVersion: CURRENT_METHOD_VERSION,
        electionId: '550e8400-e29b-41d4-a716-446655440000',
        electionConfigHash: '0x' + '0'.repeat(64),
        bulletinRoot: '0x' + '1'.repeat(64),
        treeSize: 1,
        totalExpected: 1,
        sthDigest: '0x' + '2'.repeat(64),
      };

      mockFs.readFile.mockImplementation((filePath: unknown) => {
        const pathValue = String(filePath);
        if (pathValue.endsWith('-output.json')) {
          return Promise.resolve(JSON.stringify(mockOutput));
        }
        if (pathValue.endsWith('-receipt.json')) {
          return Promise.resolve(
            JSON.stringify({
              receipt: { journal: { bytes: [1, 2, 3] } },
              image_id: '0x' + 'a'.repeat(64),
            }),
          );
        }
        return missingOptionalHostArtifact(filePath);
      });

      const input: ZkVMInput = {
        bitmapSeed: '0x' + '42'.repeat(32),
        votes: [
          {
            choice: 0,
            commitment: '0x1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef',
            random: '0xabcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789',
            index: 0,
            merklePath: [],
          },
        ],
        bulletinRoot: '0x9876543210fedcba9876543210fedcba9876543210fedcba9876543210fedcba',
        treeSize: 1,
        totalExpected: 1,
        electionId: '550e8400-e29b-41d4-a716-446655440000',
        electionConfigHash: '0x' + '00'.repeat(32),
        logId: '0x' + '00'.repeat(32),
        timestamp: Date.now(),
      };

      await expect(executeZkVM(input)).rejects.toThrow(
        'Current zkVM host output must contain the exact current fields',
      );
    });

    it('should fail closed when host output uses invalid 32-byte hash lengths', async () => {
      mockHostArtifacts(
        createValidCurrentHostOutput({
          bulletinRoot: '0x1234',
        }),
      );

      await expect(executeZkVM(createBaseInput())).rejects.toThrow('Current zkVM host output invalid bulletinRoot');
    });

    it('should fail closed when verifiedTally does not match the current contract length', async () => {
      mockHostArtifacts(
        createValidCurrentHostOutput({
          verifiedTally: [1, 0, 0, 0, 0, 0],
        }),
      );

      await expect(executeZkVM(createBaseInput())).rejects.toThrow('Current zkVM host output invalid verifiedTally');
    });

    it('should fail closed when imageId is not a 32-byte hex string', async () => {
      mockHostArtifacts(
        createValidCurrentHostOutput({
          imageId: '0x1234',
        }),
      );

      await expect(executeZkVM(createBaseInput())).rejects.toThrow('Current zkVM host output invalid imageId');
    });

    it('reports a failed host exit with bounded diagnostics', async () => {
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      mockHostProcess.mockResolvedValueOnce({ ...completedHostProcess, outcome: 'nonzero_exit', exitCode: 7 });
      await expect(executeZkVM(createBaseInput())).rejects.toThrow('zkVM host nonzero_exit');
      const captured = JSON.stringify(errorSpy.mock.calls);
      expect(captured).toContain('prover_failed');
      expect(captured).toContain('nonzero_exit');
      expect(captured).toContain('exit_code');
    });

    it('reports stderr presence without carrying private output', async () => {
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      mockHostArtifacts(createValidCurrentHostOutput());
      mockHostProcess.mockResolvedValueOnce({ ...completedHostProcess, stderrPresent: true });
      await expect(executeZkVM(createBaseInput())).resolves.toBeDefined();
      expect(JSON.stringify(warnSpy.mock.calls)).toContain('stderr_present');
    });

    it('retains the host deadline as the failure reason', async () => {
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      mockHostProcess.mockResolvedValueOnce({
        ...completedHostProcess,
        outcome: 'timeout',
        stage: 'proving',
        exitCode: null,
        signal: 'SIGTERM',
      });
      await expect(executeZkVM(createBaseInput())).rejects.toThrow('zkVM execution timeout');
      const captured = JSON.stringify(errorSpy.mock.calls);
      expect(captured).toContain('prover_failed');
      expect(captured).toContain('proving');
      expect(captured).toContain('timeout');
    });

    it.each(['ENOENT', 'EACCES'])('continues cleanup after %s without replacing the primary error', async (code) => {
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      vi.spyOn(console, 'error').mockImplementation(() => {});
      mockHostProcess.mockResolvedValueOnce({ ...completedHostProcess, outcome: 'nonzero_exit', exitCode: 7 });
      mockFs.unlink.mockRejectedValueOnce(Object.assign(new Error('PRIVATE_PATH'), { code }));
      await expect(executeZkVM(createBaseInput())).rejects.toThrow('zkVM host nonzero_exit');
      expect(mockFs.unlink).toHaveBeenCalledTimes(5);
      expect(mockFs.unlink.mock.calls.at(-1)?.[0]).toMatch(/-bitmap\.json$/);
    });
  });
});

it.each([
  ['tmp.json/.json', ''],
  ['tmp.json/link/../input.json', 'link/../input'],
  ['tmp.json/input', 'input'],
  ['tmp.json/input.json', 'input'],
  ['tmp.json/input.JSON', 'input.JSON'],
  ['tmp.json/input.json.copy.json', 'input.json.copy'],
])('reads and clears siblings of %s', (input, stem) => {
  for (const suffix of ['-output', '-receipt', '-seen-bitmap', '-bitmap'] as const) {
    expect(hostArtifactPath(input, suffix)).toBe(`tmp.json/${stem}${suffix}.json`);
  }
});

it.each([
  ['ballot', 'ballot.json'],
  ['ballot.json', 'ballot-seen.json'],
  ['ballot-seen', 'ballot-seen-seen'],
])('refuses overlapping host outputs for %s and %s and admits a single-input rerun', (name, competingName) => {
  const dir = mkdtempSync(join(tmpdir(), 'ballot-host-names-'));
  try {
    const first = join(dir, name);
    const other = join(dir, competingName);
    writeFileSync(first, 'first election');
    const receipt = hostArtifactPath(first, '-receipt');
    writeFileSync(receipt, 'first evidence');
    writeFileSync(other, 'second election');
    expect(() => hostArtifactPath(other, '-receipt')).toThrow(/ambiguous/i);
    expect(() => hostArtifactPath(first, '-receipt')).toThrow(/ambiguous/i);
    if (name === 'ballot.json') {
      unlinkSync(first);
      expect(() => hostArtifactPath(other, '-bitmap')).toThrow(/ambiguous/i);
      writeFileSync(first, 'first election');
    }
    unlinkSync(other);
    expect(hostArtifactPath(first, '-receipt')).toBe(receipt);
    const seen = hostArtifactPath(first, '-seen-bitmap');
    unlinkSync(receipt);
    writeFileSync(seen, 'unattributed bitmap');
    expect(() => hostArtifactPath(first, '-seen-bitmap')).toThrow(/ambiguous/i);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
