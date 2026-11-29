#!/usr/bin/env tsx
import {
  SmokeCheckError,
  describeApiErrorCode,
  describeResponseSchemaIssue,
} from '@stark-ballot/test-support/testing/response-helpers';
import { SchemaError } from '@stark-ballot/validation/schema';
import { CURRENT_METHOD_VERSION } from '@stark-ballot/zkvm-contract/zkvm/types';
import { probeGatewayValidation } from './lib/gateway-validation-smoke';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ErrorCode } from '@stark-ballot/api-contract/errors/apiErrors';
import { parseContentRange, type SatisfiedContentRange } from '@stark-ballot/api-contract/http/content-range';
import { API_ROUTES, buildApiRouteUrl } from '@stark-ballot/api-contract/routes';
import {
  VerificationResourceResponseSchema,
  VerificationRunResponseSchema,
  type AvailableVerificationResource,
  type VerificationResource,
} from '@stark-ballot/api-contract/schemas/verification';
import {
  CLITestHelpers,
  type FinalizeScenarioData,
  type FinalizeWithScenariosResult,
  type VoteResult,
} from '@stark-ballot/test-support/testing/cli-test-helpers';
import { SESSION_CAPABILITY_HEADER } from '@stark-ballot/domain/session/capability';
import { isNonNullObject, getObjectProperty, getStringProperty } from '@stark-ballot/validation/unknown-value-guards';
import { listZipEntryNamesFromBuffer, readZipEntriesFromBuffer } from '@stark-ballot/node-adapters/zip';
import { resolveExpectedImageIdFromMapping } from '@stark-ballot/validation/image-id-policy';
import {
  VERIFICATION_CHECK_DEFINITIONS,
  type VerificationCheck,
  type VerificationCheckDefinition,
  type VerificationCheckId,
} from '@stark-ballot/verification/checks';
import {
  evaluateLocalCastChecks,
  LOCAL_CAST_CHECK_IDS,
  overlayLocalCastChecks,
} from '@stark-ballot/verification/local-cast-checks';
import { deriveVerificationPresentationPolicy } from '@stark-ballot/verification/presentation-policy';
import { parseVerifierServiceWireReport } from '@stark-ballot/verification/verifier-service-report';
import imageIdMappingJson from '../../public/imageId-mapping.json';
import { resolveRuntimeProfile } from '@stark-ballot/runtime-config/env/runtimeProfile';
import { pollUntil } from '@stark-ballot/test-support/testing/poll';

const OPERATOR_AUTH_HEADER_NAME_ENV = 'STARK_BALLOT_OPERATOR_AUTH_HEADER';
const OPERATOR_AUTH_HEADER_VALUE_ENV = 'STARK_BALLOT_OPERATOR_AUTH_VALUE';
const DEFAULT_GATED_SMOKE_SCENARIOS = ['S0', 'S1', 'S2'] as const;
const GATED_SMOKE_SCENARIOS = ['S0', 'S1', 'S2', 'S3', 'S4', 'S5'] as const;
const EXCLUSION_SCENARIOS = new Set<GatedSmokeScenario>(['S1', 'S3', 'S5']);
const CLAIMED_TALLY_SCENARIOS = new Set<GatedSmokeScenario>(['S2', 'S4']);
const PRIVATE_BUNDLE_FILENAMES = [
  'input.json',
  'verification.json',
  'included-bitmap.json',
  'seen-bitmap.json',
] as const;
const BUNDLE_RANGE_CHUNK_BYTES = 4 * 1024 * 1024;
const BUNDLE_RANGE_CHUNK_HEADER = 'x-stark-bundle-range-chunk-size';
const DEFAULT_MAX_BUNDLE_DOWNLOAD_BYTES = 256 * 1024 * 1024;
const MAX_PUBLIC_RECEIPT_BYTES = 16 * 1024 * 1024;
const VERIFICATION_POLL_ATTEMPTS = 120;
const VERIFICATION_POLL_DELAY_MS = 1000;

type GatedSmokeScenario = (typeof GATED_SMOKE_SCENARIOS)[number];
type ExpectedOverallVerdict = 'fully_verified' | 'fail_closed';
type ExpectedTerminalVerificationStatus = 'success' | 'failed' | 'dev_mode';

interface GatedSmokeScenarioExpectation {
  terminalVerificationStatus: ExpectedTerminalVerificationStatus;
  overallVerdict: ExpectedOverallVerdict;
}

interface VerificationAcceptanceOptions {
  checking?: (name: string) => void;
  baseUrl: string;
  sessionId: string;
  finalizationId: string;
  expectedImageId: string;
  expectedTerminalVerificationStatus: ExpectedTerminalVerificationStatus;
  authHeaders: Record<string, string>;
  pollDelayMs?: number;
  maxPollAttempts?: number;
}

interface BundleDownloadOptions {
  maxTotalBytes?: number;
}

interface BundleRepresentationIdentity {
  etag: string | null;
  versionId: string | null;
}

interface AuthenticatedVerificationReportOptions {
  expectedImageId: string;
  expectedFinalizationId: string;
  expectedStatus: ExpectedTerminalVerificationStatus;
}

interface FinalizedVerificationAcceptanceOptions {
  checking?: (name: string) => void;
  baseUrl: string;
  sessionId: string;
  finalizationId: string;
  expectedImageId: string;
  expectedTerminalVerificationStatus: ExpectedTerminalVerificationStatus;
  expectedOverallVerdict: ExpectedOverallVerdict;
  scenario: GatedSmokeScenario;
  authHeaders: Record<string, string>;
  localVote: VoteResult;
}

type IncludedVerificationJournal = Extract<AvailableVerificationResource['journal'], { representation: 'included' }>;
type AvailableVoterEvidence = Extract<AvailableVerificationResource['voterEvidence'], { availability: 'available' }>;
type CompleteAvailableVerificationResource = Omit<AvailableVerificationResource, 'journal' | 'voterEvidence'> & {
  journal: IncludedVerificationJournal;
  voterEvidence: AvailableVoterEvidence;
};

interface VerificationAcceptanceResult {
  resource: CompleteAvailableVerificationResource;
  publicReceipt?: unknown;
}

type VerificationAcceptanceRunner = (options: VerificationAcceptanceOptions) => Promise<VerificationAcceptanceResult>;

const VERIFICATION_CHECK_DEFINITION_BY_ID = new Map<string, VerificationCheckDefinition>(
  VERIFICATION_CHECK_DEFINITIONS.map((definition): [string, VerificationCheckDefinition] => [
    definition.id,
    definition,
  ]),
);

const LOCAL_CAST_CHECK_ID_SET = new Set<VerificationCheckId>(LOCAL_CAST_CHECK_IDS);

