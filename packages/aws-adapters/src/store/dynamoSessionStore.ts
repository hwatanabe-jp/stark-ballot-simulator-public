import { evaluateStoredVoteCommand, type PreparedVoteWrite } from './session-vote-writes';
import {
  projectSucceededRuntimeMetadata,
  attachAwsSuccessMetadata,
  type AdmittedAwsSuccessInput,
} from '../finalize/finalizationRuntimeStore';
import { SessionCommandStore, type VerificationWriteMode } from './session-command-store';
import { assertNoPrematureCommitArtifacts } from './successfulFinalizationReplay';
import { matchItemRevision } from './dynamo-write-conditions';
import {
  buildSuccessfulFinalizationTransaction,
  type SuccessfulFinalizationWrite,
} from './successful-finalization-transaction';
import {
  cloneSessionIdentity as cloneIdentity,
  cloneSessionVoting,
  createDefaultSessionRecords,
  cloneRuntimeMetadata,
} from './session-records';
import { isNonArrayObject as isRecord } from '@stark-ballot/validation/unknown-value-guards';
import { assertSuccessfulFinalizationReplay } from './successfulFinalizationReplay';
import {
  prepareAwsSuccessfulCommit,
  AWS_RUNNING_PAYLOAD_KEYS,
  AWS_FAILED_PAYLOAD_KEYS,
  AWS_TIMED_OUT_PAYLOAD_KEYS,
} from '@stark-ballot/aws-adapters/finalize/finalizationRuntimeStore';
import { assertAllowedFinalizationPayloadKeys } from '@stark-ballot/application/finalize/finalization-store';
import {
  type IdentityItem,
  type PersistedVotingRecord,
  type VotingItem,
  type VoteItem,
  type CurrentFinalizationItem,
  type PersistedFinalizationItem,
  type VerificationItem,
  type VerificationRollbackItem,
  type ObservationItem,
  type BitmapItem,
  type RuntimeMetadataItem,
  type DeliveryMetadataItem,
  type ReceiptItem,
  isExpiredItem,
  normalizeStrictHex32,
  identityKey,
  votingKey,
  currentFinalizationKey,
  finalizationKey,
  verificationKey,
  verificationRollbackKey,
  observationKey,
  bitmapKey,
  runtimeMetadataKey,
  deliveryMetadataKey,
  receiptKey,
  encodeLifecycleRevision,
  decodeLifecycleRevision,
  parseIdentityItem,
  parseVotingItem,
  parseVoteItem,
  parseCurrentFinalizationItem,
  parseFinalizationItem,
  parseVerificationItem,
  parseRollbackItem,
  parseObservationItem,
  parseBitmapItem,
  parseRuntimeMetadataItem,
  parseDeliveryMetadataItem,
  parseReceiptItem,
  parseReceiptCounterItem,
} from './dynamo-records';
/**
 * DynamoDB-backed exact-record session store.
 *
 * The sessions table has a single string partition key (`sessionId`). Record
 * families therefore use explicit key prefixes while the votes table retains
 * its `(sessionId, voteIndex)` key. No row serializes the retired aggregate
 * SessionData authority.
 */

import crypto from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import {
  GetCommand,
  PutCommand,
  QueryCommand,
  ScanCommand,
  TransactWriteCommand,
  type DynamoDBDocumentClient,
  type TransactWriteCommandInput,
} from '@aws-sdk/lib-dynamodb';
import {
  coordinateFinalizationTransition,
  type FinalizationTransitionCoordinationResult,
} from '@stark-ballot/application/finalize/finalization-transition-coordinator';
import {
  finalizationRecordCodec,
  type FinalizationRecord,
} from '@stark-ballot/application/finalize/finalization-record';
import {
  isTerminalVerificationStatus,
  createVerificationResultRecord,
  type VerificationResultRecord,
  type VerificationResultStore,
} from '@stark-ballot/application/finalize/finalization-result-store';
import {
  buildFinalizationCommand,
  requestedFinalizationStatus,
  type FinalizationBitmapRecord,
  type FinalizationQueuedPayload,
  type FinalizationStore,
  type SuccessfulFinalizationCommitInput,
  type SuccessfulFinalizationCommitResult,
} from '@stark-ballot/application/finalize/finalization-store';
import { admitPersistedFinalizationBitmapData } from '@stark-ballot/application/finalize/finalization-bitmap-admission';
import {
  isSuccessfulFinalizationRecord,
  type SuccessfulFinalizationRecord,
  admitSuccessfulFinalizationCommitRecord,
  assertSuccessfulFinalizationLifecycleAdmission,
  admitSuccessfulFinalizationEvidence,
  buildPublishedSuccessfulFinalization,
} from '@stark-ballot/application/finalize/successful-finalization-commit-admission';
import type {
  FinalizationLifecycleApplyResult,
  FinalizationLifecycleLoadResult,
  FinalizationLifecyclePersistencePort,
  FinalizationLifecycleRevision,
} from '@stark-ballot/application/finalize/finalization-transition-persistence';
import { type FinalizationTransitionCommand } from '@stark-ballot/application/finalize/finalization-transition-policy';
import type { FinalizationId, FinalizationState } from '@stark-ballot/application/finalize/finalization-types';
import {
  type SessionVoteMutation,
  type SessionVoteCommand,
} from '@stark-ballot/application/session/session-mutation-policy';
import type {
  SessionVoteMutationStore,
  SessionVoteStoreError,
} from '@stark-ballot/application/session/session-vote-store';
import { ApplicationErrorCode, type Result } from '@stark-ballot/application';
import {
  type AwsFinalizationDeliveryMetadataStore,
  type AwsVerificationDeliveryMetadataInput,
} from '@stark-ballot/aws-adapters/finalize/finalizationDeliveryMetadataStore';
import {
  parseAwsFinalizationRuntimeMetadata,
  mergeFinalizationRuntimeMetadata,
  projectRuntimeBundleDelivery,
  parseAwsVerificationDeliveryMetadata,
} from '@stark-ballot/aws-adapters/finalize/finalizationMetadataAdmission';
import {
  type AwsFinalizationFailedPayload,
  type AwsFinalizationRunningPayload,
  type AwsFinalizationRuntimeMetadata,
  type AwsFinalizationRuntimeMetadataStore,
  type AwsFinalizationRuntimeTransitionStore,
  type AwsFinalizationTimedOutPayload,
} from '@stark-ballot/aws-adapters/finalize/finalizationRuntimeStore';
import { recordFinalizationStorePersistenceOutcome } from '@stark-ballot/aws-adapters/finalize/finalizationTransitionObservability';
import { decryptVoteSecret, encryptVoteSecret } from '@stark-ballot/aws-adapters/security/voteSecretCipher';
import { deriveExactCtProof } from '@stark-ballot/aws-adapters/store/ct-proof';
import { prepareReceiptPublication } from './successfulFinalizationReceipt';

import { isFinalizationEventReason } from '@stark-ballot/diagnostics/canonicalEvents';
import { logger } from '@stark-ballot/diagnostics/logger';
import { SimpleBulletinBoard } from '@stark-ballot/domain/bulletin/simple-bulletin-board';
import { VOTE_CHOICES, type VoteChoice } from '@stark-ballot/domain/shared/constants';
import type {
  RootSnapshot,
  SessionIdentityRecord,
  SessionVotingRecord,
  StoredVoteRecord,
} from '@stark-ballot/domain/types/sessionRecords';
import { parseSessionIdentityRecord } from '@stark-ballot/domain/types/sessionRecords';
import { asSessionId, type SessionId } from '@stark-ballot/domain/types/identifiers';
import { parseFinalizationId } from '@stark-ballot/application/finalize/finalization-id';
import type { VoteStore } from '@stark-ballot/domain/types/voteStore';
import {
  parseVerificationObservation,
  parseVerificationObservationWrite,
  resolveVerificationObservationRecord,
  type RecordVerificationObservationResult,
  type VerificationObservation,
  type VerificationObservationWrite,
} from '@stark-ballot/domain/types/verificationObservation';
import { normalizeHex } from '@stark-ballot/domain/utils/hex';
import type { VerificationResult } from '@stark-ballot/verification/shared/types';
import { computeCommitment } from '@stark-ballot/zkvm-contract/zkvm/types';

interface DynamoSessionStoreConfig {
  sessionsTableName: string;
  votesTableName: string;
  documentClient: DynamoDBDocumentClient;
}

type TransactionItems = NonNullable<TransactWriteCommandInput['TransactItems']>;

class SessionNotFoundError extends Error {
  constructor() {
    super('Session not found');
    this.name = 'SessionNotFoundError';
  }
}

const FIVE_MINUTES_MS = 5 * 60 * 1000;
const MAX_DYNAMODB_TRANSACTION_ITEMS = 100;
const MAX_CONDITIONAL_RETRIES = 3;
// An unmatched record and pointer consume at least two advances. One reread covers
// both remaining writes in the ordinary pending → running → terminal lifecycle.
const MAX_FINALIZATION_RECORD_READS = 2;
const FIRST_RECEIPT_BOARD_INDEX = 100;

function requireTableName(value: string | undefined, name: string): string {
  const trimmed = value?.trim();
  if (!trimmed) {
    throw new Error(`${name} must be set for DynamoDB session storage.`);
  }
  return trimmed;
}

function readPositiveIntegerEnv(name: string, fallback: number): number {
  const raw = process.env[name]?.trim();
  if (!raw) {
    return fallback;
  }
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new Error(`Invalid ${name} value: ${raw}. Expected a positive integer.`);
  }
  return parsed;
}

function toPersistedVotingRecord(record: SessionVotingRecord): PersistedVotingRecord {
  return {
    sessionId: record.sessionId,
    bulletinRootHistory: record.bulletinRootHistory.map((snapshot) => ({ ...snapshot })),
    botCount: record.botCount,
    userParticipation: { ...record.userParticipation },
    lastActivityMs: record.lastActivityMs,
  };
}

