import { isNonArrayObject as isRecord } from '@stark-ballot/validation/unknown-value-guards';
import { asFinalizationId } from '@stark-ballot/application/finalize/finalization-id';
import type {
  FinalizationId,
  FinalizationScenarioContext,
} from '@stark-ballot/application/finalize/finalization-types';
import { asSessionId, type SessionId } from '@stark-ballot/domain/types/identifiers';
import { addHexPrefix, isValidHexString, normalizeHexString } from '@stark-ballot/crypto-primitives';
import { SAFE_VERIFIER_SEGMENT_PATTERN } from '@stark-ballot/validation/safe-verifier-segment';

export const PROVER_WORK_RECORD_TYPE = 'prover-work' as const;
type ScenarioCode = `S${0 | 1 | 2 | 3 | 4 | 5}`;

type ProverWorkMessage = {
  inputSource: 's3';
  inputS3Key: string;
  outputS3Prefix: string;
  bundleS3Key: string;
  recordType: typeof PROVER_WORK_RECORD_TYPE;
  sessionId: SessionId;
  finalizationId: FinalizationId;
  queuedAtMs: number;
  expectedImageId: string;
  scenarios: ScenarioCode[];
  simulateTampering: boolean;
  scenarioContext: FinalizationScenarioContext;
};

export class InlineProverInputError extends Error {
  readonly identity: Pick<ProverWorkMessage, 'sessionId' | 'finalizationId'>;

  constructor(identity: Pick<ProverWorkMessage, 'sessionId' | 'finalizationId'>) {
    super('Target prover work message requires the s3 input source');
    this.identity = identity;
  }
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const S3_MESSAGE_KEYS = new Set([
  'recordType',
  'inputSource',
  'sessionId',
  'finalizationId',
  'queuedAtMs',
  'expectedImageId',
  'scenarios',
  'simulateTampering',
  'scenarioContext',
  'inputS3Key',
  'outputS3Prefix',
  'bundleS3Key',
]);
const SCENARIO_CONTEXT_KEYS = new Set(['scenarios', 'tamperMode', 'claimedCounts', 'claimedTotalVotes', 'summary']);
const CLAIMED_COUNTS_KEYS = new Set(['A', 'B', 'C', 'D', 'E']);
const SCENARIO_SUMMARY_KEYS = new Set(['ignoredCount', 'recountedCount', 'userRecountChoice', 'affectedBotIds']);

function assertRecord(value: unknown, label: string): Record<string, unknown> {
  if (!isRecord(value)) {
    throw new Error(`${label} must be an object`);
  }
  return value;
}

function assertOnlyKeys(value: Record<string, unknown>, allowed: ReadonlySet<string>, label: string): void {
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) {
      throw new Error(`${label} contains unsupported field ${key}`);
    }
  }
}

function parseNonEmptyString(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error(`${label} is required`);
  }
  return value;
}

function parseInteger(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    throw new Error(`${label} must be an integer`);
  }
  if (value < 0) {
    throw new Error(`${label} must be at least 0`);
  }
  return value;
}

function parseBoolean(value: unknown, label: string): boolean {
  if (typeof value !== 'boolean') {
    throw new Error(`${label} must be a boolean`);
  }
  return value;
}

function parseHexString(value: unknown, bytes: number, label: string): string {
  const raw = parseNonEmptyString(value, label);
  const normalized = addHexPrefix(normalizeHexString(raw));
  if (!isValidHexString(normalized, bytes)) {
    throw new Error(`${label} must be a ${bytes * 2}-character hex string`);
  }
  return normalized;
}

function parseSafeSegment(value: unknown, label: string, options: { uuid?: boolean; minLength?: number } = {}): string {
  const parsed = parseNonEmptyString(value, label);
  if (options.uuid && !UUID_PATTERN.test(parsed)) {
    throw new Error(`${label} must be a UUID`);
  }
  if (options.minLength !== undefined && parsed.length < options.minLength) {
    throw new Error(`${label} must be at least ${options.minLength} characters`);
  }
  if (!SAFE_VERIFIER_SEGMENT_PATTERN.test(parsed)) {
    throw new Error(`${label} must be a safe single path segment`);
  }
  return parsed;
}

function parseScenarioCode(value: unknown, label: string): ScenarioCode {
  if (value !== 'S0' && value !== 'S1' && value !== 'S2' && value !== 'S3' && value !== 'S4' && value !== 'S5') {
    throw new Error(`${label} must be S0-S5`);
  }
  return value;
}

function parseScenarioCodes(value: unknown): ScenarioCode[] {
  if (!Array.isArray(value)) {
    throw new Error('scenarios must be an array');
  }
  return value.map((entry, index) => parseScenarioCode(entry, `scenarios.${index}`));
}