const EXPECTED_FAILED_CHECKS_BY_SCENARIO: Record<GatedSmokeScenario, readonly VerificationCheckId[]> = {
  S0: [],
  S1: ['counted_missing_indices_zero', 'counted_my_vote_included'],
  S2: ['counted_tally_consistent'],
  S3: ['counted_missing_indices_zero'],
  S4: ['counted_tally_consistent'],
  S5: ['counted_missing_indices_zero'],
};

function describeImageId(value: unknown): string {
  if (value == null) return '<missing>';
  return typeof value === 'string' && /^0x[0-9a-f]{64}$/u.test(value) ? value : '<invalid ImageID>';
}

function isVerificationCheckStatus(value: unknown): value is VerificationCheck['status'] {
  return value === 'not_run' || value === 'pending' || value === 'running' || value === 'success' || value === 'failed';
}

function requireFreshCheckDefinition(rawCheck: Record<string, unknown>): VerificationCheckDefinition {
  const rawId = getStringProperty(rawCheck, 'id');
  const definition = rawId ? VERIFICATION_CHECK_DEFINITION_BY_ID.get(rawId) : undefined;
  if (!definition) {
    throw new SmokeCheckError(
      `Fresh verificationChecks contains an unsupported check ${rawId ? '<unrecognized>' : '<none>'}.`,
    );
  }
  return definition;
}

function admitFreshVerificationCheck(rawCheck: unknown, seen: Set<VerificationCheckId>): VerificationCheck {
  if (!isNonNullObject(rawCheck)) {
    throw new SmokeCheckError('Fresh verificationChecks contains a non-object check.');
  }
  const definition = requireFreshCheckDefinition(rawCheck);
  if (seen.has(definition.id)) {
    throw new SmokeCheckError(`Fresh verificationChecks contains duplicate check ${definition.id}.`);
  }
  const status = getStringProperty(rawCheck, 'status');
  if (!isVerificationCheckStatus(status)) {
    throw new SmokeCheckError(`Fresh verificationChecks check ${definition.id} has an invalid status.`);
  }
  seen.add(definition.id);
  const checkBase = {
    id: definition.id,
    evidence: definition.evidence,
    inputs: [...definition.inputs],
    ...(definition.derivedFrom ? { derivedFrom: definition.derivedFrom } : {}),
  };
  if (status === 'failed' || status === 'not_run') {
    return { ...checkBase, status };
  } else {
    return { ...checkBase, status };
  }
}

function requireFreshVerificationChecks(data: Record<string, unknown>): VerificationCheck[] {
  const rawChecks: unknown = data['verificationChecks'];
  if (!Array.isArray(rawChecks) || rawChecks.length === 0) {
    throw new SmokeCheckError('Fresh verifier result is missing fresh verificationChecks.');
  }

  const checks: VerificationCheck[] = [];
  const seen = new Set<VerificationCheckId>();
  for (const rawCheck of rawChecks) {
    checks.push(admitFreshVerificationCheck(rawCheck, seen));
  }

  const missing = VERIFICATION_CHECK_DEFINITIONS.filter((definition) => !seen.has(definition.id)).map(
    (definition) => definition.id,
  );
  if (missing.length > 0) {
    throw new SmokeCheckError(`Fresh verificationChecks are missing checks: ${missing.join(', ')}.`);
  }
  return checks;
}

function projectVerificationChecks(resource: AvailableVerificationResource): VerificationCheck[] {
  return resource.verification.checks.map((check): VerificationCheck => {
    const base = {
      id: check.id,
      evidence: check.evidence,
      inputs: [...check.inputs],
      ...(check.derivedFrom ? { derivedFrom: check.derivedFrom } : {}),
    };
    if ((check.status === 'failed' || check.status === 'not_run') && 'noteKey' in check) {
      return { ...base, status: check.status, noteKey: check.noteKey };
    }
    return { ...base, status: check.status };
  });
}

function mergeLocallyVerifiedCastChecks(
  resource: AvailableVerificationResource,
  localVote: VoteResult,
): VerificationCheck[] {
  const serverChecks = projectVerificationChecks(resource);
  for (const check of serverChecks) {
    if (LOCAL_CAST_CHECK_ID_SET.has(check.id) && check.status !== 'not_run') {
      throw new SmokeCheckError(`Server-projected ${check.id} must remain not_run, received ${check.status}.`);
    }
  }

  if (resource.voterEvidence.availability !== 'available') {
    throw new SmokeCheckError(
      'Fresh verifier result is missing exact voter evidence required for local cast verification.',
    );
  }

  const receipt = resource.voterEvidence.voteReceipt;
  const localResults = evaluateLocalCastChecks({
    electionId: resource.proofAuthority.electionId,
    voteReceipt: {
      voteId: receipt.voteId,
      commitment: receipt.commitment,
      bulletinIndex: receipt.bulletinIndex,
      bulletinRootAtCast: receipt.bulletinRootAtCast,
      timestamp: receipt.castAtMs,
      ...(receipt.inputCommitment ? { inputCommitment: receipt.inputCommitment } : {}),
    },
    choice: localVote.choice,
    random: localVote.random,
  });
  const overlaid = overlayLocalCastChecks(serverChecks, localResults);
  if (!overlaid) {
    throw new SmokeCheckError('Fresh verifier result has an incomplete or duplicate verification check inventory.');
  }
  return overlaid;
}

function requireScenarioCount(
  data: FinalizeScenarioData,
  field: 'missingSlots' | 'invalidPresentedSlots' | 'excludedSlots',
): number {
  const value = data[field];
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new SmokeCheckError(`Gated smoke verification payload has invalid ${field}.`);
  }
  return value;
}

