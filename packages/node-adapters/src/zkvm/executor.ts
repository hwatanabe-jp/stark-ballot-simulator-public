/**
 * zkVM executor for privacy-preserving voting system
 * This executor uses a zkVM that has no knowledge of tamper scenarios
 */

import { Buffer } from 'buffer';
import fs from 'fs/promises';
import { statSync } from 'node:fs';
import path from 'path';
import crypto from 'crypto';
import type { ZkVMInput } from '@stark-ballot/zkvm-contract/zkvm/types';
import {
  parseCurrentHostExecutionResult,
  serializeZkvmAggregatorInput,
  type ZkVMExecutionResult,
} from '@stark-ballot/zkvm-contract/zkvm/host-io';
import { validateGuestWorkBudget } from '@stark-ballot/zkvm-contract/zkvm/work-budget';
import { assertZkvmWireNumericPreflight } from '@stark-ballot/zkvm-contract/zkvm/wire-numeric-preflight';
import { getRecordProperty, isRecord } from '@stark-ballot/zkvm-contract/zkvm/guards';
import {
  parseIncludedBitmapArtifact,
  parseSeenBitmapArtifact,
} from '@stark-ballot/zkvm-contract/zkvm/bitmap-artifacts';
import { logger } from './logger';
import { omitUndefinedProperties } from '@stark-ballot/validation/definedProperties';
import type { Risc0ProofProfile } from './executor-factory';
import { HostProcessError, runHostProcess } from './host-process';

export { HOST_RESPONSE_TIMEOUT_MS, shutdownHostProcesses } from './host-process';

// Paths
const HOST_BINARY = path.resolve('zkvm', 'target', 'release', 'host');
const TEMP_DIR = path.resolve('.zkvm-temp');

/**
 * Execute the zkVM to generate proof
 */
export async function executeZkVM(input: ZkVMInput, proofProfile: Risc0ProofProfile): Promise<ZkVMExecutionResult> {
  // Ensure temp directory exists
  await fs.mkdir(TEMP_DIR, { recursive: true });

  // Generate unique ID for this execution
  const executionId = crypto.randomBytes(16).toString('hex');
  const inputFile = path.join(TEMP_DIR, `input-${executionId}.json`);

  const outputs = {
    journal: hostArtifactPath(inputFile, '-output'),
    receipt: hostArtifactPath(inputFile, '-receipt'),
    seen: hostArtifactPath(inputFile, '-seen-bitmap'),
    included: hostArtifactPath(inputFile, '-bitmap'),
  };
  try {
    assertZkvmWireNumericPreflight(input);
    validateGuestWorkBudget(input);

    // Convert input to JSON format expected by zkVM host
    const jsonInput = serializeZkvmAggregatorInput(input);
    const inputPayload = JSON.stringify(jsonInput, null, 2);
    validateGuestWorkBudget(input, { serializedInputBytes: Buffer.byteLength(inputPayload, 'utf8') });

    // Write input file
    await fs.writeFile(inputFile, inputPayload);

    await executeHost(inputFile, input, proofProfile);

    const result = await readHostResult(outputs.journal, outputs.receipt);

    await readOptionalBitmap(outputs.seen, 'seen', parseSeenBitmapArtifact, (artifact) => {
      result.seenBitmap = [...artifact.seenBitmap];
    });
    await readOptionalBitmap(outputs.included, 'included', parseIncludedBitmapArtifact, (artifact) => {
      result.bitmapSeed = artifact.bitmapSeed;
      result.includedBitmap = [...artifact.includedBitmap];
    });

    logger.info('zkvm execution finished', {
      event: 'prover_result',
      prover: {
        result: 'success',
        excluded_slots: result.excludedSlots,
        input_votes: input.votes.length,
      },
      image_id: result.imageId || 'not found',
    });

    return result;
  } finally {
    await cleanupHostArtifacts([inputFile, ...Object.values(outputs)]);
  }
}