function parseClaimedCounts(value: unknown): FinalizationScenarioContext['claimedCounts'] {
  const record = assertRecord(value, 'claimedCounts');
  assertOnlyKeys(record, CLAIMED_COUNTS_KEYS, 'claimedCounts');
  return {
    A: parseInteger(record['A'], 'claimedCounts.A'),
    B: parseInteger(record['B'], 'claimedCounts.B'),
    C: parseInteger(record['C'], 'claimedCounts.C'),
    D: parseInteger(record['D'], 'claimedCounts.D'),
    E: parseInteger(record['E'], 'claimedCounts.E'),
  };
}

function parseTamperMode(value: unknown): FinalizationScenarioContext['tamperMode'] {
  if (value === 'none' || value === 'input' || value === 'claim') return value;
  throw new Error('tamperMode must be none, input, or claim');
}

function parseUserRecountChoice(value: unknown): FinalizationScenarioContext['summary']['userRecountChoice'] {
  if (value === null || value === 'A' || value === 'B' || value === 'C' || value === 'D' || value === 'E') return value;
  throw new Error('userRecountChoice must be a vote choice or null');
}

function parseScenarioContext(value: unknown): FinalizationScenarioContext | undefined {
  if (value === undefined) {
    return undefined;
  }
  const record = assertRecord(value, 'scenarioContext');
  assertOnlyKeys(record, SCENARIO_CONTEXT_KEYS, 'scenarioContext');
  const summary = assertRecord(record['summary'], 'summary');
  assertOnlyKeys(summary, SCENARIO_SUMMARY_KEYS, 'summary');
  const affectedBotIds = summary['affectedBotIds'];
  if (affectedBotIds !== undefined && !Array.isArray(affectedBotIds)) {
    throw new Error('affectedBotIds must be an array');
  }
  return {
    scenarios: parseScenarioCodes(record['scenarios']),
    tamperMode: parseTamperMode(record['tamperMode']),
    claimedCounts: parseClaimedCounts(record['claimedCounts']),
    claimedTotalVotes: parseInteger(record['claimedTotalVotes'], 'claimedTotalVotes'),
    summary: {
      ignoredCount: parseInteger(summary['ignoredCount'], 'ignoredCount'),
      recountedCount: parseInteger(summary['recountedCount'], 'recountedCount'),
      userRecountChoice: parseUserRecountChoice(summary['userRecountChoice']),
      ...(affectedBotIds
        ? {
            affectedBotIds: affectedBotIds.map((entry, index) => parseInteger(entry, `affectedBotIds.${index}`)),
          }
        : {}),
    },
  };
}

export const ProverWorkMessageSchema = {
  parse: parseProverWorkMessage,
};

export function parseProverWorkMessage(input: unknown): ProverWorkMessage {
  const record = assertRecord(input, 'Prover work message');
  if (record['recordType'] !== PROVER_WORK_RECORD_TYPE) {
    throw new Error(`recordType must be ${PROVER_WORK_RECORD_TYPE}`);
  }
  const identity = {
    sessionId: asSessionId(parseSafeSegment(record['sessionId'], 'sessionId', { uuid: true })),
    finalizationId: asFinalizationId(parseSafeSegment(record['finalizationId'], 'finalizationId', { minLength: 10 })),
  };
  if (record['inputSource'] === 'inline') throw new InlineProverInputError(identity);
  if (record['inputSource'] !== 's3') throw new Error('inputSource must be s3');
  assertOnlyKeys(record, S3_MESSAGE_KEYS, 'Prover work message');

  const scenarioContext = parseScenarioContext(record['scenarioContext']);
  if (!scenarioContext) {
    throw new Error('scenarioContext is required');
  }
  return {
    ...identity,
    recordType: PROVER_WORK_RECORD_TYPE,
    inputSource: 's3',
    queuedAtMs: parseInteger(record['queuedAtMs'], 'queuedAtMs'),
    expectedImageId: parseHexString(record['expectedImageId'], 32, 'expectedImageId'),
    scenarios: parseScenarioCodes(record['scenarios']),
    simulateTampering: parseBoolean(record['simulateTampering'], 'simulateTampering'),
    scenarioContext,
    inputS3Key: parseNonEmptyString(record['inputS3Key'], 'inputS3Key'),
    outputS3Prefix: parseNonEmptyString(record['outputS3Prefix'], 'outputS3Prefix'),
    bundleS3Key: parseNonEmptyString(record['bundleS3Key'], 'bundleS3Key'),
  };
}