export function assertAuthenticatedVerificationReport(
  report: unknown,
  headers: Headers,
  options: AuthenticatedVerificationReportOptions,
): void {
  let admittedReport: ReturnType<typeof parseVerifierServiceWireReport>;
  try {
    admittedReport = parseVerifierServiceWireReport(report);
  } catch (error) {
    // Wire-schema issue messages describe the contract. Drop unrecognized input keys
    // and report field paths, never the verifier's payload or its free-text errors.
    const status = getStringProperty(report, 'status');
    if (status !== options.expectedStatus) {
      throw new SmokeCheckError(
        `Authenticated verification report status: expected ${options.expectedStatus}, observed ${status === 'failed' || status === 'success' || status === 'dev_mode' ? status : status ? '<invalid>' : '<missing>'}.`,
      );
    }
    const issue = error instanceof SchemaError ? error.issues[0] : undefined;
    const field =
      issue?.message === 'Unrecognized key' && issue.path[0] !== 'errors'
        ? '<unexpected field>'
        : issue?.path.join('.') || 'report';
    throw new SmokeCheckError(
      `Authenticated verification report is invalid at ${field}: ${issue?.message ?? 'schema violation'}.`,
    );
  }

  const contentType = headers.get('content-type')?.toLowerCase() ?? '';
  if (!contentType.includes('application/json')) {
    throw new SmokeCheckError('Authenticated verification report returned an invalid Content-Type.');
  }
  const expectedDisposition = `inline; filename="${options.expectedFinalizationId}-verification.json"`;
  if (headers.get('content-disposition') !== expectedDisposition) {
    throw new SmokeCheckError(
      `Authenticated verification report Content-Disposition did not bind finalization ${options.expectedFinalizationId}.`,
    );
  }

  if (admittedReport.status !== options.expectedStatus) {
    throw new SmokeCheckError(
      `Authenticated verification report status mismatch: expected ${options.expectedStatus}, got ${admittedReport.status}.`,
    );
  }
  if (admittedReport.expected_image_id !== options.expectedImageId) {
    throw new SmokeCheckError(
      `Authenticated verification report expected_image_id: expected ${options.expectedImageId}, observed ${describeImageId(admittedReport.expected_image_id)}.`,
    );
  }
  if (admittedReport.receipt_image_id !== options.expectedImageId) {
    throw new SmokeCheckError(
      `Authenticated verification report receipt_image_id: expected ${options.expectedImageId}, observed ${describeImageId(admittedReport.receipt_image_id)}.`,
    );
  }
  if (admittedReport.dev_mode_receipt !== false) {
    throw new SmokeCheckError('Authenticated verification report dev_mode_receipt must be false.');
  }
  const errors = admittedReport.errors;
  if (errors !== undefined && (!Array.isArray(errors) || errors.length > 0)) {
    throw new SmokeCheckError('Authenticated verification report errors must be absent or empty.');
  }
}

function isGatedSmokeScenario(value: string): value is GatedSmokeScenario {
  return GATED_SMOKE_SCENARIOS.some((scenario) => scenario === value);
}

export function resolveGatedSmokeExpectedImageId(mapping: unknown = imageIdMappingJson): string {
  return resolveExpectedImageIdFromMapping(mapping, CURRENT_METHOD_VERSION);
}

export function assertIndependentFinalizationImageId(data: Record<string, unknown>, expectedImageId: string): void {
  requireIndependentImageId(data, expectedImageId, 'finalization top-level');
  for (const projection of ['proof', 'journal'] as const) {
    const projectionData = getObjectProperty(data, projection);
    const projectedImageId = getStringProperty(projectionData, 'imageId');
    if (projectedImageId !== undefined && projectedImageId !== expectedImageId) {
      throw new SmokeCheckError(
        `finalization ${projection} ImageID mismatch: expected ${expectedImageId}, received ${describeImageId(projectedImageId)}.`,
      );
    }
  }
}

export function resolveGatedSmokeScenarioExpectation(scenario: GatedSmokeScenario): GatedSmokeScenarioExpectation {
  return {
    terminalVerificationStatus: 'success',
    overallVerdict: scenario === 'S0' ? 'fully_verified' : 'fail_closed',
  };
}

export function assertExpectedOverallVerdict(
  data: FinalizeScenarioData,
  expectedVerdict: ExpectedOverallVerdict,
): void {
  const context = { sthSourcesConfigured: true } as {
    sthSourcesConfigured: boolean;
    missingSlots?: number;
    invalidPresentedSlots?: number;
    rejectedRecords?: number;
    excludedSlots?: number;
  };
  for (const field of ['missingSlots', 'invalidPresentedSlots', 'rejectedRecords', 'excludedSlots'] as const) {
    const value = data[field];
    if (typeof value === 'number') {
      context[field] = value;
    }
  }
  const policy = deriveVerificationPresentationPolicy({
    availability: 'available',
    ...(data.verificationChecks ? { checks: data.verificationChecks } : {}),
    context,
    ...(data.verificationStatus ? { verificationStatus: data.verificationStatus } : {}),
    ...(data.verificationReport?.status ? { verificationReportStatus: data.verificationReport.status } : {}),
  });
  if (!policy.summary) {
    throw new SmokeCheckError('Verification payload is missing the checks required to derive an overall verdict.');
  }
  if (expectedVerdict === 'fully_verified') {
    if (!policy.fullyVerifiedLabelEligible) {
      throw new SmokeCheckError(
        `Expected a fully verified overall verdict, received ${policy.summary.status}/${policy.summary.tone}.`,
      );
    }
    return;
  }
  if (policy.display.renderedStatus !== 'failed') {
    throw new SmokeCheckError(
      `Tamper scenario expected a failed overall verdict, received ${policy.summary.status}/${policy.summary.tone}.`,
    );
  }
}

function requireScenarioCheckStatus(
  scenario: GatedSmokeScenario,
  id: VerificationCheckId,
  status: VerificationCheck['status'] | undefined,
  expected: 'failed' | 'success',
): void {
  if (status !== expected)
    throw new SmokeCheckError(`${scenario} requires ${id}=${expected}, received ${status ?? '<none>'}.`);
}

function assertScenarioCheckStatus(
  id: VerificationCheckId,
  status: VerificationCheck['status'] | undefined,
  scenario: GatedSmokeScenario,
  expectedFailures: ReadonlySet<VerificationCheckId>,
  variableChecks: ReadonlySet<VerificationCheckId> | undefined,
): void {
  if (expectedFailures.has(id)) {
    requireScenarioCheckStatus(scenario, id, status, 'failed');
    return;
  }
  if (variableChecks?.has(id)) {
    if (status !== 'success' && status !== 'failed') {
      throw new SmokeCheckError(`${scenario} requires ${id} to reach a terminal result, received ${status}.`);
    }
    return;
  }
  requireScenarioCheckStatus(scenario, id, status, 'success');
}

function assertScenarioExclusionCounts(data: FinalizeScenarioData, scenario: GatedSmokeScenario): void {
  const missingSlots = requireScenarioCount(data, 'missingSlots');
  const invalidPresentedSlots = requireScenarioCount(data, 'invalidPresentedSlots');
  const excludedSlots = requireScenarioCount(data, 'excludedSlots');
  if (EXCLUSION_SCENARIOS.has(scenario)) {
    if (excludedSlots <= 0 || excludedSlots !== missingSlots + invalidPresentedSlots) {
      throw new SmokeCheckError(
        `${scenario} requires positive excludedSlots equal to missingSlots + invalidPresentedSlots; received ${excludedSlots}, ${missingSlots}, ${invalidPresentedSlots}.`,
      );
    }
  } else if (missingSlots !== 0 || invalidPresentedSlots !== 0 || excludedSlots !== 0) {
    throw new SmokeCheckError(
      `${scenario} requires zero exclusion counts; received ${excludedSlots}, ${missingSlots}, ${invalidPresentedSlots}.`,
    );
  }
}