async function executeHost(inputFile: string, input: ZkVMInput, proofProfile: Risc0ProofProfile): Promise<void> {
  // Execute zkVM host
  logger.info('[zkVM] Host execution starting');

  if (proofProfile.evidence === 'development') {
    logger.info('[zkVM] Running in DEV mode (Fake receipts, fast execution)');
  } else {
    logger.info('[zkVM] Running in PRODUCTION mode (Real STARK proofs)');
  }

  const childEnvironment = { ...process.env };
  if (proofProfile.evidence === 'development') {
    childEnvironment['RISC0_DEV_MODE'] = '1';
  } else {
    delete childEnvironment['RISC0_DEV_MODE'];
  }
  const execution = await runHostProcess(HOST_BINARY, [inputFile], {
    env: childEnvironment,
    onStage: (stage) => logger.info('zkvm execution progress', { event: 'prover_progress', prover: { stage } }),
  });
  const executionLog = {
    event: execution.outcome === 'success' ? 'prover_completed' : 'prover_failed',
    prover: {
      started_at: execution.startedAt,
      duration_ms: execution.durationMs,
      timeout_ms: execution.timeoutMs,
      result: execution.outcome === 'success' ? 'success' : 'failure',
      reason: execution.outcome,
      stage: execution.stage,
      exit_code: execution.exitCode,
      signal: execution.signal,
      error_code: execution.errorCode,
      cleanup: execution.cleanup,
      input_votes: input.votes.length,
    },
  };
  if (execution.outcome !== 'success') {
    logger.error('zkvm execution failed', executionLog);
    throw new HostProcessError(execution);
  }
  logger.info('zkvm execution completed', executionLog);

  if (execution.stderrPresent) {
    logger.warn('[zkVM] Host stderr was present', { stderr_present: true });
  }
}

const hostSuffixes = ['-output', '-receipt', '-seen-bitmap', '-bitmap'] as const;

export function hostArtifactPath(inputFile: string, suffix: (typeof hostSuffixes)[number]): string {
  const base = inputFile.endsWith('.json') ? inputFile.slice(0, -'.json'.length) : inputFile;
  const products = hostSuffixes.map((ending) => base + ending + '.json');
  const competing = new Set<string>();
  const shared = new Set<string>();
  for (const product of products) {
    for (const ending of hostSuffixes) {
      const tail = ending + '.json';
      if (!product.endsWith(tail)) continue;
      const stem = product.slice(0, -tail.length);
      competing.add(stem + '.json');
      if (stem && !stem.endsWith('.json')) competing.add(stem);
      if (stem !== base) {
        shared.add(product);
        for (const rival of hostSuffixes.map((suffix) => stem + suffix + '.json')) {
          if (!products.includes(rival)) competing.add(rival);
        }
      }
    }
  }
  competing.delete(inputFile);
  const exists = (file: string) => statSync(file, { throwIfNoEntry: false })?.isFile();
  if ([...competing].some(exists)) throw new Error('Ambiguous host input names');
  if ([...shared].some(exists) && !products.some((file) => !shared.has(file) && exists(file))) {
    throw new Error('Ambiguous host artifact ownership');
  }
  return base + suffix + '.json';
}

async function readHostResult(journalFile: string, receiptFile: string): Promise<ZkVMExecutionResult> {
  // Read output files (zkVM creates files based on input file name)
  const outputData = await fs.readFile(journalFile, 'utf8');
  const receiptData = await fs.readFile(receiptFile, 'utf8');

  // Parse output safely
  const outputRaw: unknown = JSON.parse(outputData);
  const receiptRaw: unknown = JSON.parse(receiptData);
  const output = isRecord(outputRaw) ? outputRaw : {};
  const receipt = isRecord(receiptRaw) ? receiptRaw : {};
  const result = parseCurrentHostExecutionResult(output);

  const receiptPayload = getRecordProperty(receipt, 'receipt') ?? (Object.keys(receipt).length > 0 ? receipt : null);
  if (receiptPayload) {
    result.receipt = {
      ...omitUndefinedProperties({ imageId: result.imageId }),
      payload: receiptPayload,
      raw: receipt,
    };
  }
  return result;
}

async function cleanupHostArtifacts(files: string[]): Promise<void> {
  for (const file of files) {
    try {
      await fs.unlink(file);
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
        logger.warn('[zkVM] Temporary artifact cleanup failed', { error_code: 'artifact_cleanup_failed' });
      }
    }
  }
}

async function readOptionalBitmap<T>(
  bitmapFile: string,
  label: 'seen' | 'included',
  parse: (value: unknown) => T | null,
  accept: (artifact: T) => void,
): Promise<void> {
  try {
    const data = await fs.readFile(bitmapFile, 'utf8');
    const payload: unknown = JSON.parse(data);
    const artifact = parse(payload);
    if (artifact) {
      accept(artifact);
    } else {
      logger.warn(`[zkVM] Ignoring invalid ${label} bitmap artifact`);
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException | undefined)?.code !== 'ENOENT') {
      logger.warn(`[zkVM] Failed to read ${label} bitmap artifact`, {
        error_code: 'artifact_read_failed',
      });
    }
  }
}