function toVoteItem(
  sessionId: SessionId,
  voteIndex: number,
  record: StoredVoteRecord,
  isUserVote: boolean,
  expiresAt: number,
): VoteItem {
  return {
    sessionId,
    voteIndex,
    itemType: 'VOTE',
    voteId: record.voteId,
    vote: encryptVoteSecret(record.vote),
    rand: encryptVoteSecret(record.rand),
    commit: record.commit,
    timestamp: record.timestamp,
    rootAtCast: record.rootAtCast,
    isUserVote,
    expiresAt,
  };
}

function toStoredVoteRecord(item: VoteItem): StoredVoteRecord {
  try {
    const vote = decryptVoteSecret(item.vote);
    const rand = normalizeHex(decryptVoteSecret(item.rand), { allowEmpty: true });
    if (!VOTE_CHOICES.includes(vote as VoteChoice)) {
      throw new Error('Invalid vote choice');
    }
    return {
      voteId: item.voteId,
      vote: vote as VoteChoice,
      rand,
      commit: normalizeStrictHex32(item.commit),
      timestamp: item.timestamp,
      rootAtCast: normalizeStrictHex32(item.rootAtCast),
    };
  } catch {
    throw new Error('CT_PROOF_UNAVAILABLE');
  }
}

function restoreVoteItems(identity: SessionIdentityRecord, sorted: readonly VoteItem[]) {
  const votes = new Map<number, StoredVoteRecord>();
  const bulletin = new SimpleBulletinBoard(identity.logId);
  const reconstructedHistory: RootSnapshot[] = [];
  const seenVoteIds = new Set<string>();

  for (const [expectedIndex, item] of sorted.entries()) {
    if (item.voteIndex !== expectedIndex || seenVoteIds.has(item.voteId)) {
      throw new Error('CT_PROOF_UNAVAILABLE');
    }
    seenVoteIds.add(item.voteId);
    const vote = toStoredVoteRecord(item);
    const choiceIndex = VOTE_CHOICES.indexOf(vote.vote);
    if (
      choiceIndex < 0 ||
      normalizeStrictHex32(computeCommitment(identity.electionId, choiceIndex, vote.rand)) !== vote.commit
    ) {
      throw new Error('CT_PROOF_UNAVAILABLE');
    }
    let append;
    try {
      append = bulletin.appendVote(vote.voteId, vote.commit.slice(2));
    } catch {
      throw new Error('CT_PROOF_UNAVAILABLE');
    }
    const root = normalizeStrictHex32(append.rootAtAppend);
    if (append.index !== expectedIndex || root !== vote.rootAtCast) {
      throw new Error('CT_PROOF_UNAVAILABLE');
    }
    votes.set(expectedIndex, vote);
    reconstructedHistory.push({
      timestamp: vote.timestamp,
      root,
      treeSize: expectedIndex + 1,
    });
  }

  return { votes, bulletin, reconstructedHistory };
}

function restorePersistedRootHistory(
  persisted: readonly RootSnapshot[],
  reconstructed: readonly RootSnapshot[],
  votes: ReadonlyMap<number, StoredVoteRecord>,
): RootSnapshot[] {
  if (persisted.length !== reconstructed.length) {
    throw new Error('CT_PROOF_UNAVAILABLE');
  }
  return reconstructed.map((snapshot, index) => {
    const persistedSnapshot = persisted[index];
    if (
      !persistedSnapshot ||
      persistedSnapshot.treeSize !== snapshot.treeSize ||
      normalizeStrictHex32(persistedSnapshot.root) !== snapshot.root ||
      persistedSnapshot.timestamp !== votes.get(index)?.timestamp
    ) {
      throw new Error('CT_PROOF_UNAVAILABLE');
    }
    return { ...persistedSnapshot, root: snapshot.root };
  });
}

function hasFirstUserVote(
  userVoteIndex: number | undefined,
  sorted: readonly VoteItem[],
  votes: ReadonlyMap<number, StoredVoteRecord>,
): boolean {
  if (userVoteIndex === undefined) {
    return sorted.length === 0;
  }
  return userVoteIndex === 0 && votes.has(userVoteIndex) && sorted[userVoteIndex]?.isUserVote === true;
}

function assertPersistedParticipation(
  persisted: PersistedVotingRecord,
  sorted: readonly VoteItem[],
  votes: ReadonlyMap<number, StoredVoteRecord>,
): void {
  const participation = persisted.userParticipation;
  const userVoteIndex = participation.status === 'cast' ? participation.voteIndex : undefined;
  if (
    !hasFirstUserVote(userVoteIndex, sorted, votes) ||
    sorted.some((item, index) => item.isUserVote !== (index === userVoteIndex)) ||
    persisted.botCount !== sorted.length - (userVoteIndex === undefined ? 0 : 1)
  ) {
    throw new Error('CT_PROOF_UNAVAILABLE');
  }
}

function restoreVotingRecord(
  identity: SessionIdentityRecord,
  persisted: PersistedVotingRecord,
  voteItems: readonly VoteItem[],
): SessionVotingRecord {
  const sorted = [...voteItems].sort((left, right) => left.voteIndex - right.voteIndex);
  const { votes, bulletin, reconstructedHistory } = restoreVoteItems(identity, sorted);
  const bulletinRootHistory = restorePersistedRootHistory(persisted.bulletinRootHistory, reconstructedHistory, votes);
  assertPersistedParticipation(persisted, sorted, votes);

  return {
    sessionId: identity.sessionId,
    votes,
    bulletin,
    bulletinRootHistory,
    botCount: persisted.botCount,
    userParticipation: { ...persisted.userParticipation },
    lastActivityMs: persisted.lastActivityMs,
  };
}

class ConditionalTransactionConflict extends Error {
  constructor(cause: unknown) {
    super('Conditional transaction write conflict', { cause });
    this.name = 'ConditionalTransactionConflict';
  }
}

function isConditionalFailure(error: unknown): boolean {
  return error instanceof ConditionalTransactionConflict;
}

function isConditionalPutFailure(error: unknown): boolean {
  return error instanceof Error && error.name === 'ConditionalCheckFailedException';
}

function transactionCancellationReasons(error: unknown, itemCount: number): readonly unknown[] | undefined {
  if (
    !(error instanceof Error) ||
    error.name !== 'TransactionCanceledException' ||
    !('CancellationReasons' in error) ||
    !Array.isArray(error.CancellationReasons) ||
    error.CancellationReasons.length !== itemCount
  ) {
    return undefined;
  }
  return error.CancellationReasons;
}

function isCancellationReason(value: unknown): value is Record<string, unknown> {
  return (
    isRecord(value) &&
    'Code' in value &&
    (!('Message' in value) || value['Message'] === undefined || typeof value['Message'] === 'string')
  );
}

function hasTransactionCondition(item: TransactionItems[number]): boolean {
  const operation = item.Put ?? item.Update ?? item.Delete ?? item.ConditionCheck;
  return Boolean(operation?.ConditionExpression);
}

function isConditionalTransactionFailure(error: unknown, items: TransactionItems): boolean {
  const reasons = transactionCancellationReasons(error, items.length);
  if (!reasons) {
    return false;
  }

  let conditionalFailure = false;
  // The SDK orders reasons exactly like TransactItems and uses the literal
  // code "None" for an unaffected item. Missing/unknown reasons cannot prove CAS contention.
  for (const [index, item] of items.entries()) {
    const reason = reasons[index];
    if (!isCancellationReason(reason)) {
      return false;
    }
    if (reason['Code'] === 'None') {
      continue;
    }
    const conditional = hasTransactionCondition(item);
    if (reason['Code'] !== 'ConditionalCheckFailed' || !conditional) {
      return false;
    }
    conditionalFailure = true;
  }
  return conditionalFailure;
}

/** Expired artifacts are unavailable; malformed active records fail closed. */
function admitActiveItem<T>(raw: unknown, parse: (value: unknown) => T | undefined, message: string): T | undefined {
  const item = raw === undefined || isExpiredItem(raw) ? undefined : parse(raw);
  if (raw !== undefined && !isExpiredItem(raw) && !item) {
    throw new Error(message);
  }
  return item;
}

/** Metadata updates cannot replace an existing expired or malformed record. */
function admitMetadataForMerge<T>(
  raw: unknown,
  parse: (value: unknown) => T | undefined,
  message: string,
): T | undefined {
  const item = raw === undefined || isExpiredItem(raw) ? undefined : parse(raw);
  if (raw !== undefined && !item) throw new Error(message);
  return item;
}

function projectLifecycleReloadFailure(
  reloaded: Exclude<FinalizationLifecycleLoadResult, { status: 'loaded' }>,
): FinalizationLifecycleApplyResult {
  return reloaded.status === 'missing'
    ? { status: 'missing' }
    : reloaded.status === 'invalid_record'
      ? reloaded
      : { status: 'persistence_failure', error: reloaded.error };
}

function requireCoordinatedRecord(record: FinalizationRecord | null, message: string): FinalizationRecord {
  if (!record) throw new Error(message);
  return record;
}

function admitObservationWrite(finalizationId: string, input: VerificationObservationWrite) {
  const admittedFinalizationId = parseFinalizationId(finalizationId);
  if (!admittedFinalizationId) {
    throw new Error('Invalid verification observation finalization identifier');
  }
  const write = parseVerificationObservationWrite(input);
  const requested = write ? parseVerificationObservation({ finalizationId, ...write }) : undefined;
  if (!requested) {
    throw new Error('Invalid verification observation');
  }
  return { admittedFinalizationId, requested };
}

function admitLifecycleMutation(
  input: Parameters<FinalizationLifecyclePersistencePort['applyFinalizationLifecycleMutation']>[0],
) {
  const expected = decodeLifecycleRevision(input.expectedRevision);
  const nextRecord = finalizationRecordCodec.admit(input.mutations.nextRecord);
  if (
    !expected ||
    !nextRecord ||
    nextRecord.sessionId !== input.sessionId ||
    nextRecord.finalizationId !== input.finalizationId
  ) {
    return undefined;
  }
  return { expected, nextRecord };
}

type PostCommitActivityOperation =
  | 'verification_running'
  | 'verification_rollback'
  | 'verification_completion'
  | 'verification_observation'
  | 'bitmap_write';