export function assertGatedSmokeScenarioSemantics(data: FinalizeScenarioData, scenario: GatedSmokeScenario): void {
  const checks = requireFreshVerificationChecks(data);
  const statusById = new Map(checks.map((check) => [check.id, check.status]));
  const expectedFailures = new Set(EXPECTED_FAILED_CHECKS_BY_SCENARIO[scenario]);
  const variableChecks = scenario === 'S5' ? new Set<VerificationCheckId>(['counted_my_vote_included']) : undefined;

  for (const definition of VERIFICATION_CHECK_DEFINITIONS) {
    assertScenarioCheckStatus(definition.id, statusById.get(definition.id), scenario, expectedFailures, variableChecks);
  }

  assertScenarioExclusionCounts(data, scenario);

  assertExpectedOverallVerdict(
    { ...data, verificationChecks: checks },
    resolveGatedSmokeScenarioExpectation(scenario).overallVerdict,
  );
}

export function resolveGatedSmokeScenarios(
  configured: string | undefined = process.env['STARK_BALLOT_GATED_SMOKE_SCENARIOS'],
): GatedSmokeScenario[] {
  const candidates = configured?.trim()
    ? configured.split(',').map((value) => value.trim())
    : DEFAULT_GATED_SMOKE_SCENARIOS;
  const scenarios: GatedSmokeScenario[] = [];

  for (const candidate of candidates) {
    if (!isGatedSmokeScenario(candidate)) {
      throw new Error(`STARK_BALLOT_GATED_SMOKE_SCENARIOS contains unsupported scenario ${candidate || '<empty>'}.`);
    }
    if (!scenarios.includes(candidate)) {
      scenarios.push(candidate);
    }
  }

  if (!scenarios.includes('S0')) {
    throw new Error('STARK_BALLOT_GATED_SMOKE_SCENARIOS must include S0.');
  }
  if (!scenarios.some((scenario) => EXCLUSION_SCENARIOS.has(scenario))) {
    throw new Error('STARK_BALLOT_GATED_SMOKE_SCENARIOS must include an exclusion scenario (S1, S3, or S5).');
  }
  if (!scenarios.some((scenario) => CLAIMED_TALLY_SCENARIOS.has(scenario))) {
    throw new Error('STARK_BALLOT_GATED_SMOKE_SCENARIOS must include a claimed-tally scenario (S2 or S4).');
  }

  return scenarios;
}

function readRequiredEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new SmokeCheckError(`${name} must be set.`);
  }
  return value;
}

export function resolveBaseUrl(): string {
  const value = process.env['STARK_BALLOT_DEVELOP_BASE_URL'] ?? process.env['STARK_BALLOT_CLI_BASE_URL'];
  if (!value?.trim()) {
    throw new Error('STARK_BALLOT_DEVELOP_BASE_URL or STARK_BALLOT_CLI_BASE_URL must be set.');
  }
  const parsed = new URL(value);
  if (process.env['STARK_BALLOT_ALLOW_LOCAL_GATED_SMOKE'] !== '1' && isLocalHostname(parsed.hostname)) {
    throw new Error('develop gated smoke refuses localhost unless STARK_BALLOT_ALLOW_LOCAL_GATED_SMOKE=1.');
  }
  return parsed.origin;
}

function isLocalHostname(hostname: string): boolean {
  return ['localhost', '127.0.0.1', '0.0.0.0'].includes(hostname);
}

export function operatorHeaders(): Record<string, string> {
  const name = readRequiredEnv(OPERATOR_AUTH_HEADER_NAME_ENV);
  const value = readRequiredEnv(OPERATOR_AUTH_HEADER_VALUE_ENV);
  return { [name]: value };
}

async function parseErrorCode(response: Response): Promise<string | null> {
  const contentType = response.headers.get('content-type') ?? '';
  if (!contentType.toLowerCase().includes('application/json')) {
    return null;
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    return null;
  }

  if (!isNonNullObject(payload)) {
    return null;
  }
  return getStringProperty(getObjectProperty(payload, 'error'), 'code') ?? null;
}

async function readJsonValue(response: Response, label: string): Promise<unknown> {
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new SmokeCheckError(`${label} returned invalid JSON.`);
  }
  return payload;
}

function requireAvailableVerificationResource(
  resource: VerificationResource,
  expectedFinalizationId: string,
  label: string,
): CompleteAvailableVerificationResource {
  if (resource.finalizationId !== expectedFinalizationId) {
    throw new SmokeCheckError(
      `${label} finalizationId mismatch: expected ${expectedFinalizationId}, received ${resource.finalizationId}.`,
    );
  }
  if (resource.availability !== 'available') {
    throw new SmokeCheckError(`${label} returned fail-closed verification availability ${resource.availability}.`);
  }
  if (resource.journal.representation !== 'included') {
    throw new SmokeCheckError(`${label} omitted the requested verification journal representation.`);
  }
  if (resource.voterEvidence.availability !== 'available') {
    throw new SmokeCheckError(`${label} omitted exact voter evidence.`);
  }
  return resource as CompleteAvailableVerificationResource;
}

function requireIndependentImageId(data: Record<string, unknown>, expectedImageId: string, label: string): void {
  const actualImageId = getStringProperty(data, 'imageId');
  if (actualImageId !== expectedImageId) {
    throw new SmokeCheckError(
      `${label} ImageID mismatch: expected ${expectedImageId}, received ${describeImageId(actualImageId)}.`,
    );
  }
}

function requireIndependentVerificationResourceImageId(
  resource: AvailableVerificationResource,
  expectedImageId: string,
  label: string,
): void {
  const actualImageId = resource.proofAuthority.imageId;
  if (actualImageId !== expectedImageId) {
    throw new SmokeCheckError(`${label} ImageID mismatch: expected ${expectedImageId}, received ${actualImageId}.`);
  }
}

function projectAcceptedVerificationData(
  result: VerificationAcceptanceResult,
  verificationChecks: VerificationCheck[],
): FinalizeScenarioData {
  const resource = result.resource;
  const authority = resource.proofAuthority;
  const presentation = resource.presentation;
  const journal = resource.journal.value;
  const voterEvidence = resource.voterEvidence;
  return {
    finalizationId: resource.finalizationId,
    electionId: authority.electionId,
    electionConfigHash: authority.electionConfigHash,
    imageId: authority.imageId,
    bulletinRoot: authority.bulletinRoot,
    tally: {
      counts: { ...presentation.tally.counts },
      bulletinRoot: authority.bulletinRoot,
      totalVotes: presentation.tally.totalVotes,
      tamperedCount: presentation.tally.tamperedCount,
    },
    totalVotes: presentation.tally.totalVotes,
    scenarioId: presentation.scenarioId,
    ...('tamperDetected' in presentation ? { tamperDetected: presentation.tamperDetected } : {}),
    verificationStatus: resource.verifierResult.status,
    ...('report' in resource.verifierResult && resource.verifierResult.report
      ? { verificationReport: resource.verifierResult.report }
      : {}),
    verificationSteps: resource.verification.steps.map((step) => ({
      id: step.id,
      status: step.status,
    })),
    verificationChecks,
    journal,
    voteReceipt: {
      voteId: voterEvidence.voteReceipt.voteId,
      commitment: voterEvidence.voteReceipt.commitment,
      bulletinIndex: voterEvidence.voteReceipt.bulletinIndex,
      bulletinRootAtCast: voterEvidence.voteReceipt.bulletinRootAtCast,
      timestamp: voterEvidence.voteReceipt.castAtMs,
      ...(voterEvidence.voteReceipt.inputCommitment
        ? { inputCommitment: voterEvidence.voteReceipt.inputCommitment }
        : {}),
    },
    userVote: {
      commitment: voterEvidence.userVote.commitment,
      voteId: voterEvidence.userVote.voteId,
      proof: {
        leafIndex: voterEvidence.userVote.proof.leafIndex,
        merklePath: [...voterEvidence.userVote.proof.merklePath],
        treeSize: voterEvidence.userVote.proof.treeSize,
        bulletinRootAtCast: voterEvidence.userVote.proof.bulletinRootAtCast,
      },
    },
    missingSlots: authority.missingSlots,
    invalidPresentedSlots: authority.invalidPresentedSlots,
    rejectedRecords: authority.rejectedRecords,
    validVotes: journal.validVotes,
    totalExpected: authority.totalExpected,
    treeSize: authority.treeSize,
    excludedSlots: authority.excludedSlots,
    verifiedTally: [...authority.verifiedTally],
    sthDigest: authority.sthDigest,
    seenBitmapRoot: authority.seenBitmapRoot,
    includedBitmapRoot: authority.includedBitmapRoot,
    inputCommitment: authority.inputCommitment,
    seenIndicesCount: authority.seenIndicesCount,
    receipt: result.publicReceipt,
  };
}

function buildVerificationArtifactUrl(
  baseUrl: string,
  sessionId: string,
  finalizationId: string,
  report = false,
): string {
  const artifact = report ? 'report' : 'bundle';
  return new URL(
    `/api/sessions/${encodeURIComponent(sessionId)}/finalizations/${encodeURIComponent(finalizationId)}/artifacts/${artifact}`,
    baseUrl,
  ).toString();
}

async function fetchAuthenticatedArtifact(
  label: string,
  url: string,
  authHeaders: Record<string, string>,
): Promise<Response> {
  const response = await fetch(url, { method: 'GET', headers: authHeaders, redirect: 'manual' });
  if (!response.ok) {
    throw new SmokeCheckError(`${label} returned HTTP ${response.status}.`);
  }
  return response;
}

function resolveBundleChunkSize(value: string | null): number {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0
    ? Math.min(parsed, BUNDLE_RANGE_CHUNK_BYTES)
    : BUNDLE_RANGE_CHUNK_BYTES;
}

function resolveMaxBundleDownloadBytes(options: BundleDownloadOptions): number {
  const maxTotalBytes = options.maxTotalBytes ?? DEFAULT_MAX_BUNDLE_DOWNLOAD_BYTES;
  if (!Number.isSafeInteger(maxTotalBytes) || maxTotalBytes <= 0) {
    throw new SmokeCheckError('verification bundle maxTotalBytes must be a positive safe integer.');
  }
  return maxTotalBytes;
}

function readBundleRepresentationIdentity(headers: Headers): BundleRepresentationIdentity {
  return {
    etag: headers.get('etag')?.trim() || null,
    versionId: headers.get('x-amz-version-id')?.trim() || null,
  };
}

function assertPresentBundleRepresentationIdentity(identity: BundleRepresentationIdentity): void {
  if (!identity.etag && !identity.versionId) {
    throw new SmokeCheckError('verification bundle range response has no representation identity.');
  }
}

function assertBundleRepresentationIdentity(
  expected: BundleRepresentationIdentity,
  actual: BundleRepresentationIdentity,
): void {
  if (expected.etag !== actual.etag) {
    throw new SmokeCheckError('verification bundle representation ETag changed between range responses.');
  }
  if (expected.versionId !== actual.versionId) {
    throw new SmokeCheckError('verification bundle representation version changed between range responses.');
  }
}

async function readBundleRangeBody(response: Response, range: SatisfiedContentRange): Promise<Buffer> {
  const body = Buffer.from(await response.arrayBuffer());
  const expectedLength = range.advertisedLength;
  if (body.byteLength !== expectedLength) {
    throw new SmokeCheckError(
      `verification bundle range body length mismatch: expected ${expectedLength}, received ${body.byteLength}.`,
    );
  }
  return body;
}

function parseContentLength(headers: Headers): number | undefined {
  const rawContentLength = headers.get('content-length');
  if (rawContentLength === null) {
    return undefined;
  }
  if (!/^\d+$/.test(rawContentLength)) {
    throw new SmokeCheckError('verification bundle returned an invalid Content-Length.');
  }
  const contentLength = Number(rawContentLength);
  if (!Number.isSafeInteger(contentLength) || contentLength < 0) {
    throw new SmokeCheckError('verification bundle returned an invalid Content-Length.');
  }
  return contentLength;
}