export class DynamoSessionStore
  extends SessionCommandStore
  implements
    VoteStore,
    SessionVoteMutationStore,
    FinalizationStore,
    VerificationResultStore,
    AwsFinalizationRuntimeTransitionStore,
    AwsFinalizationRuntimeMetadataStore,
    AwsFinalizationDeliveryMetadataStore
{
  private readonly sessionsTableName: string;
  private readonly votesTableName: string;
  private readonly client: DynamoDBDocumentClient;

  constructor(config: DynamoSessionStoreConfig) {
    super();
    this.sessionsTableName = requireTableName(config.sessionsTableName, 'DYNAMODB_SESSIONS_TABLE');
    this.votesTableName = requireTableName(config.votesTableName, 'DYNAMODB_VOTES_TABLE');
    this.client = config.documentClient;
  }

  private liveExpiresAt(): number {
    return Math.floor(Date.now() / 1000) + readPositiveIntegerEnv('SESSION_LIVE_TTL_SECONDS', 5 * 60);
  }

  private artifactExpiresAt(): number {
    return Math.floor(Date.now() / 1000) + readPositiveIntegerEnv('VERIFICATION_ARTIFACT_TTL_SECONDS', 2 * 60 * 60);
  }

  private async getSessionItem(key: string): Promise<unknown> {
    const result = await this.client.send(
      new GetCommand({
        TableName: this.sessionsTableName,
        Key: { sessionId: key },
        ConsistentRead: true,
      }),
    );
    return result.Item;
  }

  private async requireIdentity(sessionId: SessionId): Promise<SessionIdentityRecord> {
    const identity = await this.getSessionIdentity(sessionId);
    if (!identity) {
      throw new SessionNotFoundError();
    }
    return identity;
  }

  private async loadVotingItem(sessionId: SessionId): Promise<VotingItem | null> {
    const raw = await this.getSessionItem(votingKey(sessionId));
    if (raw === undefined || isExpiredItem(raw)) {
      return null;
    }
    const item = parseVotingItem(raw, sessionId);
    if (!item) {
      throw new Error('Session voting record is missing or invalid');
    }
    return item;
  }

  private async loadVoteItems(sessionId: SessionId): Promise<VoteItem[]> {
    const items: VoteItem[] = [];
    let exclusiveStartKey: Record<string, unknown> | undefined;
    do {
      const result = await this.client.send(
        new QueryCommand({
          TableName: this.votesTableName,
          KeyConditionExpression: '#sessionId = :sessionId',
          ExpressionAttributeNames: { '#sessionId': 'sessionId' },
          ExpressionAttributeValues: { ':sessionId': sessionId },
          ConsistentRead: true,
          ...(exclusiveStartKey ? { ExclusiveStartKey: exclusiveStartKey } : {}),
        }),
      );
      for (const raw of result.Items ?? []) {
        const item = parseVoteItem(raw, sessionId);
        if (!item) {
          throw new Error('CT_PROOF_UNAVAILABLE');
        }
        items.push(item);
      }
      exclusiveStartKey = result.LastEvaluatedKey;
    } while (exclusiveStartKey);

    const seen = new Set<number>();
    for (const item of items) {
      if (seen.has(item.voteIndex)) {
        throw new Error('CT_PROOF_UNAVAILABLE');
      }
      seen.add(item.voteIndex);
    }
    return items;
  }

  private async loadVotingRows(sessionId: SessionId): Promise<{ voting: VotingItem; votes: VoteItem[] }> {
    let voting = await this.loadVotingItem(sessionId);
    if (!voting) throw new Error('Session voting record is missing or invalid');
    for (;;) {
      const votes = await this.loadVoteItems(sessionId);
      const count = voting.record.bulletinRootHistory.length;
      if (votes.length === count && votes.every((vote) => vote.voteIndex >= 0 && vote.voteIndex < count)) {
        return { voting, votes };
      }
      // Votes only append. Extra rows can come from a batch committed during the query.
      if (votes.length > count) {
        const latest = await this.loadVotingItem(sessionId);
        if (latest && latest.revision > voting.revision && latest.record.bulletinRootHistory.length > count) {
          voting = latest;
          continue;
        }
      }
      throw new Error('CT_PROOF_UNAVAILABLE');
    }
  }

  private async loadSessionTtlAuthority(sessionId: SessionId): Promise<{
    identity: IdentityItem;
    voting: VotingItem;
    votes: VoteItem[];
    expiresAt: number;
  }> {
    const identityRaw = await this.getSessionItem(identityKey(sessionId));
    const identity = parseIdentityItem(identityRaw, sessionId);
    if (!identity) {
      throw new SessionNotFoundError();
    }
    const { voting, votes } = await this.loadVotingRows(sessionId);
    const expiresAt = Math.max(
      this.liveExpiresAt(),
      identity.expiresAt,
      voting.expiresAt,
      ...votes.map((vote) => vote.expiresAt),
    );
    return { identity, voting, votes, expiresAt };
  }

  private buildSessionTtlUpdates(
    sessionId: SessionId,
    authority: {
      identity: IdentityItem;
      votes: readonly VoteItem[];
      expiresAt: number;
    },
  ): TransactionItems {
    return [
      {
        Update: {
          TableName: this.sessionsTableName,
          Key: { sessionId: identityKey(sessionId) },
          UpdateExpression: 'SET #expiresAt = :expiresAt',
          ConditionExpression: '#itemType = :itemType AND #currentExpiresAt = :currentExpiresAt',
          ExpressionAttributeNames: {
            '#itemType': 'itemType',
            '#currentExpiresAt': 'expiresAt',
            '#expiresAt': 'expiresAt',
          },
          ExpressionAttributeValues: {
            ':itemType': 'SESSION_IDENTITY',
            ':currentExpiresAt': authority.identity.expiresAt,
            ':expiresAt': authority.expiresAt,
          },
        },
      },
      ...authority.votes.map((vote) => ({
        Update: {
          TableName: this.votesTableName,
          Key: { sessionId, voteIndex: vote.voteIndex },
          UpdateExpression: 'SET #expiresAt = :expiresAt',
          ConditionExpression: '#itemType = :itemType AND #currentExpiresAt = :currentExpiresAt',
          ExpressionAttributeNames: {
            '#itemType': 'itemType',
            '#currentExpiresAt': 'expiresAt',
            '#expiresAt': 'expiresAt',
          },
          ExpressionAttributeValues: {
            ':itemType': 'VOTE',
            ':currentExpiresAt': vote.expiresAt,
            ':expiresAt': authority.expiresAt,
          },
        },
      })),
    ];
  }

  private async buildArtifactTtlUpdatePlan(
    sessionId: SessionId,
    requestedExpiresAt: number,
  ): Promise<{ expiresAt: number; items: TransactionItems }> {
    const authority = await this.loadSessionTtlAuthority(sessionId);
    const expiresAt = Math.max(requestedExpiresAt, authority.expiresAt);
    return {
      expiresAt,
      items: [
        ...this.buildSessionTtlUpdates(sessionId, { ...authority, expiresAt }),
        {
          Update: {
            TableName: this.sessionsTableName,
            Key: { sessionId: votingKey(sessionId) },
            UpdateExpression: 'SET #expiresAt = :expiresAt',
            ConditionExpression: '#revision = :expectedRevision AND #currentExpiresAt = :currentExpiresAt',
            ExpressionAttributeNames: {
              '#revision': 'revision',
              '#currentExpiresAt': 'expiresAt',
              '#expiresAt': 'expiresAt',
            },
            ExpressionAttributeValues: {
              ':expectedRevision': authority.voting.revision,
              ':currentExpiresAt': authority.voting.expiresAt,
              ':expiresAt': expiresAt,
            },
          },
        },
      ],
    };
  }

  private async writeTransaction(items: TransactionItems): Promise<void> {
    if (items.length > MAX_DYNAMODB_TRANSACTION_ITEMS) {
      throw new Error('DynamoDB transaction item limit exceeded');
    }
    try {
      await this.client.send(new TransactWriteCommand({ TransactItems: items }));
    } catch (error) {
      if (isConditionalTransactionFailure(error, items)) {
        throw new ConditionalTransactionConflict(error);
      }
      throw error;
    }
  }

  async createSession(): Promise<SessionIdentityRecord> {
    const sessionId = asSessionId(
      typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : crypto.randomBytes(16).toString('hex'),
    );
    const nowMs = Date.now();
    const records = createDefaultSessionRecords(sessionId, `dynamo-${sessionId}`, nowMs);
    const identity = parseSessionIdentityRecord(records.identity);
    if (!identity) {
      throw new Error('Session creation produced invalid identity authority');
    }
    const expiresAt = this.liveExpiresAt();
    const items: TransactionItems = [
      {
        Put: {
          TableName: this.sessionsTableName,
          Item: {
            sessionId,
            itemType: 'SESSION_IDENTITY',
            identity,
            expiresAt,
          } satisfies IdentityItem,
          ConditionExpression: 'attribute_not_exists(#sessionId)',
          ExpressionAttributeNames: { '#sessionId': 'sessionId' },
        },
      },
      {
        Put: {
          TableName: this.sessionsTableName,
          Item: {
            sessionId: votingKey(sessionId),
            itemType: 'SESSION_VOTING',
            record: toPersistedVotingRecord(records.voting),
            revision: 0,
            expiresAt,
          } satisfies VotingItem,
          ConditionExpression: 'attribute_not_exists(#sessionId)',
          ExpressionAttributeNames: { '#sessionId': 'sessionId' },
        },
      },
    ];
    await this.writeTransaction(items);
    return cloneIdentity(identity);
  }

  async getSessionIdentity(sessionId: SessionId): Promise<SessionIdentityRecord | null> {
    const raw = await this.getSessionItem(identityKey(sessionId));
    if (raw === undefined || isExpiredItem(raw)) {
      return null;
    }
    const item = parseIdentityItem(raw, sessionId);
    if (!item) {
      throw new Error('Session identity is missing or invalid');
    }
    return cloneIdentity(item.identity);
  }

  async getVotingRecord(sessionId: SessionId): Promise<SessionVotingRecord | null> {
    const identity = await this.getSessionIdentity(sessionId);
    if (!identity) {
      return null;
    }
    // Once finalization exists the vote transaction cannot append another batch.
    const current = await this.getCurrentFinalizationRecord(sessionId);
    const { voting, votes } = await this.loadVotingRows(sessionId);
    const record = restoreVotingRecord(identity, voting.record, votes);
    if (current && isSuccessfulFinalizationRecord(current) && record.bulletinRootHistory.length > 0) {
      const finalRoot = record.bulletinRootHistory.at(-1)?.root;
      if (
        !finalRoot ||
        normalizeStrictHex32(current.finalizationResult.journal.bulletinRoot) !== normalizeStrictHex32(finalRoot)
      ) {
        throw new Error('CT_PROOF_UNAVAILABLE');
      }
    }
    return cloneSessionVoting(record);
  }

  private async persistVoteMutation(
    sessionId: SessionId,
    authority: {
      identity: IdentityItem;
      voting: VotingItem;
      votes: VoteItem[];
      expiresAt: number;
    },
    next: SessionVotingRecord,
  ): Promise<void> {
    const newVotes = Array.from(next.votes.entries()).filter(
      ([index]) => index >= authority.voting.record.bulletinRootHistory.length,
    );
    const items: TransactionItems = [
      ...this.buildSessionTtlUpdates(sessionId, authority),
      {
        Put: {
          TableName: this.sessionsTableName,
          Item: {
            sessionId: votingKey(sessionId),
            itemType: 'SESSION_VOTING',
            record: toPersistedVotingRecord(next),
            revision: authority.voting.revision + 1,
            expiresAt: authority.expiresAt,
          } satisfies VotingItem,
          ConditionExpression: '#revision = :expectedRevision AND #expiresAt = :expectedExpiresAt',
          ExpressionAttributeNames: { '#revision': 'revision', '#expiresAt': 'expiresAt' },
          ExpressionAttributeValues: {
            ':expectedRevision': authority.voting.revision,
            ':expectedExpiresAt': authority.voting.expiresAt,
          },
        },
      },
      {
        ConditionCheck: {
          TableName: this.sessionsTableName,
          Key: { sessionId: currentFinalizationKey(sessionId) },
          ConditionExpression: 'attribute_not_exists(#sessionId)',
          ExpressionAttributeNames: { '#sessionId': 'sessionId' },
        },
      },
      ...newVotes.map(([index, vote]) => ({
        Put: {
          TableName: this.votesTableName,
          Item: toVoteItem(
            sessionId,
            index,
            vote,
            next.userParticipation.status === 'cast' && next.userParticipation.voteIndex === index,
            authority.expiresAt,
          ),
          ConditionExpression: 'attribute_not_exists(#sessionId)',
          ExpressionAttributeNames: { '#sessionId': 'sessionId' },
        },
      })),
    ];
    await this.writeTransaction(items);
  }

  private async loadVoteMutationAuthority(sessionId: SessionId): Promise<{
    identity: SessionIdentityRecord;
    identityItem: IdentityItem;
    votingItem: VotingItem;
    voteItems: VoteItem[];
    expiresAt: number;
    voting: SessionVotingRecord;
    finalization: FinalizationRecord | null;
  }> {
    const ttlAuthority = await this.loadSessionTtlAuthority(sessionId);
    const identity = ttlAuthority.identity.identity;
    const voting = restoreVotingRecord(identity, ttlAuthority.voting.record, ttlAuthority.votes);
    const finalization = await this.getCurrentFinalizationRecord(sessionId);
    return {
      identity,
      identityItem: ttlAuthority.identity,
      votingItem: ttlAuthority.voting,
      voteItems: ttlAuthority.votes,
      expiresAt: ttlAuthority.expiresAt,
      voting,
      finalization,
    };
  }

  private async findVoteMutationAuthority(sessionId: SessionId) {
    try {
      return await this.loadVoteMutationAuthority(sessionId);
    } catch (error) {
      if (error instanceof SessionNotFoundError) return undefined;
      throw error;
    }
  }

  private persistAdmittedVotes(
    sessionId: SessionId,
    authority: Awaited<ReturnType<DynamoSessionStore['loadVoteMutationAuthority']>>,
    nextVoting: SessionVotingRecord,
  ): Promise<void> {
    return this.persistVoteMutation(
      sessionId,
      {
        identity: authority.identityItem,
        voting: authority.votingItem,
        votes: authority.voteItems,
        expiresAt: authority.expiresAt,
      },
      nextVoting,
    );
  }

  protected override async mutateVotes<T>(
    sessionId: SessionId,
    command: SessionVoteCommand,
    prepareWrite: (mutation: SessionVoteMutation) => PreparedVoteWrite<T>,
  ): Promise<Result<T, SessionVoteStoreError>> {
    for (let attempt = 0; attempt < MAX_CONDITIONAL_RETRIES; attempt += 1) {
      const authority = await this.findVoteMutationAuthority(sessionId);
      if (!authority) return { ok: false, error: { code: ApplicationErrorCode.SESSION_NOT_FOUND } };
      const outcome = evaluateStoredVoteCommand(authority.identity, authority.voting, authority.finalization, command);
      if (!outcome.ok) return outcome;
      const write = prepareWrite(outcome.value);
      if (!write.mutation) return { ok: true, value: write.value };
      try {
        await this.persistAdmittedVotes(sessionId, authority, write.mutation.nextVoting);
        return { ok: true, value: write.value };
      } catch (error) {
        if (!isConditionalFailure(error) || attempt + 1 === MAX_CONDITIONAL_RETRIES) throw error;
      }
    }
    throw new Error('Vote mutation contention limit exceeded');
  }

  async touchSession(sessionId: SessionId): Promise<void> {
    for (let attempt = 0; attempt < MAX_CONDITIONAL_RETRIES; attempt += 1) {
      const authority = await this.loadSessionTtlAuthority(sessionId);
      const next: VotingItem = {
        ...authority.voting,
        record: {
          ...authority.voting.record,
          lastActivityMs: Date.now(),
        },
        revision: authority.voting.revision + 1,
        expiresAt: authority.expiresAt,
      };
      const items: TransactionItems = [
        ...this.buildSessionTtlUpdates(sessionId, authority),
        {
          Put: {
            TableName: this.sessionsTableName,
            Item: next,
            ConditionExpression: '#revision = :expectedRevision AND #expiresAt = :expectedExpiresAt',
            ExpressionAttributeNames: { '#revision': 'revision', '#expiresAt': 'expiresAt' },
            ExpressionAttributeValues: {
              ':expectedRevision': authority.voting.revision,
              ':expectedExpiresAt': authority.voting.expiresAt,
            },
          },
        },
      ];
      try {
        await this.writeTransaction(items);
        return;
      } catch (error) {
        if (!isConditionalFailure(error) || attempt + 1 === MAX_CONDITIONAL_RETRIES) {
          throw error;
        }
      }
    }
    throw new Error('Session activity contention limit exceeded');
  }

  private async touchSessionAfterCommit(sessionId: SessionId, operation: PostCommitActivityOperation): Promise<void> {
    try {
      await this.touchSession(sessionId);
    } catch (error) {
      if (!isConditionalFailure(error)) {
        logger.warn('[DynamoSessionStore] Post-commit activity touch failed', {
          operation,
          errorName: error instanceof Error ? error.name : 'UnknownError',
        });
      }
    }
  }

  private async isActiveSessionCandidate(raw: unknown, now: number): Promise<boolean> {
    if (!isRecord(raw) || raw['itemType'] !== 'SESSION_IDENTITY') {
      return false;
    }
    const identity = parseIdentityItem(raw);
    if (!identity) {
      return false;
    }
    const voting = await this.loadVotingItem(identity.identity.sessionId);
    if (voting && now - voting.record.lastActivityMs <= FIVE_MINUTES_MS) {
      return true;
    }
    return false;
  }

  async getActiveSessionCount(): Promise<number> {
    const now = Date.now();
    let count = 0;
    let exclusiveStartKey: Record<string, unknown> | undefined;
    do {
      const result = await this.client.send(
        new ScanCommand({
          TableName: this.sessionsTableName,
          ConsistentRead: true,
          ...(exclusiveStartKey ? { ExclusiveStartKey: exclusiveStartKey } : {}),
        }),
      );
      for (const raw of result.Items ?? []) {
        if (await this.isActiveSessionCandidate(raw, now)) count += 1;
      }
      exclusiveStartKey = result.LastEvaluatedKey;
    } while (exclusiveStartKey);
    return count;
  }

  async getVoteById(
    sessionId: SessionId,
    voteId: string,
  ): Promise<{ voteData: StoredVoteRecord; index: number } | null> {
    if (!(await this.getSessionIdentity(sessionId))) {
      return null;
    }
    const matches = (await this.loadVoteItems(sessionId)).filter((item) => item.voteId === voteId);
    if (matches.length > 1) {
      throw new Error('CT_PROOF_UNAVAILABLE');
    }
    const item = matches[0];
    return item ? { voteData: toStoredVoteRecord(item), index: item.voteIndex } : null;
  }

  async getVoteByIdWithProof(
    sessionId: SessionId,
    voteId: string,
  ): Promise<{
    voteData: StoredVoteRecord;
    leafIndex: number;
    merklePath: string[];
    bulletinRootAtCast: string;
    treeSize: number;
  } | null> {
    const vote = await this.getVoteById(sessionId, voteId);
    const voting = await this.getVotingRecord(sessionId);
    if (!vote || !voting) {
      return null;
    }
    return {
      voteData: vote.voteData,
      ...deriveExactCtProof({
        bulletin: voting.bulletin,
        voteId,
        leafIndex: vote.index,
        rootAtCast: vote.voteData.rootAtCast,
      }),
    };
  }

  getVoteProof(voteId: string): Promise<{
    leafIndex: number;
    merklePath: string[];
    bulletinRootAtCast: string;
    treeSize: number;
  } | null> {
    void voteId;
    return Promise.resolve(null);
  }

  private readonly lifecyclePersistence: FinalizationLifecyclePersistencePort = {
    loadFinalizationLifecycle: (sessionId, finalizationId) => this.loadFinalizationLifecycle(sessionId, finalizationId),
    applyFinalizationLifecycleMutation: (input) => this.applyFinalizationLifecycleMutation(input),
  };

  private async loadMatchingFinalizationItem(sessionId: SessionId, pointer: CurrentFinalizationItem) {
    const { currentFinalizationId } = pointer;
    const recordKey = finalizationKey(sessionId, currentFinalizationId);
    let pointerRevision = pointer.revision;
    for (let attempt = 0; attempt < MAX_FINALIZATION_RECORD_READS; attempt += 1) {
      const item = parseFinalizationItem(await this.getSessionItem(recordKey), sessionId, currentFinalizationId);
      if (!item || item.revision < pointerRevision) return undefined;
      if (item.revision === pointerRevision) return item;

      // Both rows advance atomically. After reading a newer record, a strong pointer read
      // must have reached at least that revision. If it advanced again, read the record again.
      const latest = parseCurrentFinalizationItem(
        await this.getSessionItem(currentFinalizationKey(sessionId)),
        sessionId,
      );
      if (!latest || latest.currentFinalizationId !== currentFinalizationId || latest.revision < item.revision) {
        return undefined;
      }
      if (latest.revision === item.revision) return item;
      pointerRevision = latest.revision;
    }
    throw new ConditionalTransactionConflict(new Error('Finalization revisions kept advancing between reads'));
  }

  private async loadFinalizationLifecycle(
    sessionId: SessionId,
    finalizationId: FinalizationId | null,
  ): Promise<FinalizationLifecycleLoadResult> {
    try {
      if (!(await this.getSessionIdentity(sessionId))) {
        return { status: 'missing' };
      }
      const rawPointer = await this.getSessionItem(currentFinalizationKey(sessionId));
      if (rawPointer === undefined || isExpiredItem(rawPointer)) {
        return {
          status: 'loaded',
          lifecycle: {
            authority: { currentRecord: null },
            revision: encodeLifecycleRevision({ currentFinalizationId: null, revision: 0 }),
          },
        };
      }
      const pointer = parseCurrentFinalizationItem(rawPointer, sessionId);
      if (!pointer) {
        return { status: 'invalid_record', error: new Error('Invalid current finalization pointer') };
      }
      const item = await this.loadMatchingFinalizationItem(sessionId, pointer);
      if (!item) {
        return { status: 'invalid_record', error: new Error('Invalid current finalization record') };
      }
      void finalizationId;
      return {
        status: 'loaded',
        lifecycle: {
          authority: { currentRecord: item.record },
          revision: encodeLifecycleRevision({
            currentFinalizationId: item.finalizationId,
            revision: item.revision,
          }),
        },
      };
    } catch (error) {
      return { status: 'persistence_failure', error };
    }
  }

  private async applyFinalizationLifecycleMutation(input: {
    sessionId: SessionId;
    finalizationId: FinalizationId;
    expectedRevision: FinalizationLifecycleRevision;
    mutations: { nextRecord: FinalizationRecord };
  }): Promise<FinalizationLifecycleApplyResult> {
    const admitted = admitLifecycleMutation(input);
    if (!admitted) return { status: 'invalid_record', error: new Error('Invalid finalization lifecycle mutation') };
    const { expected, nextRecord } = admitted;
    const nextRevision = expected.revision + 1;
    try {
      const ttlPlan = await this.buildArtifactTtlUpdatePlan(input.sessionId, this.artifactExpiresAt());
      const { expiresAt } = ttlPlan;
      const pointerCondition =
        expected.currentFinalizationId === null
          ? {
              ConditionExpression: 'attribute_not_exists(#sessionId)',
              ExpressionAttributeNames: { '#sessionId': 'sessionId' },
            }
          : {
              ConditionExpression: '#revision = :expectedRevision AND #currentFinalizationId = :expectedFinalizationId',
              ExpressionAttributeNames: {
                '#revision': 'revision',
                '#currentFinalizationId': 'currentFinalizationId',
              },
              ExpressionAttributeValues: {
                ':expectedRevision': expected.revision,
                ':expectedFinalizationId': expected.currentFinalizationId,
              },
            };
      const recordCondition =
        expected.currentFinalizationId === null
          ? {
              ConditionExpression: 'attribute_not_exists(#sessionId)',
              ExpressionAttributeNames: { '#sessionId': 'sessionId' },
            }
          : {
              ConditionExpression: '#revision = :expectedRevision',
              ExpressionAttributeNames: { '#revision': 'revision' },
              ExpressionAttributeValues: { ':expectedRevision': expected.revision },
            };
      const items: TransactionItems = [
        {
          Put: {
            TableName: this.sessionsTableName,
            Item: {
              sessionId: currentFinalizationKey(input.sessionId),
              itemType: 'FINALIZATION_CURRENT',
              ownerSessionId: input.sessionId,
              currentFinalizationId: input.finalizationId,
              revision: nextRevision,
              expiresAt,
            } satisfies CurrentFinalizationItem,
            ...pointerCondition,
          },
        },
        {
          Put: {
            TableName: this.sessionsTableName,
            Item: {
              sessionId: finalizationKey(input.sessionId, input.finalizationId),
              itemType: 'FINALIZATION',
              ownerSessionId: input.sessionId,
              finalizationId: input.finalizationId,
              record: finalizationRecordCodec.encode(nextRecord),
              revision: nextRevision,
              expiresAt,
            } satisfies PersistedFinalizationItem,
            ...recordCondition,
          },
        },
        ...ttlPlan.items,
      ];
      await this.writeTransaction(items);
      return {
        status: 'applied',
        lifecycle: {
          authority: { currentRecord: nextRecord },
          revision: encodeLifecycleRevision({
            currentFinalizationId: input.finalizationId,
            revision: nextRevision,
          }),
        },
      };
    } catch (error) {
      if (!isConditionalFailure(error)) {
        return { status: 'persistence_failure', error };
      }
      const reloaded = await this.loadFinalizationLifecycle(input.sessionId, input.finalizationId);
      if (reloaded.status !== 'loaded') {
        return projectLifecycleReloadFailure(reloaded);
      }
      if (isDeepStrictEqual(reloaded.lifecycle.authority.currentRecord, nextRecord)) {
        return { status: 'already_applied', lifecycle: reloaded.lifecycle };
      }
      return { status: 'stale', lifecycle: reloaded.lifecycle };
    }
  }

  private resolveCoordinatedRecord(result: FinalizationTransitionCoordinationResult): FinalizationRecord {
    switch (result.status) {
      case 'applied':
      case 'already_applied':
      case 'rejected': {
        return requireCoordinatedRecord(
          result.lifecycle.authority.currentRecord,
          `Finalization transition was not applied: ${result.outcome.reason}`,
        );
      }
      case 'invalid':
        throw new Error(`Invalid finalization transition: ${result.outcome.reason}`);
      case 'missing':
        throw new Error('Session not found');
      case 'stale': {
        return requireCoordinatedRecord(
          result.lifecycle.authority.currentRecord,
          'Finalization lifecycle changed concurrently',
        );
      }
      case 'invalid_record':
        throw new Error('Invalid persisted finalization record', { cause: result.error });
      case 'persistence_failure':
        throw new Error('Failed to persist finalization transition', { cause: result.error });
    }
  }

  protected override async applyFinalizationCommand(
    command: FinalizationTransitionCommand,
    observability?: FinalizationQueuedPayload['observability'],
  ): Promise<{
    record: FinalizationRecord;
    coordination: FinalizationTransitionCoordinationResult;
    before: FinalizationRecord | null;
  }> {
    const observed = { before: null as FinalizationRecord | null };
    const observingPersistence: FinalizationLifecyclePersistencePort = {
      loadFinalizationLifecycle: async (sessionId, finalizationId) => {
        const loaded = await this.lifecyclePersistence.loadFinalizationLifecycle(sessionId, finalizationId);
        if (loaded.status === 'loaded') {
          observed.before = loaded.lifecycle.authority.currentRecord;
        }
        return loaded;
      },
      applyFinalizationLifecycleMutation: (input) =>
        this.lifecyclePersistence.applyFinalizationLifecycleMutation(input),
    };
    const coordination = await coordinateFinalizationTransition({
      command,
      evaluatedAtMs: Date.now(),
      persistence: observingPersistence,
      staleRetryLimit: 2,
    });
    const record = this.resolveCoordinatedRecord(coordination);
    const policyReason =
      coordination.status === 'missing' ||
      coordination.status === 'persistence_failure' ||
      coordination.status === 'invalid_record'
        ? undefined
        : coordination.outcome.reason;
    recordFinalizationStorePersistenceOutcome({
      sessionId: command.sessionId,
      requestedFinalizationId: command.finalizationId,
      requestedTo: requestedFinalizationStatus(command),
      ...(observed.before ? { before: observed.before.state } : {}),
      actual: record.state,
      ...(policyReason && isFinalizationEventReason(policyReason) ? { semanticReason: policyReason } : {}),
      authoritativeWrite: coordination.status === 'applied',
      ...(observability ? { metadata: observability } : {}),
    });
    return { record, coordination, before: observed.before };
  }

  override async getCurrentFinalizationRecord(sessionId: SessionId): Promise<FinalizationRecord | null> {
    const loaded = await this.loadFinalizationLifecycle(sessionId, null);
    if (loaded.status === 'missing') {
      return null;
    }
    if (loaded.status !== 'loaded') {
      throw new Error('Failed to load current finalization record', {
        cause: loaded.error,
      });
    }
    return loaded.lifecycle.authority.currentRecord;
  }

  async getFinalizationRecord(
    sessionId: SessionId,
    finalizationId: FinalizationId,
  ): Promise<FinalizationRecord | null> {
    if (!(await this.getSessionIdentity(sessionId))) {
      return null;
    }
    const raw = await this.getSessionItem(finalizationKey(sessionId, finalizationId));
    if (raw === undefined || isExpiredItem(raw)) {
      return null;
    }
    const item = parseFinalizationItem(raw, sessionId, finalizationId);
    if (!item) {
      throw new Error('Invalid persisted finalization record');
    }
    return item.record;
  }

  private async putMetadataRevision(
    buildItem: () => RuntimeMetadataItem | DeliveryMetadataItem,
    current: { revision: number } | undefined,
    attempt: number,
  ): Promise<boolean> {
    try {
      await this.client.send(
        new PutCommand({
          TableName: this.sessionsTableName,
          Item: buildItem(),
          ...matchItemRevision(current),
        }),
      );
      return true;
    } catch (error) {
      if (!isConditionalPutFailure(error) || attempt + 1 === MAX_CONDITIONAL_RETRIES) throw error;
    }
    return false;
  }

  private async mergeRuntimeMetadata(
    sessionId: SessionId,
    finalizationId: FinalizationId,
    patch: AwsFinalizationRuntimeMetadata,
  ): Promise<void> {
    const admittedPatch = this.admitRuntimeMetadata(patch);
    const key = runtimeMetadataKey(sessionId, finalizationId);
    for (let attempt = 0; attempt < MAX_CONDITIONAL_RETRIES; attempt += 1) {
      const raw = await this.getSessionItem(key);
      const current = admitMetadataForMerge(
        raw,
        (value) => parseRuntimeMetadataItem(value, sessionId, finalizationId),
        'Invalid persisted AWS finalization runtime metadata',
      );
      const metadata = mergeFinalizationRuntimeMetadata(current?.metadata, admittedPatch);
      if (
        await this.putMetadataRevision(
          () =>
            ({
              sessionId: key,
              itemType: 'FINALIZATION_RUNTIME',
              ownerSessionId: sessionId,
              finalizationId,
              metadata,
              revision: (current?.revision ?? 0) + 1,
              expiresAt: this.artifactExpiresAt(),
            }) satisfies RuntimeMetadataItem,
          current,
          attempt,
        )
      )
        return;
    }
  }

  private admitRuntimeMetadata(value: unknown): AwsFinalizationRuntimeMetadata {
    const metadata = parseAwsFinalizationRuntimeMetadata(value);
    if (!metadata) {
      throw new Error('Invalid AWS finalization runtime metadata');
    }
    return metadata;
  }

  private async mergeDeliveryMetadata(
    sessionId: SessionId,
    finalizationId: FinalizationId,
    patch: AwsVerificationDeliveryMetadataInput,
  ): Promise<void> {
    const admittedPatch = parseAwsVerificationDeliveryMetadata(patch);
    if (!admittedPatch) {
      throw new Error('Invalid AWS verification delivery metadata');
    }
    await this.requireIdentity(sessionId);
    const key = deliveryMetadataKey(sessionId, finalizationId);
    for (let attempt = 0; attempt < MAX_CONDITIONAL_RETRIES; attempt += 1) {
      const raw = await this.getSessionItem(key);
      const current = admitMetadataForMerge(
        raw,
        (value) => parseDeliveryMetadataItem(value, sessionId, finalizationId),
        'Invalid persisted AWS verification delivery metadata',
      );
      const metadata = { ...(current?.metadata ?? {}), ...admittedPatch };
      if (
        await this.putMetadataRevision(
          () =>
            ({
              sessionId: key,
              itemType: 'VERIFICATION_DELIVERY',
              ownerSessionId: sessionId,
              finalizationId,
              metadata,
              revision: (current?.revision ?? 0) + 1,
              expiresAt: this.artifactExpiresAt(),
            }) satisfies DeliveryMetadataItem,
          current,
          attempt,
        )
      )
        return;
    }
  }

  async markAwsFinalizationRunning(
    sessionId: SessionId,
    payload: AwsFinalizationRunningPayload,
  ): Promise<FinalizationState> {
    assertAllowedFinalizationPayloadKeys(payload, AWS_RUNNING_PAYLOAD_KEYS, 'AWS running finalization');
    const { stepFunctionsArn, ...semanticPayload } = payload;
    const runtimeMetadata =
      stepFunctionsArn === undefined ? undefined : this.admitRuntimeMetadata({ stepFunctionsArn });
    const applied = await this.applyFinalizationCommand(
      buildFinalizationCommand(sessionId, 'start', semanticPayload),
      semanticPayload.observability,
    );
    if (
      applied.record.finalizationId === payload.finalizationId &&
      applied.record.state.status === 'running' &&
      runtimeMetadata
    ) {
      await this.mergeRuntimeMetadata(sessionId, payload.finalizationId, runtimeMetadata);
    }
    return applied.record.state;
  }

  protected override prepareAwsSuccessCommit(
    sessionId: SessionId,
    input: AdmittedAwsSuccessInput,
    current: FinalizationRecord | null,
  ) {
    const projectedMetadata = projectSucceededRuntimeMetadata(input.stepFunctionsArn, input.bundleMetadata);
    const runtimeMetadata = projectedMetadata === undefined ? undefined : this.admitRuntimeMetadata(projectedMetadata);
    const prepared = prepareAwsSuccessfulCommit(sessionId, input.semanticPayload, current);
    return attachAwsSuccessMetadata(prepared, runtimeMetadata, input.semanticPayload.observability);
  }

  async markAwsFinalizationFailed(
    sessionId: SessionId,
    payload: AwsFinalizationFailedPayload,
  ): Promise<FinalizationState> {
    assertAllowedFinalizationPayloadKeys(payload, AWS_FAILED_PAYLOAD_KEYS, 'AWS failed finalization');
    const { stepFunctionsArn, ...semanticPayload } = payload;
    const runtimeMetadata =
      stepFunctionsArn === undefined ? undefined : this.admitRuntimeMetadata({ stepFunctionsArn });
    const applied = await this.applyFinalizationCommand(
      buildFinalizationCommand(sessionId, 'fail', semanticPayload),
      semanticPayload.observability,
    );
    if (
      applied.record.finalizationId === payload.finalizationId &&
      applied.record.state.status === 'failed' &&
      runtimeMetadata
    ) {
      await this.mergeRuntimeMetadata(sessionId, payload.finalizationId, runtimeMetadata);
    }
    return applied.record.state;
  }

  async markAwsFinalizationTimedOut(
    sessionId: SessionId,
    payload: AwsFinalizationTimedOutPayload,
  ): Promise<FinalizationState> {
    assertAllowedFinalizationPayloadKeys(payload, AWS_TIMED_OUT_PAYLOAD_KEYS, 'AWS timed-out finalization');
    const { stepFunctionsArn, ...semanticPayload } = payload;
    const runtimeMetadata =
      stepFunctionsArn === undefined ? undefined : this.admitRuntimeMetadata({ stepFunctionsArn });
    const applied = await this.applyFinalizationCommand(
      buildFinalizationCommand(sessionId, 'time_out', semanticPayload),
      semanticPayload.observability,
    );
    if (
      applied.record.finalizationId === payload.finalizationId &&
      applied.record.state.status === 'timeout' &&
      runtimeMetadata
    ) {
      await this.mergeRuntimeMetadata(sessionId, payload.finalizationId, runtimeMetadata);
    }
    return applied.record.state;
  }

  async getAwsFinalizationRuntimeMetadata(
    sessionId: SessionId,
    finalizationId: FinalizationId,
  ): Promise<AwsFinalizationRuntimeMetadata | undefined> {
    const raw = await this.getSessionItem(runtimeMetadataKey(sessionId, finalizationId));
    if (raw === undefined || isExpiredItem(raw)) {
      return undefined;
    }
    const item = parseRuntimeMetadataItem(raw, sessionId, finalizationId);
    if (!item) {
      throw new Error('Invalid persisted AWS finalization runtime metadata');
    }
    return cloneRuntimeMetadata(item.metadata);
  }

  override recordAwsProofBundlePublication(
    sessionId: SessionId,
    finalizationId: FinalizationId,
    metadata: AwsVerificationDeliveryMetadataInput,
  ): Promise<void> {
    return this.mergeDeliveryMetadata(sessionId, finalizationId, metadata);
  }

  override recordAwsVerificationDeliveryMetadata(
    sessionId: SessionId,
    finalizationId: FinalizationId,
    metadata: AwsVerificationDeliveryMetadataInput,
  ): Promise<void> {
    return this.mergeDeliveryMetadata(sessionId, finalizationId, metadata);
  }

  async getAwsVerificationDeliveryMetadata(
    sessionId: SessionId,
    finalizationId: FinalizationId,
  ): Promise<AwsVerificationDeliveryMetadataInput | undefined> {
    const raw = await this.getSessionItem(deliveryMetadataKey(sessionId, finalizationId));
    if (raw === undefined || isExpiredItem(raw)) {
      return undefined;
    }
    const item = parseDeliveryMetadataItem(raw, sessionId, finalizationId);
    if (!item) {
      throw new Error('Invalid persisted AWS verification delivery metadata');
    }
    return { ...item.metadata };
  }

  private async requireSucceededFinalization(
    sessionId: SessionId,
    finalizationId: FinalizationId,
  ): Promise<SuccessfulFinalizationRecord> {
    const record = await this.getFinalizationRecord(sessionId, finalizationId);
    if (!record || !isSuccessfulFinalizationRecord(record)) {
      throw new Error('Finalization is unavailable for verification');
    }
    return record;
  }

  async getVerificationResultRecord(
    sessionId: SessionId,
    finalizationId: FinalizationId,
  ): Promise<VerificationResultRecord | null> {
    await this.requireIdentity(sessionId);
    const raw = await this.getSessionItem(verificationKey(sessionId, finalizationId));
    if (raw === undefined || isExpiredItem(raw)) {
      return null;
    }
    const item = parseVerificationItem(raw, sessionId, finalizationId);
    if (!item) {
      throw new Error('Invalid persisted verification result record');
    }
    return item.record;
  }

  private async putVerificationRecord(
    sessionId: SessionId,
    finalizationId: FinalizationId,
    record: VerificationResultRecord,
    current: VerificationItem | undefined,
    extraItems: TransactionItems = [],
  ): Promise<void> {
    const items: TransactionItems = [
      {
        Put: {
          TableName: this.sessionsTableName,
          Item: {
            sessionId: verificationKey(sessionId, finalizationId),
            itemType: 'VERIFICATION_RESULT',
            ownerSessionId: sessionId,
            finalizationId,
            record,
            revision: (current?.revision ?? 0) + 1,
            expiresAt: this.artifactExpiresAt(),
          } satisfies VerificationItem,
          ...matchItemRevision(current),
        },
      },
      ...extraItems,
    ];
    await this.writeTransaction(items);
  }

  private async loadVerificationItem(
    sessionId: SessionId,
    finalizationId: FinalizationId,
  ): Promise<VerificationItem | undefined> {
    const raw = await this.getSessionItem(verificationKey(sessionId, finalizationId));
    if (raw === undefined || isExpiredItem(raw)) {
      return undefined;
    }
    const item = parseVerificationItem(raw, sessionId, finalizationId);
    if (!item) {
      throw new Error('Invalid persisted verification result record');
    }
    return item;
  }

  private async buildVerificationRollbackWrites(
    sessionId: SessionId,
    finalizationId: FinalizationId,
    current: VerificationItem | undefined,
  ): Promise<TransactionItems> {
    const rollbackRaw = await this.getSessionItem(verificationRollbackKey(sessionId, finalizationId));
    const rollback =
      rollbackRaw === undefined || isExpiredItem(rollbackRaw)
        ? undefined
        : parseRollbackItem(rollbackRaw, sessionId, finalizationId);
    if (rollbackRaw !== undefined && !rollback) {
      throw new Error('Invalid verification rollback record');
    }
    const extraItems: TransactionItems = rollback
      ? []
      : [
          {
            Put: {
              TableName: this.sessionsTableName,
              Item: {
                sessionId: verificationRollbackKey(sessionId, finalizationId),
                itemType: 'VERIFICATION_ROLLBACK',
                ownerSessionId: sessionId,
                finalizationId,
                record: current?.record ?? null,
                expiresAt: this.artifactExpiresAt(),
              } satisfies VerificationRollbackItem,
              ConditionExpression: 'attribute_not_exists(#sessionId)',
              ExpressionAttributeNames: { '#sessionId': 'sessionId' },
            },
          },
        ];
    return extraItems;
  }

  private async buildVerificationCompletionWrites(
    sessionId: SessionId,
    finalizationId: FinalizationId,
  ): Promise<TransactionItems> {
    const rollbackRaw = await this.getSessionItem(verificationRollbackKey(sessionId, finalizationId));
    const extraItems: TransactionItems =
      rollbackRaw === undefined
        ? []
        : [
            {
              Delete: {
                TableName: this.sessionsTableName,
                Key: { sessionId: verificationRollbackKey(sessionId, finalizationId) },
              },
            },
          ];
    return extraItems;
  }

  protected override async writeVerificationResult(
    sessionId: SessionId,
    finalizationId: FinalizationId,
    verificationResult: VerificationResult,
    mode: VerificationWriteMode,
  ): Promise<VerificationResultRecord> {
    await this.requireSucceededFinalization(sessionId, finalizationId);
    for (let attempt = 0; attempt < MAX_CONDITIONAL_RETRIES; attempt += 1) {
      const current = await this.loadVerificationItem(sessionId, finalizationId);
      if (current && isTerminalVerificationStatus(current.record.verificationResult.status)) {
        return current.record;
      }
      const record = createVerificationResultRecord(sessionId, finalizationId, verificationResult);
      const extraItems =
        mode === 'start'
          ? await this.buildVerificationRollbackWrites(sessionId, finalizationId, current)
          : await this.buildVerificationCompletionWrites(sessionId, finalizationId);
      try {
        await this.putVerificationRecord(sessionId, finalizationId, record, current, extraItems);
      } catch (error) {
        if (!isConditionalFailure(error) || attempt + 1 === MAX_CONDITIONAL_RETRIES) {
          throw error;
        }
        continue;
      }
      await this.touchSessionAfterCommit(
        sessionId,
        mode === 'start' ? 'verification_running' : 'verification_completion',
      );
      return record;
    }
    throw new Error('Verification result contention limit exceeded');
  }

  async rollbackVerificationResult(sessionId: SessionId, finalizationId: FinalizationId): Promise<void> {
    await this.requireSucceededFinalization(sessionId, finalizationId);
    const current = await this.loadVerificationItem(sessionId, finalizationId);
    const rollbackRaw = await this.getSessionItem(verificationRollbackKey(sessionId, finalizationId));
    if (rollbackRaw === undefined || isExpiredItem(rollbackRaw)) {
      return;
    }
    const rollback = parseRollbackItem(rollbackRaw, sessionId, finalizationId);
    if (!rollback) {
      throw new Error('Invalid verification rollback record');
    }
    const condition = current
      ? {
          ConditionExpression: '#revision = :expectedRevision',
          ExpressionAttributeNames: { '#revision': 'revision' },
          ExpressionAttributeValues: { ':expectedRevision': current.revision },
        }
      : {
          ConditionExpression: 'attribute_not_exists(#sessionId)',
          ExpressionAttributeNames: { '#sessionId': 'sessionId' },
        };
    const verificationMutation = rollback.record
      ? {
          Put: {
            TableName: this.sessionsTableName,
            Item: {
              sessionId: verificationKey(sessionId, finalizationId),
              itemType: 'VERIFICATION_RESULT',
              ownerSessionId: sessionId,
              finalizationId,
              record: rollback.record,
              revision: (current?.revision ?? 0) + 1,
              expiresAt: this.artifactExpiresAt(),
            } satisfies VerificationItem,
            ...condition,
          },
        }
      : {
          Delete: {
            TableName: this.sessionsTableName,
            Key: { sessionId: verificationKey(sessionId, finalizationId) },
            ...condition,
          },
        };
    const items: TransactionItems = [
      verificationMutation,
      {
        Delete: {
          TableName: this.sessionsTableName,
          Key: { sessionId: verificationRollbackKey(sessionId, finalizationId) },
          ConditionExpression: 'attribute_exists(#sessionId)',
          ExpressionAttributeNames: { '#sessionId': 'sessionId' },
        },
      },
    ];
    await this.writeTransaction(items);
    await this.touchSessionAfterCommit(sessionId, 'verification_rollback');
  }

  async recordVerificationObservation(
    sessionId: SessionId,
    finalizationId: string,
    input: VerificationObservationWrite,
  ): Promise<RecordVerificationObservationResult> {
    await this.requireIdentity(sessionId);
    const { admittedFinalizationId, requested } = admitObservationWrite(finalizationId, input);
    for (let attempt = 0; attempt < MAX_CONDITIONAL_RETRIES; attempt += 1) {
      const current = await this.getCurrentFinalizationRecord(sessionId);
      const existing = await this.getVerificationObservation(sessionId, admittedFinalizationId);
      const resolution = resolveVerificationObservationRecord(
        current?.finalizationId,
        existing ?? undefined,
        requested,
      );
      if (resolution.status !== 'recorded') {
        return resolution;
      }
      const item: ObservationItem = {
        sessionId: observationKey(sessionId, admittedFinalizationId),
        itemType: 'VERIFICATION_OBSERVATION',
        ownerSessionId: sessionId,
        finalizationId: admittedFinalizationId,
        observation: requested,
        expiresAt: this.artifactExpiresAt(),
      };
      try {
        await this.writeTransaction([
          {
            Put: {
              TableName: this.sessionsTableName,
              Item: item,
              ConditionExpression: 'attribute_not_exists(#sessionId)',
              ExpressionAttributeNames: { '#sessionId': 'sessionId' },
            },
          },
          {
            ConditionCheck: {
              TableName: this.sessionsTableName,
              Key: { sessionId: currentFinalizationKey(sessionId) },
              ConditionExpression: '#currentFinalizationId = :finalizationId',
              ExpressionAttributeNames: {
                '#currentFinalizationId': 'currentFinalizationId',
              },
              ExpressionAttributeValues: { ':finalizationId': admittedFinalizationId },
            },
          },
        ]);
      } catch (error) {
        if (!isConditionalFailure(error) || attempt + 1 === MAX_CONDITIONAL_RETRIES) {
          throw error;
        }
        continue;
      }
      await this.touchSessionAfterCommit(sessionId, 'verification_observation');
      return { status: 'recorded' };
    }
    throw new Error('Verification observation contention limit exceeded');
  }

  async getVerificationObservation(
    sessionId: SessionId,
    finalizationId: string,
  ): Promise<VerificationObservation | null> {
    const admittedFinalizationId = parseFinalizationId(finalizationId);
    if (!admittedFinalizationId) {
      return null;
    }
    const raw = await this.getSessionItem(observationKey(sessionId, admittedFinalizationId));
    if (raw === undefined || isExpiredItem(raw)) {
      return null;
    }
    const item = parseObservationItem(raw, sessionId, admittedFinalizationId);
    if (!item) {
      throw new Error('Invalid persisted verification observation');
    }
    return { ...item.observation };
  }

  async getBitmapData(sessionId: SessionId, finalizationId: FinalizationId): Promise<FinalizationBitmapRecord | null> {
    const finalization = await this.getFinalizationRecord(sessionId, finalizationId);
    if (!finalization || !isSuccessfulFinalizationRecord(finalization)) {
      return null;
    }
    const raw = await this.getSessionItem(bitmapKey(sessionId, finalizationId));
    if (raw === undefined || isExpiredItem(raw)) {
      return null;
    }
    const item = parseBitmapItem(raw, sessionId, finalizationId);
    if (!item) {
      return null;
    }
    return admitPersistedFinalizationBitmapData(finalization, item.bitmap) ?? null;
  }

  private async loadSuccessfulCommitReceipt(
    requested: SuccessfulFinalizationRecord,
    receipt: SuccessfulFinalizationCommitInput['receipt'],
  ) {
    const key = receiptKey(requested.sessionId, requested.finalizationId);
    const existingReceiptRaw = await this.getSessionItem(key);
    const existingReceipt = admitActiveItem(
      existingReceiptRaw,
      (value) => parseReceiptItem(value, requested.sessionId, requested.finalizationId),
      'Invalid persisted finalization receipt',
    );
    const counterRaw = receipt ? await this.getSessionItem('RECEIPT_BOARD_COUNTER') : undefined;
    const counter = counterRaw === undefined ? undefined : parseReceiptCounterItem(counterRaw);
    if (counterRaw !== undefined && !counter) {
      throw new Error('Receipt board counter is corrupt');
    }
    if (existingReceipt && receipt && (!counter || counter.nextBoardIndex <= existingReceipt.boardIndex)) {
      throw new Error('Receipt board counter does not cover the persisted publication');
    }
    return { existingReceiptRaw, existingReceipt, counter };
  }

  private async loadSuccessfulCommitMetadata(
    requested: SuccessfulFinalizationRecord,
    runtimePatch: AwsFinalizationRuntimeMetadata | undefined,
  ) {
    const runtimeRaw = runtimePatch
      ? await this.getSessionItem(runtimeMetadataKey(requested.sessionId, requested.finalizationId))
      : undefined;
    const existingRuntime = admitActiveItem(
      runtimeRaw,
      (value) => parseRuntimeMetadataItem(value, requested.sessionId, requested.finalizationId),
      'Invalid persisted AWS finalization runtime metadata',
    );
    const runtimeMetadata = runtimePatch
      ? mergeFinalizationRuntimeMetadata(existingRuntime?.metadata, runtimePatch)
      : undefined;
    const delivery = await this.loadSuccessfulCommitDelivery(requested, runtimeMetadata);
    return { existingRuntime, runtimeMetadata, ...delivery };
  }

  private async loadSuccessfulCommitDelivery(
    requested: SuccessfulFinalizationRecord,
    runtimeMetadata: AwsFinalizationRuntimeMetadata | undefined,
  ) {
    const deliveryPatch = projectRuntimeBundleDelivery(runtimeMetadata);
    const deliveryRaw = deliveryPatch
      ? await this.getSessionItem(deliveryMetadataKey(requested.sessionId, requested.finalizationId))
      : undefined;
    const existingDelivery = admitActiveItem(
      deliveryRaw,
      (value) => parseDeliveryMetadataItem(value, requested.sessionId, requested.finalizationId),
      'Invalid persisted AWS verification delivery metadata',
    );
    const deliveryMetadata = deliveryPatch ? { ...(existingDelivery?.metadata ?? {}), ...deliveryPatch } : undefined;
    return { existingDelivery, deliveryMetadata };
  }

  private async loadSuccessfulCommitArtifacts(requested: SuccessfulFinalizationRecord) {
    const [bitmapRaw, verificationRaw] = await Promise.all([
      this.getSessionItem(bitmapKey(requested.sessionId, requested.finalizationId)),
      this.getSessionItem(verificationKey(requested.sessionId, requested.finalizationId)),
    ]);
    const bitmapActive = bitmapRaw !== undefined && !isExpiredItem(bitmapRaw);
    const verificationActive = verificationRaw !== undefined && !isExpiredItem(verificationRaw);
    const existingBitmapItem = bitmapActive
      ? parseBitmapItem(bitmapRaw, requested.sessionId, requested.finalizationId)
      : undefined;
    const existingVerificationItem = verificationActive
      ? parseVerificationItem(verificationRaw, requested.sessionId, requested.finalizationId)
      : undefined;
    if (bitmapActive && !existingBitmapItem) {
      throw new Error('Invalid persisted finalization bitmap');
    }
    if (verificationActive && !existingVerificationItem) {
      throw new Error('Invalid persisted verification result record');
    }
    return { bitmapActive, verificationActive, existingBitmapItem, existingVerificationItem };
  }

  /** Acquire TTL authority before assembling one atomic successful-finalization write. */
  private async buildSuccessfulCommitTransaction(input: SuccessfulFinalizationWrite): Promise<TransactionItems> {
    const ttlPlan = await this.buildArtifactTtlUpdatePlan(input.requested.sessionId, this.artifactExpiresAt());
    return buildSuccessfulFinalizationTransaction(input, {
      tableName: this.sessionsTableName,
      expiresAt: ttlPlan.expiresAt,
      ttlItems: ttlPlan.items,
    });
  }

  private assertSuccessfulCommitReplay(
    current: FinalizationRecord,
    stored: {
      receipt: ReceiptItem | undefined;
      bitmap: BitmapItem | undefined;
      verification: VerificationItem | undefined;
      metadata: Awaited<ReturnType<DynamoSessionStore['loadSuccessfulCommitMetadata']>>;
    },
    requested: Parameters<typeof assertSuccessfulFinalizationReplay>[1],
  ): void {
    assertSuccessfulFinalizationReplay(
      {
        record: current,
        receipt: stored.receipt?.receipt,
        bitmap: stored.bitmap?.bitmap,
        verification: stored.verification?.record,
        runtimeMetadata: stored.metadata.existingRuntime?.metadata,
        deliveryMetadata: stored.metadata.existingDelivery?.metadata,
      },
      requested,
    );
  }

  private async loadSuccessfulCommitAuthority(requested: SuccessfulFinalizationRecord) {
    const loaded = await this.loadFinalizationLifecycle(requested.sessionId, requested.finalizationId);
    if (loaded.status !== 'loaded') {
      throw new Error('Finalization lifecycle unavailable for successful commit');
    }
    const revision = decodeLifecycleRevision(loaded.lifecycle.revision);
    const current = loaded.lifecycle.authority.currentRecord;
    if (!revision) {
      throw new Error('Stale successful finalization commit');
    }
    assertSuccessfulFinalizationLifecycleAdmission(requested, current);

    return { current, revision };
  }

  private async writeSuccessfulCommit(
    items: TransactionItems,
    context: {
      requested: SuccessfulFinalizationRecord;
      committed: SuccessfulFinalizationRecord;
      current: FinalizationRecord | null;
      observability: SuccessfulFinalizationCommitInput['observability'];
    },
    attempt: number,
  ): Promise<boolean> {
    const { requested, committed, current, observability } = context;
    try {
      await this.writeTransaction(items);
      recordFinalizationStorePersistenceOutcome({
        sessionId: requested.sessionId,
        requestedFinalizationId: requested.finalizationId,
        requestedTo: 'succeeded',
        ...(current ? { before: current.state } : {}),
        actual: committed.state,
        authoritativeWrite: true,
        metadata: observability ?? { source: 'finalize', reason: 'STATE_PERSISTED' },
      });
      return true;
    } catch (error) {
      if (!isConditionalFailure(error) || attempt + 1 === MAX_CONDITIONAL_RETRIES) {
        throw error;
      }
    }
    return false;
  }

  private async loadSuccessfulCommitSnapshot(
    requested: SuccessfulFinalizationRecord,
    receipt: SuccessfulFinalizationCommitInput['receipt'],
    runtimePatch: AwsFinalizationRuntimeMetadata | undefined,
  ) {
    let authority = await this.loadSuccessfulCommitAuthority(requested);
    for (;;) {
      const publication = await this.loadSuccessfulCommitReceipt(requested, receipt);
      const metadata = await this.loadSuccessfulCommitMetadata(requested, runtimePatch);
      const artifacts = await this.loadSuccessfulCommitArtifacts(requested);
      const receiptPresent = publication.existingReceiptRaw !== undefined;
      if (
        authority.current?.state.status !== 'succeeded' &&
        (artifacts.bitmapActive || artifacts.verificationActive || receiptPresent)
      ) {
        // A competing commit publishes terminal authority and its artifacts together.
        // Once success is confirmed, read all evidence again for the exact replay check.
        authority = await this.loadSuccessfulCommitAuthority(requested);
        if (authority.current?.state.status === 'succeeded') continue;
        assertNoPrematureCommitArtifacts(artifacts.bitmapActive, artifacts.verificationActive, receiptPresent);
      }
      return {
        ...authority,
        existingReceipt: publication.existingReceipt,
        counter: publication.counter,
        metadata,
        ...artifacts,
      };
    }
  }

  private async attemptSuccessfulFinalizationCommit(
    input: SuccessfulFinalizationCommitInput,
    requested: SuccessfulFinalizationRecord,
    evidence: ReturnType<typeof admitSuccessfulFinalizationEvidence>,
    runtimePatch: AwsFinalizationRuntimeMetadata | undefined,
    attempt: number,
  ): Promise<SuccessfulFinalizationCommitResult | undefined> {
    const { bitmap, receipt, verification } = evidence;
    const { current, revision, existingReceipt, counter, metadata, existingBitmapItem, existingVerificationItem } =
      await this.loadSuccessfulCommitSnapshot(requested, receipt, runtimePatch);
    const { runtimeMetadata, deliveryMetadata } = metadata;
    const receiptPublication = prepareReceiptPublication(
      receipt,
      existingReceipt,
      counter?.nextBoardIndex ?? FIRST_RECEIPT_BOARD_INDEX,
    );
    const committed = buildPublishedSuccessfulFinalization(requested, receiptPublication);
    const successful = committed;
    const outcome: SuccessfulFinalizationCommitResult = {
      record: successful,
      bitmap,
      ...(receiptPublication ? { receiptPublication } : {}),
    };

    if (current?.state.status === 'succeeded') {
      this.assertSuccessfulCommitReplay(
        current,
        {
          receipt: existingReceipt,
          bitmap: existingBitmapItem,
          verification: existingVerificationItem,
          metadata,
        },
        { record: successful, receipt, bitmap, verification, runtimeMetadata, deliveryMetadata },
      );
      return outcome;
    }

    const items = await this.buildSuccessfulCommitTransaction({
      requested,
      committed,
      revision,
      receipt,
      receiptPublication,
      counter,
      verification,
      bitmap,
      metadata,
    });
    if (
      await this.writeSuccessfulCommit(
        items,
        { requested, committed, current, observability: input.observability },
        attempt,
      )
    )
      return outcome;
    return undefined;
  }

  override async commitSuccessfulFinalization(
    input: SuccessfulFinalizationCommitInput & { runtimeMetadata?: AwsFinalizationRuntimeMetadata },
  ): Promise<SuccessfulFinalizationCommitResult> {
    const requested = admitSuccessfulFinalizationCommitRecord(input.record);
    const evidence = admitSuccessfulFinalizationEvidence(requested, input);
    const runtimePatch = input.runtimeMetadata ? this.admitRuntimeMetadata(input.runtimeMetadata) : undefined;

    await this.requireIdentity(requested.sessionId);
    for (let attempt = 0; attempt < MAX_CONDITIONAL_RETRIES; attempt += 1) {
      const outcome = await this.attemptSuccessfulFinalizationCommit(input, requested, evidence, runtimePatch, attempt);
      if (outcome) return outcome;
    }
    throw new Error('Successful finalization commit contention limit exceeded');
  }
}