async function readBundleByteChunks(
  reader: ReadableStreamDefaultReader<unknown>,
  maxTotalBytes: number,
): Promise<{ chunks: Buffer[]; totalBytes: number }> {
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  let reading = true;
  try {
    while (reading) {
      const { done, value } = await reader.read();
      if (done) {
        reading = false;
        continue;
      }
      if (!(value instanceof Uint8Array)) {
        await reader.cancel('verification bundle returned a non-byte chunk');
        throw new SmokeCheckError('verification bundle returned a non-byte chunk.');
      }
      totalBytes += value.byteLength;
      if (totalBytes > maxTotalBytes) {
        await reader.cancel('verification bundle exceeded download limit');
        throw new SmokeCheckError(`verification bundle exceeds the ${maxTotalBytes}-byte download limit.`);
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }

  return { chunks, totalBytes };
}

async function readBundleBodyWithLimit(response: Response, maxTotalBytes: number): Promise<Buffer> {
  const declaredLength = parseContentLength(response.headers);
  if (declaredLength !== undefined && declaredLength > maxTotalBytes) {
    throw new SmokeCheckError(`verification bundle exceeds the ${maxTotalBytes}-byte download limit.`);
  }
  if (!response.body) {
    if (declaredLength !== undefined && declaredLength !== 0) {
      throw new SmokeCheckError('verification bundle body length does not match Content-Length.');
    }
    return Buffer.alloc(0);
  }

  const reader: ReadableStreamDefaultReader<unknown> = response.body.getReader();
  const { chunks, totalBytes } = await readBundleByteChunks(reader, maxTotalBytes);

  if (declaredLength !== undefined && totalBytes !== declaredLength) {
    throw new SmokeCheckError('verification bundle body length does not match Content-Length.');
  }
  return Buffer.concat(chunks, totalBytes);
}

async function fetchBundleRange(
  url: string,
  authHeaders: Record<string, string>,
  start: number,
  end: number,
): Promise<Response> {
  return await fetch(url, {
    method: 'GET',
    headers: { ...authHeaders, Range: `bytes=${start}-${end}` },
    redirect: 'manual',
  });
}

export async function downloadAuthenticatedBundle(
  url: string,
  authHeaders: Record<string, string>,
  options: BundleDownloadOptions = {},
): Promise<Buffer> {
  const maxTotalBytes = resolveMaxBundleDownloadBytes(options);
  const firstResponse = await fetchBundleRange(url, authHeaders, 0, BUNDLE_RANGE_CHUNK_BYTES - 1);
  if (firstResponse.status !== 206) {
    if (!firstResponse.ok) {
      throw new SmokeCheckError(`verification bundle returned HTTP ${firstResponse.status}.`);
    }
    return await readBundleBodyWithLimit(firstResponse, maxTotalBytes);
  }

  const firstRange = parseContentRange(firstResponse.headers.get('content-range'));
  if (firstRange?.kind !== 'satisfied' || firstRange.start !== 0) {
    throw new SmokeCheckError('verification bundle returned an invalid initial Content-Range.');
  }
  if (firstRange.end >= BUNDLE_RANGE_CHUNK_BYTES) {
    throw new SmokeCheckError('verification bundle initial Content-Range exceeded the requested range.');
  }
  if (firstRange.total > maxTotalBytes) {
    throw new SmokeCheckError(`verification bundle exceeds the ${maxTotalBytes}-byte download limit.`);
  }
  const representationIdentity = readBundleRepresentationIdentity(firstResponse.headers);
  assertPresentBundleRepresentationIdentity(representationIdentity);
  const chunks = [await readBundleRangeBody(firstResponse, firstRange)];
  const chunkSize = resolveBundleChunkSize(firstResponse.headers.get(BUNDLE_RANGE_CHUNK_HEADER));
  let nextStart = firstRange.end + 1;

  while (nextStart < firstRange.total) {
    const nextEnd = Math.min(nextStart + chunkSize - 1, firstRange.total - 1);
    const response = await fetchBundleRange(url, authHeaders, nextStart, nextEnd);
    if (!response.ok || response.status !== 206) {
      throw new SmokeCheckError(`verification bundle range ${nextStart}-${nextEnd} returned HTTP ${response.status}.`);
    }
    const range = parseContentRange(response.headers.get('content-range'));
    if (
      range?.kind !== 'satisfied' ||
      range.start !== nextStart ||
      range.end !== nextEnd ||
      range.total !== firstRange.total
    ) {
      throw new SmokeCheckError(`verification bundle returned a non-contiguous Content-Range at byte ${nextStart}.`);
    }
    const nextRepresentationIdentity = readBundleRepresentationIdentity(response.headers);
    assertPresentBundleRepresentationIdentity(nextRepresentationIdentity);
    assertBundleRepresentationIdentity(representationIdentity, nextRepresentationIdentity);
    chunks.push(await readBundleRangeBody(response, range));
    nextStart = range.end + 1;
  }

  return Buffer.concat(chunks, firstRange.total);
}

async function delay(ms: number): Promise<void> {
  if (ms <= 0) {
    return;
  }
  await new Promise<void>((resolve) => setTimeout(resolve, ms));
}

async function startVerificationAcceptance(options: VerificationAcceptanceOptions): Promise<void> {
  const verificationPath = buildApiRouteUrl(API_ROUTES.runVerification, {
    params: {
      sessionId: options.sessionId,
      finalizationId: options.finalizationId,
    },
  });
  const runResponse = await fetch(new URL(verificationPath, options.baseUrl), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...options.authHeaders },
    body: '{}',
    redirect: 'manual',
  });
  if (!runResponse.ok) {
    throw new SmokeCheckError(`POST ${verificationPath} returned HTTP ${runResponse.status}.`);
  }
  const runPayload = await readJsonValue(runResponse, `POST ${verificationPath}`);
  const parsedRun = VerificationRunResponseSchema.safeParse(runPayload);
  if (!parsedRun.success) {
    throw new SmokeCheckError(
      `POST ${verificationPath} returned an invalid response: ${describeResponseSchemaIssue(parsedRun.error.issues[0])}.`,
    );
  }
  const runData = parsedRun.data.data;
  if (runData.finalizationId !== options.finalizationId) {
    throw new SmokeCheckError(
      `POST ${verificationPath} finalizationId mismatch: expected ${options.finalizationId}, received ${runData.finalizationId}.`,
    );
  }
  if (runData.verificationStatus !== 'running' || runData.idempotent !== false) {
    throw new SmokeCheckError(
      `POST ${verificationPath} did not start new durable verification queue work: expected running and idempotent=false, observed ${runData.verificationStatus} and idempotent=${runData.idempotent}.`,
    );
  }
}

async function readPublicBundleReceipt(bundle: Buffer): Promise<unknown> {
  const privateBundleFilenames = new Set<string>(PRIVATE_BUNDLE_FILENAMES);
  const privateEntries = (await listZipEntryNamesFromBuffer(bundle)).filter((entryName) =>
    privateBundleFilenames.has(path.posix.basename(entryName)),
  );
  if (privateEntries.length > 0) {
    throw new SmokeCheckError(
      `Public verification bundle contains private artifacts: ${privateEntries.map((entry) => path.posix.basename(entry)).join(', ')}.`,
    );
  }
  const receiptEntry = (
    await readZipEntriesFromBuffer(bundle, ['receipt.json'], { maxEntryBytes: MAX_PUBLIC_RECEIPT_BYTES })
  ).get('receipt.json');
  let publicReceipt: unknown;
  if (receiptEntry) {
    try {
      publicReceipt = JSON.parse(receiptEntry.toString('utf8')) as unknown;
    } catch {
      throw new SmokeCheckError('Public verification bundle receipt.json is not valid JSON.');
    }
    if (publicReceipt === null) {
      throw new SmokeCheckError('Public verification bundle receipt.json must not be null.');
    }
  }

  return publicReceipt;
}

export async function runVerificationAcceptance(
  options: VerificationAcceptanceOptions,
): Promise<VerificationAcceptanceResult> {
  options.checking?.('Start durable verification');
  await startVerificationAcceptance(options);

  const pollPath = buildApiRouteUrl(API_ROUTES.verification, {
    params: {
      sessionId: options.sessionId,
      finalizationId: options.finalizationId,
    },
    query: { include: 'journal' },
  });
  const pollUrl = new URL(pollPath, options.baseUrl).toString();
  const maxPollAttempts = options.maxPollAttempts ?? VERIFICATION_POLL_ATTEMPTS;
  const pollDelayMs = options.pollDelayMs ?? VERIFICATION_POLL_DELAY_MS;
  const limit =
    maxPollAttempts === Number.POSITIVE_INFINITY
      ? { deadlineMs: Number.POSITIVE_INFINITY, clock: Date.now }
      : { maxAttempts: Number.isNaN(maxPollAttempts) ? 0 : Math.max(0, Math.ceil(maxPollAttempts)) };
  options.checking?.('Fresh verifier status polling');
  const verifiedResource = await pollUntil({
    ...limit,
    operation: async () => {
      const response = await fetch(pollUrl, { method: 'GET', headers: options.authHeaders, redirect: 'manual' });
      if (!response.ok) {
        throw new SmokeCheckError(`GET ${pollPath} polling returned HTTP ${response.status}.`);
      }
      const payload = await readJsonValue(response, `GET ${pollPath} polling`);
      const parsedResource = VerificationResourceResponseSchema.safeParse(payload);
      if (!parsedResource.success) {
        throw new SmokeCheckError(
          `GET ${pollPath} polling returned an invalid response: ${describeResponseSchemaIssue(parsedResource.error.issues[0])}.`,
        );
      }
      const resource = requireAvailableVerificationResource(
        parsedResource.data.data,
        options.finalizationId,
        `GET ${pollPath} polling`,
      );
      const status = resource.verifierResult.status;
      if (status === options.expectedTerminalVerificationStatus) {
        requireIndependentVerificationResourceImageId(resource, options.expectedImageId, `GET ${pollPath} polling`);
        requireFreshVerificationChecks({
          verificationChecks: projectVerificationChecks(resource),
        });
        return resource;
      }
      if (status !== 'running' && status !== 'not_run') {
        throw new SmokeCheckError(
          `GET ${pollPath} polling reached ${status}; expected ${options.expectedTerminalVerificationStatus}.`,
        );
      }
      return null;
    },
    isTerminal: (resource): resource is CompleteAvailableVerificationResource => resource !== null,
    delay: async () => delay(pollDelayMs),
    createTimeoutError: () =>
      new SmokeCheckError(`GET ${pollPath} polling did not reach success after ${maxPollAttempts} attempts.`),
  });
  if (!verifiedResource) {
    throw new SmokeCheckError(`GET ${pollPath} polling did not reach success after ${maxPollAttempts} attempts.`);
  }

  const bundleUrl = buildVerificationArtifactUrl(options.baseUrl, options.sessionId, options.finalizationId);
  const reportUrl = buildVerificationArtifactUrl(options.baseUrl, options.sessionId, options.finalizationId, true);
  const artifactAuthHeaders = options.authHeaders;
  const wrongCapabilityHeaders = {
    ...artifactAuthHeaders,
    [SESSION_CAPABILITY_HEADER]: 'wrong-capability-token',
  };
  options.checking?.('Wrong capability for verification artifacts');
  await expectJsonErrorCodeRejected(
    'wrong capability GET verification bundle',
    bundleUrl,
    ErrorCode.SESSION_CAPABILITY_INVALID,
    { method: 'GET', headers: wrongCapabilityHeaders },
  );
  await expectJsonErrorCodeRejected(
    'wrong capability GET verification report',
    reportUrl,
    ErrorCode.SESSION_CAPABILITY_INVALID,
    { method: 'GET', headers: wrongCapabilityHeaders },
  );

  options.checking?.('Verification bundle download');
  const bundle = await downloadAuthenticatedBundle(bundleUrl, artifactAuthHeaders);
  options.checking?.('Public receipt extraction');
  const publicReceipt = await readPublicBundleReceipt(bundle);

  options.checking?.('Authenticated verifier report');
  const reportResponse = await fetchAuthenticatedArtifact('verification report', reportUrl, artifactAuthHeaders);
  const report = await readJsonValue(reportResponse, 'verification report');
  assertAuthenticatedVerificationReport(report, reportResponse.headers, {
    expectedImageId: options.expectedImageId,
    expectedFinalizationId: options.finalizationId,
    expectedStatus: options.expectedTerminalVerificationStatus,
  });

  return {
    resource: verifiedResource,
    ...(publicReceipt === undefined ? {} : { publicReceipt }),
  };
}

export async function completeFinalizedVerificationAcceptance(
  result: FinalizeWithScenariosResult,
  options: FinalizedVerificationAcceptanceOptions,
  runAcceptance: VerificationAcceptanceRunner = runVerificationAcceptance,
): Promise<FinalizeWithScenariosResult> {
  options.checking?.('Finalization ImageID');
  assertIndependentFinalizationImageId(result.data, options.expectedImageId);
  const acceptance = await runAcceptance({
    ...(options.checking ? { checking: options.checking } : {}),
    baseUrl: options.baseUrl,
    sessionId: options.sessionId,
    finalizationId: options.finalizationId,
    expectedImageId: options.expectedImageId,
    expectedTerminalVerificationStatus: options.expectedTerminalVerificationStatus,
    authHeaders: options.authHeaders,
  });
  requireIndependentVerificationResourceImageId(acceptance.resource, options.expectedImageId, 'fresh verifier result');
  const freshStatus = acceptance.resource.verifierResult.status;
  if (freshStatus !== options.expectedTerminalVerificationStatus) {
    throw new SmokeCheckError(
      `Fresh verifier result status mismatch: expected ${options.expectedTerminalVerificationStatus}, received ${freshStatus}.`,
    );
  }
  options.checking?.('Local cast evidence verification');
  const verificationChecks = mergeLocallyVerifiedCastChecks(acceptance.resource, options.localVote);
  const verifiedData = projectAcceptedVerificationData(acceptance, verificationChecks);
  const completedResult = {
    ...result,
    data: {
      ...result.data,
      ...verifiedData,
      verificationChecks,
    },
  };
  const expectedVerdict = resolveGatedSmokeScenarioExpectation(options.scenario).overallVerdict;
  if (expectedVerdict !== options.expectedOverallVerdict) {
    throw new SmokeCheckError(`Gated smoke scenario ${options.scenario} has a mismatched expected overall verdict.`);
  }
  assertGatedSmokeScenarioSemantics(completedResult.data, options.scenario);
  return completedResult;
}

function lowercaseResponseHeader(headers: Headers, name: string): string {
  return headers.get(name)?.toLowerCase() ?? '';
}

function isCloudFrontGateDenial(response: Response): boolean {
  if (response.status !== 401 && response.status !== 403) {
    return false;
  }

  const server = lowercaseResponseHeader(response.headers, 'server');
  const via = lowercaseResponseHeader(response.headers, 'via');
  const xCache = lowercaseResponseHeader(response.headers, 'x-cache');
  const poweredBy = lowercaseResponseHeader(response.headers, 'x-amz-cf-pop');
  return (
    server.includes('cloudfront') || via.includes('cloudfront') || xCache.includes('cloudfront') || poweredBy.length > 0
  );
}

export async function expectCloudFrontGateRejected(label: string, url: string, init: RequestInit = {}): Promise<void> {
  const response = await fetch(url, { redirect: 'manual', ...init });
  if (!isCloudFrontGateDenial(response)) {
    throw new Error(
      `${label} returned ${response.status}; expected a CloudFront signed-cookie gate denial with CloudFront response headers.`,
    );
  }
  console.log(`[develop-gated-smoke] ${label}: CloudFront gate rejected with ${response.status}`);
}

export async function expectJsonErrorCodeRejected(
  label: string,
  url: string,
  expectedErrorCode: ErrorCode,
  init: RequestInit = {},
  expectedStatus?: number,
): Promise<void> {
  const response = await fetch(url, { redirect: 'manual', ...init });
  const actualErrorCode = await parseErrorCode(response);
  if (
    (expectedStatus !== undefined && response.status !== expectedStatus) ||
    (response.status >= 200 && response.status < 300) ||
    actualErrorCode !== expectedErrorCode
  ) {
    throw new SmokeCheckError(
      `${label} returned ${response.status} with error ${describeApiErrorCode(actualErrorCode)}; expected JSON error ${expectedErrorCode} and HTTP ${expectedStatus ?? 'non-2xx'}.`,
    );
  }
  console.log(`[develop-gated-smoke] ${label}: rejected with ${expectedErrorCode}`);
}

export async function runNegativeGateChecks(baseUrl: string): Promise<void> {
  await expectCloudFrontGateRejected('unauthenticated GET /', `${baseUrl}/`);
  await expectCloudFrontGateRejected('unauthenticated POST /api/sessions', `${baseUrl}/api/sessions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{}',
  });
  const verificationPath = buildApiRouteUrl(API_ROUTES.verification, {
    params: { sessionId: 'gate-probe', finalizationId: 'gate-probe' },
  });
  await expectCloudFrontGateRejected(
    `unauthenticated GET ${verificationPath}`,
    new URL(verificationPath, baseUrl).toString(),
  );
}

export async function runWrongCapabilityCheck(baseUrl: string, headers: Record<string, string>): Promise<void> {
  const helper = new CLITestHelpers(baseUrl, headers);
  const sessionId = await helper.createSession();
  await expectJsonErrorCodeRejected(
    'wrong capability GET /api/sessions/:sessionId/progress',
    `${baseUrl}/api/sessions/${encodeURIComponent(sessionId)}/progress`,
    ErrorCode.SESSION_CAPABILITY_INVALID,
    {
      method: 'GET',
      headers: {
        ...headers,
        [SESSION_CAPABILITY_HEADER]: 'wrong-capability-token',
      },
    },
  );
}

function maySkipDirectOriginCheck(baseUrl: string): boolean {
  return process.env['STARK_BALLOT_ALLOW_LOCAL_GATED_SMOKE'] === '1' && isLocalHostname(new URL(baseUrl).hostname);
}

export async function runDirectOriginCheck(headers: Record<string, string>, baseUrl: string): Promise<void> {
  const directOrigin = process.env['STARK_BALLOT_DIRECT_API_ORIGIN']?.trim();
  if (!directOrigin) {
    if (maySkipDirectOriginCheck(baseUrl)) {
      console.log(
        '[develop-gated-smoke] STARK_BALLOT_DIRECT_API_ORIGIN unset; skipping direct-origin rejection probe in explicit local non-acceptance mode.',
      );
      return;
    }
    throw new Error(
      'STARK_BALLOT_DIRECT_API_ORIGIN must be set for develop gated smoke acceptance. Set STARK_BALLOT_ALLOW_LOCAL_GATED_SMOKE=1 only for local non-acceptance runs.',
    );
  }
  const directUrl = new URL(directOrigin);
  if (directUrl.protocol !== 'https:' || directUrl.pathname !== '/live' || directUrl.search || directUrl.hash) {
    throw new Error('STARK_BALLOT_DIRECT_API_ORIGIN must identify the HTTPS REST /live stage');
  }
  const origin = `${directUrl.origin}/live`;
  await expectJsonErrorCodeRejected(
    'direct-origin POST /api/sessions',
    `${origin}/api/sessions`,
    ErrorCode.SAME_ORIGIN_REQUIRED,
    {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: '{}',
    },
  );
}

export async function runGatedOwnerFlow(
  baseUrl: string,
  headers: Record<string, string>,
  expectedImageId: string,
  scenario: GatedSmokeScenario,
  checking?: (name: string) => void,
): Promise<FinalizeWithScenariosResult> {
  const proof = resolveRuntimeProfile({ RUNTIME_PROFILE: 'local-proof-production' }).proof;
  const helper = new CLITestHelpers(baseUrl, headers, proof);
  checking?.('session creation');
  const sessionId = await helper.createSession();
  checking?.('vote submission');
  const localVote = await helper.submitVote(sessionId, 'A');
  checking?.('bot vote progress');
  await helper.generateBotVotes(sessionId);
  checking?.('finalization');
  const finalized = await helper.finalizeWithScenarios(sessionId, scenario);
  const finalizationId = finalized.meta?.finalizationId;
  if (!finalizationId) throw new SmokeCheckError('Finalization authority missing.');
  const expected = resolveGatedSmokeScenarioExpectation(scenario);
  checking?.('Durable verification acceptance');
  return completeFinalizedVerificationAcceptance(finalized, {
    ...(checking ? { checking } : {}),
    baseUrl,
    sessionId,
    finalizationId,
    expectedImageId,
    scenario,
    localVote,
    authHeaders: helper.getPathSessionAuthHeaders(),
    expectedTerminalVerificationStatus: expected.terminalVerificationStatus,
    expectedOverallVerdict: expected.overallVerdict,
  });
}

async function main(): Promise<void> {
  const baseUrl = resolveBaseUrl();
  const headers = operatorHeaders();
  const expectedImageId = resolveGatedSmokeExpectedImageId();
  process.env['CLI_FINALIZE_TIMEOUT_MS'] ??= '2700000';
  await runNegativeGateChecks(baseUrl);
  await runWrongCapabilityCheck(baseUrl, headers);
  await runDirectOriginCheck(headers, baseUrl);
  if (!maySkipDirectOriginCheck(baseUrl)) {
    const probes = await probeGatewayValidation(baseUrl, headers);
    console.log(
      '[develop-gated-smoke] Gateway probes (access-log correlation still required):',
      JSON.stringify(probes),
    );
  }
  const scenarios = resolveGatedSmokeScenarios();
  for (const scenario of scenarios) await runGatedOwnerFlow(baseUrl, headers, expectedImageId, scenario);
  console.log(
    `[develop-gated-smoke] Remote scenario checks passed (${scenarios.join(', ')}); Gateway access-log correlation still required.`,
  );
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().catch(() => {
    console.error('[develop-gated-smoke] Acceptance failed; no complete live acceptance claimed.');
    process.exitCode = 1;
  });
}
