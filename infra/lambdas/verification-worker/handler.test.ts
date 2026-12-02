import {
  createReceiptJournalMismatch,
  hasNativeVerifier,
  nativeVerifierPath,
} from '@stark-ballot/test-support/testing/receipt-journal-fixture';
import { createTestJournal } from '@stark-ballot/test-support/testing/test-helpers';
import { resolveExpectedImageId } from '@stark-ballot/verification/image-id';
import { loadPublicImageIdMapping } from '@stark-ballot/node-adapters/image-id-mapping';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import * as yazl from 'yazl';
import { handler } from './handler';
import { targetRuntimeProfileEnv } from '@stark-ballot/runtime-config/env/test-support/runtimeProfileFixtures';
import { REPLACED_RUNTIME_SELECTOR_NAMES } from '@stark-ballot/runtime-config/env/runtimeProfile';

vi.mock('@stark-ballot/aws-adapters/config/awsRuntimeConfigReferenceResolver', () => ({
  ensureAwsRuntimeConfigReferencesLoaded: vi.fn(),
}));

vi.mock('@stark-ballot/runtime-config/env/validate', () => ({
  validateEnv: vi.fn(),
}));

vi.mock('@stark-ballot/runtime-config/env/observability', () => ({
  validateTargetObservabilityEnv: vi.fn(),
}));

vi.mock('@stark-ballot/aws-adapters/aws/s3-download', () => ({
  downloadFromS3: vi.fn(),
}));

vi.mock('@stark-ballot/node-adapters/verifier-service-client', () => ({
  verifyBundleJournal: vi.fn(),
}));

vi.mock('@stark-ballot/aws-adapters/aws/s3-upload', () => ({
  uploadFileToS3: vi.fn(({ filePath }: { filePath: string }) =>
    Promise.resolve({
      bucket: 'test-bucket',
      key: `uploads/${path.basename(filePath)}`,
      uploadedAtMs: Date.parse('2025-01-01T00:00:00.000Z'),
      success: true,
    }),
  ),
}));

const storeMocks = vi.hoisted(() => ({
  getCurrentFinalizationRecord: vi.fn(),
  getVerificationResultRecord: vi.fn(),
  recordAwsVerificationDeliveryMetadata: vi.fn(),
  completeVerificationResult: vi.fn(),
}));

vi.mock('@stark-ballot/aws-adapters/store/storeInstance', () => ({
  getGlobalStore: vi.fn(() => storeMocks),
}));

import { downloadFromS3 } from '@stark-ballot/aws-adapters/aws/s3-download';
import { verifyBundleJournal } from '@stark-ballot/node-adapters/verifier-service-client';
import { uploadFileToS3 } from '@stark-ballot/aws-adapters/aws/s3-upload';
import { logger } from '@stark-ballot/diagnostics/logger';
import { hashKeyPrefixForLogging, hashSessionIdForLogging } from '@stark-ballot/diagnostics/logging';

const mappedImageId = await resolveExpectedImageId(loadPublicImageIdMapping);
const resolverModule = await import('@stark-ballot/aws-adapters/config/awsRuntimeConfigReferenceResolver');

const committedJournal = createTestJournal({ totalExpected: 5, validVotes: 5 });

function setCommittedFinalization(sessionId: string, finalizationId: string, journal = committedJournal) {
  storeMocks.getCurrentFinalizationRecord.mockResolvedValue({
    sessionId,
    finalizationId,
    state: { status: 'succeeded', finalizationId },
    finalizationResult: { finalizationId, journal },
  });
}

async function buildZipBuffer(entries: Record<string, unknown>): Promise<Buffer> {
  return await new Promise((resolve, reject) => {
    const zipfile = new yazl.ZipFile();
    const chunks: Buffer[] = [];

    for (const [fileName, content] of Object.entries(entries)) {
      zipfile.addBuffer(Buffer.from(JSON.stringify(content), 'utf8'), fileName, {
        mtime: new Date(0),
        compress: false,
      });
    }

    zipfile.outputStream.on('data', (chunk: Buffer | Uint8Array | string) => {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    });
    zipfile.outputStream.on('error', reject);
    zipfile.outputStream.on('end', () => resolve(Buffer.concat(chunks)));
    zipfile.on('error', reject);
    zipfile.end();
  });
}

function errorWithIdentity(name: string, privateMessage: string): Error {
  const error = new Error(privateMessage);
  error.name = name;
  return error;
}

describe('target verification-worker handler', () => {
  const originalEnv = { ...process.env };
  let loggerErrorSpy: MockInstance<typeof logger.error>;
  let loggerInfoSpy: MockInstance<typeof logger.info>;
  let loggerWarnSpy: MockInstance<typeof logger.warn>;

  function configureTargetRuntimeEnv(): void {
    Object.assign(process.env, targetRuntimeProfileEnv());
    for (const name of REPLACED_RUNTIME_SELECTOR_NAMES) {
      delete process.env[name];
    }
    for (const name of [
      'SESSION_CAPABILITY_SECRET',
      'VOTE_SECRET_ENCRYPTION_KEY',
      'SESSION_CAPABILITY_TTL_SECONDS',
      'TURNSTILE_SECRET_KEY',
      'FINALIZE_CALLBACK_SECRET',
    ]) {
      delete process.env[name];
    }
    process.env['LOG_FORMAT'] = 'json';
    process.env['DEPLOYMENT_ID'] = `dep_${'1'.repeat(32)}`;
    process.env['APP_SOURCE_SHA'] = '2'.repeat(40);
    process.env['DEPLOY_MODE'] = 'normal';
    delete process.env['EXPECTED_ORIGIN_VERIFY_HEADER'];
    delete process.env['LOG_IP_HASH_SALT'];
  }

  beforeEach(() => {
    vi.clearAllMocks();
    storeMocks.getCurrentFinalizationRecord.mockResolvedValue(null);
    storeMocks.getVerificationResultRecord.mockResolvedValue(null);
    storeMocks.recordAwsVerificationDeliveryMetadata.mockResolvedValue(undefined);
    storeMocks.completeVerificationResult.mockResolvedValue(undefined);
    loggerErrorSpy = vi.spyOn(logger, 'error').mockImplementation(() => {});
    loggerInfoSpy = vi.spyOn(logger, 'info').mockImplementation(() => {});
    loggerWarnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    configureTargetRuntimeEnv();
  });

  afterEach(() => {
    for (const key of Object.keys(process.env)) {
      if (!(key in originalEnv)) {
        delete process.env[key];
      }
    }
    Object.assign(process.env, originalEnv);
    loggerErrorSpy.mockRestore();
    loggerInfoSpy.mockRestore();
    loggerWarnSpy.mockRestore();
  });

  it('rejects a work item whose ImageID differs from the deployed mapping', async () => {
    const sessionId = '550e8400-e29b-41d4-a716-446655440000';
    const finalizationId = 'exec-async';
    setCommittedFinalization(sessionId, finalizationId);
    const response = await handler({
      mode: 's3_bundle',
      sessionId,
      finalizationId,
      bundleKey: `sessions/${sessionId}/${finalizationId}/bundle.zip`,
      expectedImageId: `0x${'f'.repeat(64)}`,
    });
    expect(response).toMatchObject({ status: 'error', details: 'Expected ImageID differs from the deployed mapping' });
    expect(downloadFromS3).not.toHaveBeenCalled();
    expect(verifyBundleJournal).not.toHaveBeenCalled();
  });

  it('verifies and re-uploads Docker-shaped async bundles without metadata.json', async () => {
    const sessionId = '550e8400-e29b-41d4-a716-446655440000';
    const finalizationId = 'exec-async';
    setCommittedFinalization(sessionId, finalizationId);
    const workDir = path.join('/tmp', 'verifier-work');
    const bundleKey = `sessions/${sessionId}/${finalizationId}/bundle.zip`;

    vi.mocked(downloadFromS3).mockResolvedValue(
      await buildZipBuffer({
        'public-input.json': { schema: 'stark-ballot.public_input', version: '1.0', votes: [] },
        'election-manifest.json': { electionId: 'election-1' },
        'close-statement.json': { treeSize: 1 },
        'receipt.json': { receipt: true },
        'journal.json': { journal: true },
      }),
    );
    vi.mocked(verifyBundleJournal).mockImplementation(async ({ bundlePath, reportPath }) => {
      const report = {
        status: 'success' as const,
        verifier_version: 'test',
        verified_at: '2026-06-12T00:00:00.000Z',
        duration_ms: 1,
        expected_image_id: mappedImageId,
        receipt_image_id: mappedImageId,
        bundle_path: bundlePath,
        receipt_path: path.join(bundlePath, 'receipt.json'),
        dev_mode_receipt: false as const,
      };
      await fs.writeFile(reportPath, JSON.stringify(report), 'utf-8');
      return {
        status: 'success',
        bundlePath,
        reportPath,
        report,
        diagnostics: {
          stderrCategory: 'truncated',
          stderrBytes: 4096,
          stderrTruncated: true,
        },
      };
    });

    const response = await handler({
      mode: 's3_bundle',
      sessionId,
      finalizationId,
      bundleKey,
      expectedImageId: mappedImageId,
      options: {
        uploadToS3: true,
      },
    });

    expect(response).toEqual(
      expect.objectContaining({
        status: 'success',
        sessionId,
        finalizationId,
        verifierStatus: 'success',
      }),
    );
    if (response.status === 'success') {
      expect(response.s3).toEqual({
        bundleKey: 'uploads/bundle.zip',
        reportKey: 'uploads/verification.json',
        uploadedAtMs: Date.parse('2025-01-01T00:00:00.000Z'),
      });
      expect(response.s3).not.toHaveProperty('bundleUrl');
      expect(response.s3).not.toHaveProperty('expiresAt');
    }
    expect(verifyBundleJournal).toHaveBeenCalledWith(
      expect.objectContaining({
        expectedJournal: committedJournal,
        bundlePath: path.join(workDir, sessionId, finalizationId),
        reportPath: path.join(workDir, sessionId, finalizationId, 'verification.json'),
      }),
    );
    expect(loggerInfoSpy).toHaveBeenCalledWith('[VerificationWorker] verifier-service diagnostics', {
      event: 'verifier_service_diagnostic',
      session_id_hash: hashSessionIdForLogging(sessionId),
      finalization_id: finalizationId,
      stderr_category: 'truncated',
      stderr_bytes: 4096,
      stderr_truncated: true,
    });
    expect(JSON.stringify(loggerInfoSpy.mock.calls)).not.toContain('stderr output');
    expect(JSON.stringify(response)).not.toContain('stderr');
    const uploadedFiles = vi
      .mocked(uploadFileToS3)
      .mock.calls.map((call) => path.basename(call[0].filePath))
      .sort();
    expect(uploadedFiles).toEqual(['bundle.zip', 'verification.json']);
  });

  it.each(['input.json', 'verification.json', 'included-bitmap.json', 'seen-bitmap.json'])(
    'rejects an incoming async bundle containing never-public member %s before verifier or upload',
    async (privateMember) => {
      const sessionId = '550e8400-e29b-41d4-a716-446655440000';
      const finalizationId = `exec-private-${privateMember.replace('.json', '')}`;
      setCommittedFinalization(sessionId, finalizationId);
      const bundleKey = `sessions/${sessionId}/${finalizationId}/bundle.zip`;
      vi.mocked(downloadFromS3).mockResolvedValue(
        await buildZipBuffer({
          'public-input.json': {},
          'election-manifest.json': {},
          'close-statement.json': {},
          'receipt.json': {},
          'journal.json': {},
          [privateMember]: { private: true },
        }),
      );

      const response = await handler({
        mode: 's3_bundle',
        sessionId,
        finalizationId,
        bundleKey,
        expectedImageId: mappedImageId,
      });

      expect(response).toEqual({
        status: 'error',
        message: 'verifier-service execution failed',
        details: 'Verifier service execution failed',
      });
      expect(verifyBundleJournal).not.toHaveBeenCalled();
      expect(uploadFileToS3).not.toHaveBeenCalled();
      expect(loggerErrorSpy).toHaveBeenCalledWith(
        '[VerificationWorker] Verifier service execution failed',
        expect.objectContaining({ failure_category: 'corrupt_bundle' }),
        expect.anything(),
      );
    },
  );

  it.each(['metadata.json', 'sth.json', 'consistency-proof.json', 'failure-marker.json'])(
    'rejects incoming async mode-inconsistent or unknown member %s',
    async (member) => {
      const sessionId = '550e8400-e29b-41d4-a716-446655440000';
      const finalizationId = `exec-invalid-${member.replace('.json', '')}`;
      setCommittedFinalization(sessionId, finalizationId);
      const bundleKey = `sessions/${sessionId}/${finalizationId}/bundle.zip`;
      vi.mocked(downloadFromS3).mockResolvedValue(
        await buildZipBuffer({
          'public-input.json': {},
          'election-manifest.json': {},
          'close-statement.json': {},
          'receipt.json': {},
          'journal.json': {},
          [member]: {},
        }),
      );

      const response = await handler({
        mode: 's3_bundle',
        sessionId,
        finalizationId,
        bundleKey,
        expectedImageId: mappedImageId,
      });

      expect(response.status).toBe('error');
      expect(verifyBundleJournal).not.toHaveBeenCalled();
      expect(uploadFileToS3).not.toHaveBeenCalled();
    },
  );

  it('fails closed when the selected runtime profile changes before S3 or verifier work', async () => {
    process.env['RUNTIME_PROFILE'] = 'local-proof-development';

    await expect(
      handler({
        mode: 's3_bundle',
        sessionId: '550e8400-e29b-41d4-a716-446655440000',
        finalizationId: 'exec-async',
        bundleKey: 'sessions/550e8400-e29b-41d4-a716-446655440000/exec-async/bundle.zip',
        expectedImageId: mappedImageId,
      }),
    ).rejects.toThrow('Runtime configuration validation failed');

    expect(downloadFromS3).not.toHaveBeenCalled();
    expect(verifyBundleJournal).not.toHaveBeenCalled();
    expect(uploadFileToS3).not.toHaveBeenCalled();
    expect(loggerErrorSpy).toHaveBeenCalledWith('Runtime configuration is invalid', {
      event: 'config_invalid',
      invalid_names: ['RUNTIME_PROFILE'],
    });
  });

  it('emits runtime reference names only when cold-start resolution fails', async () => {
    const secretValue = 'never-log-this-resolved-secret';
    const resolutionError = new Error(`resolution failed: ${secretValue}`);
    vi.mocked(resolverModule.ensureAwsRuntimeConfigReferencesLoaded).mockImplementationOnce(
      async (_entrypoint, options) => {
        options.invalidNameCollector?.add('EXPECTED_ORIGIN_VERIFY_HEADER_REF');
        await Promise.reject(resolutionError);
      },
    );

    await expect(handler({ Records: [] })).rejects.toMatchObject({
      name: 'RuntimeConfigValidationError',
      message: 'Runtime configuration validation failed',
      invalidNames: ['EXPECTED_ORIGIN_VERIFY_HEADER_REF'],
    });

    expect(loggerErrorSpy).toHaveBeenCalledWith('Runtime configuration is invalid', {
      event: 'config_invalid',
      invalid_names: ['EXPECTED_ORIGIN_VERIFY_HEADER_REF'],
    });
    expect(JSON.stringify(loggerErrorSpy.mock.calls)).not.toContain(secretValue);
    expect(downloadFromS3).not.toHaveBeenCalled();
    expect(verifyBundleJournal).not.toHaveBeenCalled();
  });

  it('rejects caller-supplied workDir in target runtime before S3 or verifier work', async () => {
    const response = await handler({
      mode: 's3_bundle',
      sessionId: '550e8400-e29b-41d4-a716-446655440000',
      finalizationId: 'exec-async',
      bundleKey: 'sessions/550e8400-e29b-41d4-a716-446655440000/exec-async/bundle.zip',
      expectedImageId: mappedImageId,
      options: {
        uploadToS3: true,
        workDir: path.join(process.cwd(), '.test-target-verification-worker'),
      },
    });

    expect(response).toEqual({
      status: 'error',
      message: 'Invalid verifier invocation payload',
      details: 'workDir is not allowed by the target AWS runtime profile',
    });
    expect(downloadFromS3).not.toHaveBeenCalled();
    expect(verifyBundleJournal).not.toHaveBeenCalled();
    expect(uploadFileToS3).not.toHaveBeenCalled();
  });

  it('rejects disabled S3 upload in target runtime before S3 or verifier work', async () => {
    const response = await handler({
      mode: 's3_bundle',
      sessionId: '550e8400-e29b-41d4-a716-446655440000',
      finalizationId: 'exec-async',
      bundleKey: 'sessions/550e8400-e29b-41d4-a716-446655440000/exec-async/bundle.zip',
      expectedImageId: mappedImageId,
      options: {
        uploadToS3: false,
      },
    });

    expect(response).toEqual({
      status: 'error',
      message: 'Invalid verifier invocation payload',
      details: 'uploadToS3=false is not allowed by the target AWS runtime profile',
    });
    expect(downloadFromS3).not.toHaveBeenCalled();
    expect(verifyBundleJournal).not.toHaveBeenCalled();
    expect(uploadFileToS3).not.toHaveBeenCalled();
  });

  it('rejects foreign bundle keys before S3 or verifier work', async () => {
    const sessionId = '550e8400-e29b-41d4-a716-446655440000';
    const finalizationId = 'exec-async';
    setCommittedFinalization(sessionId, finalizationId);

    const response = await handler({
      mode: 's3_bundle',
      sessionId,
      finalizationId,
      bundleKey: `sessions/550e8400-e29b-41d4-a716-446655440999/${finalizationId}/bundle.zip`,
      expectedImageId: mappedImageId,
      options: {
        uploadToS3: true,
      },
    });

    expect(response.status).toBe('error');
    expect(downloadFromS3).not.toHaveBeenCalled();
    expect(verifyBundleJournal).not.toHaveBeenCalled();
    expect(uploadFileToS3).not.toHaveBeenCalled();
  });

  it.each(['bad/segment-123', 'bad.segment-123', 'https://example.invalid/execution'])(
    'rejects unsafe execution id %s before S3 or verifier work',
    async (finalizationId) => {
      const response = await handler({
        mode: 's3_bundle',
        sessionId: '550e8400-e29b-41d4-a716-446655440000',
        finalizationId,
        bundleKey: `sessions/550e8400-e29b-41d4-a716-446655440000/${finalizationId}/bundle.zip`,
        expectedImageId: mappedImageId,
        options: {
          uploadToS3: true,
        },
      });

      expect(response).toEqual({
        status: 'error',
        message: 'Invalid verifier invocation payload',
        details: 'Invalid verifier invocation payload',
      });
      expect(downloadFromS3).not.toHaveBeenCalled();
      expect(verifyBundleJournal).not.toHaveBeenCalled();
      expect(uploadFileToS3).not.toHaveBeenCalled();
    },
  );

  it('keeps verifier stderr, paths, and S3 keys out of runner error details', async () => {
    const sessionId = '550e8400-e29b-41d4-a716-446655440000';
    const finalizationId = 'exec-verifier-failure';
    setCommittedFinalization(sessionId, finalizationId);
    const bundleKey = `sessions/${sessionId}/${finalizationId}/bundle.zip`;
    const leakedPath = `/tmp/verifier-work/${sessionId}/${finalizationId}/verification.json`;
    const leakedError = `verifier stderr: failed at ${leakedPath} while reading s3://${bundleKey}`;

    vi.mocked(downloadFromS3).mockResolvedValue(
      await buildZipBuffer({
        'public-input.json': { schema: 'stark-ballot.public_input', version: '1.0', votes: [] },
        'election-manifest.json': { electionId: 'election-1' },
        'close-statement.json': { treeSize: 1 },
        'receipt.json': { receipt: true },
        'journal.json': { journal: true },
      }),
    );
    vi.mocked(verifyBundleJournal).mockRejectedValue(new Error(leakedError));

    const response = await handler({
      mode: 's3_bundle',
      sessionId,
      finalizationId,
      bundleKey,
      expectedImageId: mappedImageId,
      options: {
        uploadToS3: true,
      },
    });

    expect(response.status).toBe('error');
    if (response.status !== 'error') {
      throw new Error('expected verification worker error response');
    }
    expect(response.message).toBe('verifier-service execution failed');
    expect(response.details).toBe('Verifier service execution failed');
    expect(JSON.stringify(response)).not.toContain(leakedPath);
    expect(JSON.stringify(response)).not.toContain(bundleKey);
    expect(JSON.stringify(response)).not.toContain('verifier stderr');
    expect(uploadFileToS3).not.toHaveBeenCalled();
    expect(loggerErrorSpy).toHaveBeenCalledWith(
      '[VerificationWorker] Verifier service execution failed',
      expect.objectContaining({
        session_id_hash: hashSessionIdForLogging(sessionId),
        finalizationId,
        bundle_key_prefix: hashKeyPrefixForLogging(bundleKey),
        failure_category: 'verifier_crash',
      }),
      expect.objectContaining({
        name: 'VerificationInfrastructureError',
        message: 'Verification infrastructure stage failed',
        failureCategory: 'verifier_crash',
      }),
    );
    expect(JSON.stringify(loggerErrorSpy.mock.calls)).not.toContain(leakedError);
    expect(JSON.stringify(loggerErrorSpy.mock.calls)).not.toContain(leakedPath);
    expect(JSON.stringify(loggerErrorSpy.mock.calls)).not.toContain(bundleKey);
    expect(loggerInfoSpy).toHaveBeenCalledWith('[VerificationWorker] verifier-service diagnostics', {
      event: 'verifier_service_diagnostic',
      session_id_hash: hashSessionIdForLogging(sessionId),
      finalization_id: finalizationId,
      stderr_category: 'none',
      stderr_bytes: 0,
      stderr_truncated: false,
    });
  });

  it('emits only closed verifier diagnostics carried by a failed invocation', async () => {
    const sessionId = '550e8400-e29b-41d4-a716-446655440000';
    const finalizationId = 'exec-bounded-verifier-failure';
    setCommittedFinalization(sessionId, finalizationId);
    const bundleKey = `sessions/${sessionId}/${finalizationId}/bundle.zip`;
    const privateStderr = 's3://private-bucket/raw-session/input.json private receipt bytes';

    vi.mocked(downloadFromS3).mockResolvedValue(
      await buildZipBuffer({
        'public-input.json': { schema: 'stark-ballot.public_input', version: '1.0', votes: [] },
        'election-manifest.json': { electionId: 'election-1' },
        'close-statement.json': { treeSize: 1 },
        'receipt.json': { receipt: true },
        'journal.json': { journal: true },
      }),
    );
    vi.mocked(verifyBundleJournal).mockRejectedValue(
      Object.assign(new Error(privateStderr), {
        diagnostics: {
          stderrCategory: 'truncated',
          stderrBytes: 4096,
          stderrTruncated: true,
        },
      }),
    );

    const response = await handler({
      mode: 's3_bundle',
      sessionId,
      finalizationId,
      bundleKey,
      expectedImageId: mappedImageId,
      options: { uploadToS3: true },
    });

    expect(response.status).toBe('error');
    expect(loggerInfoSpy).toHaveBeenCalledWith('[VerificationWorker] verifier-service diagnostics', {
      event: 'verifier_service_diagnostic',
      session_id_hash: hashSessionIdForLogging(sessionId),
      finalization_id: finalizationId,
      stderr_category: 'truncated',
      stderr_bytes: 4096,
      stderr_truncated: true,
    });
    expect(JSON.stringify(loggerInfoSpy.mock.calls)).not.toContain(privateStderr);
    expect(JSON.stringify(response)).not.toContain(privateStderr);
  });

  it('processes SQS verification work and persists completed verification state', async () => {
    const sessionId = '550e8400-e29b-41d4-a716-446655440000';
    const finalizationId = 'exec-sqs-verification';
    setCommittedFinalization(sessionId, finalizationId);
    const bundleKey = `sessions/${sessionId}/${finalizationId}/bundle.zip`;

    vi.mocked(downloadFromS3).mockResolvedValue(
      await buildZipBuffer({
        'public-input.json': { schema: 'stark-ballot.public_input', version: '1.0', votes: [] },
        'election-manifest.json': { electionId: 'election-1' },
        'close-statement.json': { treeSize: 1 },
        'receipt.json': { receipt: true },
        'journal.json': { journal: true },
      }),
    );
    vi.mocked(verifyBundleJournal).mockImplementation(async ({ bundlePath, reportPath }) => {
      const report = {
        status: 'success' as const,
        verifier_version: 'test',
        verified_at: '2026-06-12T00:00:00.000Z',
        duration_ms: 1,
        expected_image_id: mappedImageId,
        receipt_image_id: mappedImageId,
        dev_mode_receipt: false as const,
      };
      await fs.writeFile(reportPath, JSON.stringify(report), 'utf-8');
      return {
        status: 'success',
        bundlePath,
        reportPath,
        report,
      };
    });

    const response = await handler({
      Records: [
        {
          messageId: 'message-1',
          body: JSON.stringify({
            recordType: 'verification-work',
            sessionId,
            finalizationId,
            queuedAtMs: 1_700_000_000_000,
            bundleKey,
            expectedImageId: mappedImageId,
          }),
        },
      ],
    });

    expect(response).toEqual({ batchItemFailures: [] });
    expect(storeMocks.recordAwsVerificationDeliveryMetadata).toHaveBeenCalledWith(sessionId, finalizationId, {
      s3BundleKey: 'uploads/bundle.zip',
      s3ReportKey: 'uploads/verification.json',
      s3UploadedAtMs: Date.parse('2025-01-01T00:00:00.000Z'),
    });
    const [, completedFinalizationId, completedPayload] = storeMocks.completeVerificationResult.mock.calls[0] as [
      string,
      string,
      {
        status: string;
        report?: {
          status?: string;
        };
      },
    ];
    expect(completedFinalizationId).toBe(finalizationId);
    expect(completedPayload.status).toBe('success');
    expect(completedPayload).toHaveProperty('failureCategory', 'none');
    expect(completedPayload.report?.status).toBe('success');
    expect(loggerWarnSpy).not.toHaveBeenCalledWith(expect.stringContaining('bitmap'), expect.anything());
  });

  it('fails closed when target runtime cannot access an optional private sidecar unexpectedly', async () => {
    const sessionId = '550e8400-e29b-41d4-a716-446655440000';
    const finalizationId = 'exec-sidecar-access';
    setCommittedFinalization(sessionId, finalizationId);
    const bundleKey = `sessions/${sessionId}/${finalizationId}/bundle.zip`;

    vi.mocked(downloadFromS3).mockResolvedValue(
      await buildZipBuffer({
        'public-input.json': { schema: 'stark-ballot.public_input', version: '1.0', votes: [] },
        'election-manifest.json': { electionId: 'election-1' },
        'close-statement.json': { treeSize: 1 },
        'receipt.json': { receipt: true },
        'journal.json': { journal: true },
      }),
    );
    vi.mocked(verifyBundleJournal).mockImplementation(async ({ bundlePath, reportPath }) => {
      const report = {
        status: 'success' as const,
        verifier_version: 'test',
        verified_at: '2026-06-12T00:00:00.000Z',
        duration_ms: 1,
        expected_image_id: mappedImageId,
        receipt_image_id: mappedImageId,
        dev_mode_receipt: false as const,
      };
      await fs.writeFile(reportPath, JSON.stringify(report), 'utf-8');
      return { status: 'success', bundlePath, reportPath, report };
    });
    const realAccess = fs.access.bind(fs);
    const accessSpy = vi.spyOn(fs, 'access').mockImplementation(async (filePath) => {
      if (path.basename(String(filePath)) === 'included-bitmap.json') {
        throw Object.assign(new Error('permission denied'), { code: 'EACCES' });
      }
      return await realAccess(filePath);
    });

    try {
      const response = await handler({
        mode: 's3_bundle',
        sessionId,
        finalizationId,
        bundleKey,
        expectedImageId: mappedImageId,
      });

      expect(response.status).toBe('error');
      expect(loggerWarnSpy).toHaveBeenCalledWith('[Bundle] Included bitmap access failed:', 'permission denied');
    } finally {
      accessSpy.mockRestore();
    }
  });

  it('deduplicates repeated SQS work for the same finalization within one batch', async () => {
    const sessionId = '550e8400-e29b-41d4-a716-446655440000';
    const finalizationId = 'exec-sqs-duplicate';
    setCommittedFinalization(sessionId, finalizationId);
    const bundleKey = `sessions/${sessionId}/${finalizationId}/bundle.zip`;
    const body = JSON.stringify({
      recordType: 'verification-work',
      sessionId,
      finalizationId,
      queuedAtMs: 1_700_000_000_000,
      bundleKey,
      expectedImageId: mappedImageId,
    });

    vi.mocked(downloadFromS3).mockResolvedValue(
      await buildZipBuffer({
        'public-input.json': { schema: 'stark-ballot.public_input', version: '1.0', votes: [] },
        'election-manifest.json': { electionId: 'election-1' },
        'close-statement.json': { treeSize: 1 },
        'receipt.json': { receipt: true },
        'journal.json': { journal: true },
      }),
    );
    vi.mocked(verifyBundleJournal).mockImplementation(async ({ bundlePath, reportPath }) => {
      const report = {
        status: 'success' as const,
        verifier_version: 'test',
        verified_at: '2026-06-12T00:00:00.000Z',
        duration_ms: 1,
        expected_image_id: mappedImageId,
        receipt_image_id: mappedImageId,
        dev_mode_receipt: false as const,
      };
      await fs.writeFile(reportPath, JSON.stringify(report), 'utf-8');
      return {
        status: 'success',
        bundlePath,
        reportPath,
        report,
      };
    });

    const response = await handler({
      Records: [
        { messageId: 'message-1', body },
        { messageId: 'message-2', body },
      ],
    });

    expect(response).toEqual({ batchItemFailures: [] });
    expect(downloadFromS3).toHaveBeenCalledTimes(1);
    expect(verifyBundleJournal).toHaveBeenCalledTimes(1);
    expect(storeMocks.completeVerificationResult).toHaveBeenCalledTimes(1);
  });

  it('skips post-completion SQS redelivery without rerunning the verifier', async () => {
    const sessionId = '550e8400-e29b-41d4-a716-446655440000';
    const finalizationId = 'exec-sqs-completed-redelivery';
    setCommittedFinalization(sessionId, finalizationId);
    const bundleKey = `sessions/${sessionId}/${finalizationId}/bundle.zip`;
    storeMocks.getVerificationResultRecord.mockResolvedValue({
      sessionId,
      finalizationId,
      verificationResult: {
        status: 'success',
        failureCategory: 'none',
      },
    });

    const response = await handler({
      Records: [
        {
          messageId: 'message-completed-redelivery',
          body: JSON.stringify({
            recordType: 'verification-work',
            sessionId,
            finalizationId,
            queuedAtMs: 1_700_000_000_000,
            bundleKey,
            expectedImageId: mappedImageId,
          }),
        },
      ],
    });

    expect(response).toEqual({ batchItemFailures: [] });
    expect(downloadFromS3).not.toHaveBeenCalled();
    expect(verifyBundleJournal).not.toHaveBeenCalled();
    expect(storeMocks.getCurrentFinalizationRecord).toHaveBeenCalledWith(sessionId);
    expect(storeMocks.getVerificationResultRecord).toHaveBeenCalledWith(sessionId, finalizationId);
    expect(storeMocks.recordAwsVerificationDeliveryMetadata).not.toHaveBeenCalled();
    expect(storeMocks.completeVerificationResult).not.toHaveBeenCalled();
  });

  it('discards work without a committed finalization on both invocation paths', async () => {
    const sessionId = '550e8400-e29b-41d4-a716-446655440000';
    const finalizationId = 'exec-missing';
    const work = {
      sessionId,
      finalizationId,
      bundleKey: `sessions/${sessionId}/${finalizationId}/bundle.zip`,
      expectedImageId: mappedImageId,
    };
    expect(await handler({ mode: 's3_bundle', ...work })).toMatchObject({
      status: 'error',
      details: 'stale_finalization',
    });
    expect(
      await handler({
        Records: [
          { messageId: 'missing', body: JSON.stringify({ recordType: 'verification-work', queuedAtMs: 1, ...work }) },
        ],
      }),
    ).toEqual({ batchItemFailures: [] });
    expect(downloadFromS3).not.toHaveBeenCalled();
    expect(storeMocks.completeVerificationResult).not.toHaveBeenCalled();
  });

  it('skips stale SQS redelivery for a superseded finalization without overwriting current state', async () => {
    const sessionId = '550e8400-e29b-41d4-a716-446655440000';
    const staleFinalizationId = 'exec-sqs-stale-redelivery';
    const currentFinalizationId = 'exec-sqs-current';
    const bundleKey = `sessions/${sessionId}/${staleFinalizationId}/bundle.zip`;
    setCommittedFinalization(sessionId, currentFinalizationId);

    const response = await handler({
      Records: [
        {
          messageId: 'message-stale-redelivery',
          body: JSON.stringify({
            recordType: 'verification-work',
            sessionId,
            finalizationId: staleFinalizationId,
            queuedAtMs: 1_700_000_000_000,
            bundleKey,
            expectedImageId: mappedImageId,
          }),
        },
      ],
    });

    expect(response).toEqual({ batchItemFailures: [] });
    expect(downloadFromS3).not.toHaveBeenCalled();
    expect(verifyBundleJournal).not.toHaveBeenCalled();
    expect(storeMocks.getCurrentFinalizationRecord).toHaveBeenCalledWith(sessionId);
    expect(storeMocks.getVerificationResultRecord).not.toHaveBeenCalled();
    expect(storeMocks.recordAwsVerificationDeliveryMetadata).not.toHaveBeenCalled();
    expect(storeMocks.completeVerificationResult).not.toHaveBeenCalled();
  });

  it.skipIf(!hasNativeVerifier)(
    'binds direct and queued verification to the stored tally and publishes the terminal failure',
    async () => {
      const sessionId = '550e8400-e29b-41d4-a716-446655440000';
      const finalizationId = 'exec-bound-journal';
      const { receipt, receiptJournal, expectedJournal } = createReceiptJournalMismatch(mappedImageId);
      storeMocks.getCurrentFinalizationRecord.mockResolvedValue({
        sessionId,
        finalizationId,
        state: { status: 'succeeded', finalizationId },
        finalizationResult: { finalizationId, journal: expectedJournal },
      });
      vi.mocked(downloadFromS3).mockResolvedValue(
        await buildZipBuffer({
          'receipt.json': receipt,
          'journal.json': receiptJournal,
          'public-input.json': {},
          'election-manifest.json': {},
          'close-statement.json': {},
        }),
      );
      const native = await vi.importActual<typeof import('@stark-ballot/node-adapters/verifier-service-client')>(
        '@stark-ballot/node-adapters/verifier-service-client',
      );
      vi.mocked(verifyBundleJournal).mockImplementation((options) =>
        native.verifyBundleJournal({ ...options, binaryPath: nativeVerifierPath }),
      );
      let reportBytes: Buffer | undefined;
      const upload = async ({ filePath }: { filePath: string }) => {
        if (path.basename(filePath) === 'verification.json') reportBytes = await fs.readFile(filePath);
        return { bucket: 'test', key: path.basename(filePath), success: true as const, uploadedAtMs: 1 };
      };
      const work = {
        sessionId,
        finalizationId,
        bundleKey: `sessions/${sessionId}/${finalizationId}/bundle.zip`,
        expectedImageId: mappedImageId,
      };
      const failedReport = {
        status: 'failed',
        dev_mode_receipt: true,
        errors: expect.arrayContaining(['Receipt journal mismatch: verifiedTally']),
      };
      await vi.mocked(uploadFileToS3).withImplementation(upload, async () => {
        expect(await handler({ mode: 's3_bundle', ...work })).toMatchObject({
          verifierStatus: 'failed',
          verificationReport: failedReport,
        });
        expect(
          await handler({
            Records: [
              {
                messageId: 'bound-journal',
                body: JSON.stringify({ recordType: 'verification-work', queuedAtMs: 1, ...work }),
              },
            ],
          }),
        ).toEqual({ batchItemFailures: [] });
      });
      expect(storeMocks.completeVerificationResult).toHaveBeenCalledWith(
        sessionId,
        finalizationId,
        expect.objectContaining({ status: 'failed', report: expect.objectContaining(failedReport) }),
      );
      const uploaded = JSON.parse(reportBytes?.toString('utf8') ?? 'null');
      expect(uploaded).toMatchObject(failedReport);
      const terminal = storeMocks.completeVerificationResult.mock.calls[0]?.[2];
      expect(terminal.report.errors).toEqual(uploaded.errors);
    },
  );

  it('persists verifier-reported verification failure as a terminal completed result', async () => {
    const sessionId = '550e8400-e29b-41d4-a716-446655440000';
    const finalizationId = 'exec-sqs-verifier-failed';
    setCommittedFinalization(sessionId, finalizationId);
    const bundleKey = `sessions/${sessionId}/${finalizationId}/bundle.zip`;

    vi.mocked(downloadFromS3).mockResolvedValue(
      await buildZipBuffer({
        'public-input.json': { schema: 'stark-ballot.public_input', version: '1.0', votes: [] },
        'election-manifest.json': { electionId: 'election-1' },
        'close-statement.json': { treeSize: 1 },
        'receipt.json': { receipt: true },
        'journal.json': { journal: true },
      }),
    );
    vi.mocked(verifyBundleJournal).mockImplementation(async ({ bundlePath, reportPath }) => {
      const report = {
        status: 'failed' as const,
        verifier_version: 'test',
        verified_at: '2026-06-12T00:00:00.000Z',
        duration_ms: 1,
        expected_image_id: mappedImageId,
        receipt_image_id: '0x' + '2'.repeat(64),
        dev_mode_receipt: false as const,
        errors: ['receipt verification failed'],
      };
      await fs.writeFile(reportPath, JSON.stringify(report), 'utf-8');
      return {
        status: 'failed',
        bundlePath,
        reportPath,
        report,
      };
    });

    const response = await handler({
      Records: [
        {
          messageId: 'message-verifier-failed',
          body: JSON.stringify({
            recordType: 'verification-work',
            sessionId,
            finalizationId,
            queuedAtMs: 1_700_000_000_000,
            bundleKey,
            expectedImageId: mappedImageId,
          }),
        },
      ],
    });

    expect(response).toEqual({ batchItemFailures: [] });
    const [, completedFinalizationId, completedPayload] = storeMocks.completeVerificationResult.mock.calls[0] as [
      string,
      string,
      {
        status: string;
        report?: {
          status?: string;
        };
      },
    ];
    expect(completedFinalizationId).toBe(finalizationId);
    expect(completedPayload).toMatchObject({
      status: 'failed',
      report: {
        status: 'failed',
      },
    });
  });

  it('returns partial batch failures so SQS can retry and eventually route to the DLQ', async () => {
    const privateUri = 's3://private-bucket/sessions/raw-session/input.json';
    const response = await handler({
      Records: [
        {
          messageId: 'message-invalid',
          body: `{not-json-${privateUri}`,
        },
      ],
    });

    expect(response).toEqual({ batchItemFailures: [{ itemIdentifier: 'message-invalid' }] });
    expect(downloadFromS3).not.toHaveBeenCalled();
    expect(verifyBundleJournal).not.toHaveBeenCalled();
    expect(storeMocks.completeVerificationResult).not.toHaveBeenCalled();
    expect(loggerWarnSpy).toHaveBeenCalledWith('Invocation payload is invalid', {
      event: 'invocation_invalid',
      source_kind: 'sqs',
      reason: 'record_body_invalid',
    });
    expect(JSON.stringify(loggerWarnSpy.mock.calls)).not.toContain(privateUri);
    expect(loggerErrorSpy).not.toHaveBeenCalledWith(
      '[VerificationWorker] SQS verification work failed',
      expect.anything(),
      expect.anything(),
    );
  });

  it('rejects malformed SQS envelopes without treating them as direct invocations', async () => {
    const privateUri = 's3://private-bucket/sessions/raw-session/input.json';

    await expect(handler({ Records: privateUri })).rejects.toThrow('Invalid SQS invocation');

    expect(loggerWarnSpy).toHaveBeenCalledWith('Invocation payload is invalid', {
      event: 'invocation_invalid',
      source_kind: 'sqs',
      reason: 'event_shape_invalid',
    });
    expect(JSON.stringify(loggerWarnSpy.mock.calls)).not.toContain(privateUri);
    expect(downloadFromS3).not.toHaveBeenCalled();
    expect(verifyBundleJournal).not.toHaveBeenCalled();
  });

  it('returns SQS retry for S3 download failures without persisting terminal failure', async () => {
    const sessionId = '550e8400-e29b-41d4-a716-446655440000';
    const finalizationId = 'exec-sqs-s3-download-failure';
    setCommittedFinalization(sessionId, finalizationId);
    const bundleKey = `sessions/${sessionId}/${finalizationId}/bundle.zip`;
    vi.mocked(downloadFromS3).mockRejectedValueOnce(new Error('simulated S3 timeout'));

    const response = await handler({
      Records: [
        {
          messageId: 'message-s3-timeout',
          body: JSON.stringify({
            recordType: 'verification-work',
            sessionId,
            finalizationId,
            queuedAtMs: 1_700_000_000_000,
            bundleKey,
            expectedImageId: mappedImageId,
          }),
        },
      ],
    });

    expect(response).toEqual({ batchItemFailures: [{ itemIdentifier: 'message-s3-timeout' }] });
    expect(verifyBundleJournal).not.toHaveBeenCalled();
    expect(storeMocks.recordAwsVerificationDeliveryMetadata).not.toHaveBeenCalled();
    expect(storeMocks.completeVerificationResult).not.toHaveBeenCalled();
  });

  it('returns SQS retry for verifier process failures without persisting terminal failure', async () => {
    const sessionId = '550e8400-e29b-41d4-a716-446655440000';
    const finalizationId = 'exec-sqs-verifier-process-failure';
    setCommittedFinalization(sessionId, finalizationId);
    const bundleKey = `sessions/${sessionId}/${finalizationId}/bundle.zip`;
    vi.mocked(downloadFromS3).mockResolvedValue(
      await buildZipBuffer({
        'public-input.json': { schema: 'stark-ballot.public_input', version: '1.0', votes: [] },
        'election-manifest.json': { electionId: 'election-1' },
        'close-statement.json': { treeSize: 1 },
        'receipt.json': { receipt: true },
        'journal.json': { journal: true },
      }),
    );
    vi.mocked(verifyBundleJournal).mockRejectedValueOnce(new Error('simulated verifier process failure'));

    const response = await handler({
      Records: [
        {
          messageId: 'message-verifier-process-failure',
          body: JSON.stringify({
            recordType: 'verification-work',
            sessionId,
            finalizationId,
            queuedAtMs: 1_700_000_000_000,
            bundleKey,
            expectedImageId: mappedImageId,
          }),
        },
      ],
    });

    expect(response).toEqual({ batchItemFailures: [{ itemIdentifier: 'message-verifier-process-failure' }] });
    expect(storeMocks.recordAwsVerificationDeliveryMetadata).not.toHaveBeenCalled();
    expect(storeMocks.completeVerificationResult).not.toHaveBeenCalled();
  });

  it('returns SQS retry for verification artifact upload failures without persisting terminal failure', async () => {
    const sessionId = '550e8400-e29b-41d4-a716-446655440000';
    const finalizationId = 'exec-sqs-upload-failure';
    setCommittedFinalization(sessionId, finalizationId);
    const bundleKey = `sessions/${sessionId}/${finalizationId}/bundle.zip`;
    vi.mocked(uploadFileToS3).mockRejectedValueOnce(new Error('simulated upload failure'));
    vi.mocked(downloadFromS3).mockResolvedValue(
      await buildZipBuffer({
        'public-input.json': { schema: 'stark-ballot.public_input', version: '1.0', votes: [] },
        'election-manifest.json': { electionId: 'election-1' },
        'close-statement.json': { treeSize: 1 },
        'receipt.json': { receipt: true },
        'journal.json': { journal: true },
      }),
    );
    vi.mocked(verifyBundleJournal).mockImplementation(async ({ bundlePath, reportPath }) => {
      const report = {
        status: 'success' as const,
        verifier_version: 'test',
        verified_at: '2026-06-12T00:00:00.000Z',
        duration_ms: 1,
        expected_image_id: mappedImageId,
        receipt_image_id: mappedImageId,
        dev_mode_receipt: false as const,
      };
      await fs.writeFile(reportPath, JSON.stringify(report), 'utf-8');
      return {
        status: 'success',
        bundlePath,
        reportPath,
        report,
      };
    });

    const response = await handler({
      Records: [
        {
          messageId: 'message-upload-failure',
          body: JSON.stringify({
            recordType: 'verification-work',
            sessionId,
            finalizationId,
            queuedAtMs: 1_700_000_000_000,
            bundleKey,
            expectedImageId: mappedImageId,
          }),
        },
      ],
    });

    expect(response).toEqual({ batchItemFailures: [{ itemIdentifier: 'message-upload-failure' }] });
    expect(storeMocks.recordAwsVerificationDeliveryMetadata).not.toHaveBeenCalled();
    expect(storeMocks.completeVerificationResult).not.toHaveBeenCalled();
  });

  it('persists terminal failed status on the final SQS retry before DLQ redrive', async () => {
    const sessionId = '550e8400-e29b-41d4-a716-446655440000';
    const finalizationId = 'exec-sqs-final-retry-failure';
    setCommittedFinalization(sessionId, finalizationId);
    const bundleKey = `sessions/${sessionId}/${finalizationId}/bundle.zip`;
    vi.mocked(downloadFromS3).mockRejectedValueOnce(
      errorWithIdentity('TimeoutError', 's3://private-bucket/sessions/raw-session/input.json timed out'),
    );

    const response = await handler({
      Records: [
        {
          messageId: 'message-final-s3-timeout',
          attributes: {
            ApproximateReceiveCount: '3',
          },
          body: JSON.stringify({
            recordType: 'verification-work',
            sessionId,
            finalizationId,
            queuedAtMs: 1_700_000_000_000,
            bundleKey,
            expectedImageId: mappedImageId,
          }),
        },
      ],
    });

    expect(response).toEqual({ batchItemFailures: [{ itemIdentifier: 'message-final-s3-timeout' }] });
    expect(verifyBundleJournal).not.toHaveBeenCalled();
    expect(storeMocks.recordAwsVerificationDeliveryMetadata).not.toHaveBeenCalled();
    expect(storeMocks.completeVerificationResult).toHaveBeenCalledWith(sessionId, finalizationId, {
      status: 'failed',
      failureCategory: 'timeout',
    });
  });

  it.each([
    ['AccessDenied', 's3_denied'],
    ['NoSuchKey', 's3_missing'],
    ['UnrecognizedSdkFailure', 'unknown'],
  ] as const)('persists the closed %s download category after retry exhaustion', async (errorName, category) => {
    const sessionId = '550e8400-e29b-41d4-a716-446655440000';
    const finalizationId = `exec-sqs-${category.replaceAll('_', '-')}`;
    setCommittedFinalization(sessionId, finalizationId);
    const bundleKey = `sessions/${sessionId}/${finalizationId}/bundle.zip`;
    const privateMessage = 's3://private-bucket/sessions/raw-session/input.json token=private-runtime-secret';
    vi.mocked(downloadFromS3).mockRejectedValueOnce(errorWithIdentity(errorName, privateMessage));

    const response = await handler({
      Records: [
        {
          messageId: `message-${category}`,
          attributes: { ApproximateReceiveCount: '3' },
          body: JSON.stringify({
            recordType: 'verification-work',
            sessionId,
            finalizationId,
            queuedAtMs: 1_700_000_000_000,
            bundleKey,
            expectedImageId: mappedImageId,
          }),
        },
      ],
    });

    expect(response).toEqual({ batchItemFailures: [{ itemIdentifier: `message-${category}` }] });
    expect(storeMocks.completeVerificationResult).toHaveBeenCalledWith(sessionId, finalizationId, {
      status: 'failed',
      failureCategory: category,
    });
    expect(JSON.stringify(storeMocks.completeVerificationResult.mock.calls)).not.toContain(privateMessage);
  });

  it('persists corrupt_bundle for extraction failure without storing bundle bytes or exception text', async () => {
    const sessionId = '550e8400-e29b-41d4-a716-446655440000';
    const finalizationId = 'exec-sqs-corrupt-bundle';
    setCommittedFinalization(sessionId, finalizationId);
    const bundleKey = `sessions/${sessionId}/${finalizationId}/bundle.zip`;
    const privateBytes = 'not-a-zip private-opening=0x1234';
    vi.mocked(downloadFromS3).mockResolvedValueOnce(Buffer.from(privateBytes));

    const response = await handler({
      Records: [
        {
          messageId: 'message-corrupt-bundle',
          attributes: { ApproximateReceiveCount: '3' },
          body: JSON.stringify({
            recordType: 'verification-work',
            sessionId,
            finalizationId,
            queuedAtMs: 1_700_000_000_000,
            bundleKey,
            expectedImageId: mappedImageId,
          }),
        },
      ],
    });

    expect(response).toEqual({ batchItemFailures: [{ itemIdentifier: 'message-corrupt-bundle' }] });
    expect(verifyBundleJournal).not.toHaveBeenCalled();
    expect(storeMocks.completeVerificationResult).toHaveBeenCalledWith(sessionId, finalizationId, {
      status: 'failed',
      failureCategory: 'corrupt_bundle',
    });
    expect(JSON.stringify(storeMocks.completeVerificationResult.mock.calls)).not.toContain(privateBytes);
  });

  it('persists verifier_crash for a verifier process failure after retry exhaustion', async () => {
    const sessionId = '550e8400-e29b-41d4-a716-446655440000';
    const finalizationId = 'exec-sqs-verifier-crash';
    setCommittedFinalization(sessionId, finalizationId);
    const bundleKey = `sessions/${sessionId}/${finalizationId}/bundle.zip`;
    const privateMessage = 'verifier stderr: private receipt bytes 0x1234';
    vi.mocked(downloadFromS3).mockResolvedValueOnce(
      await buildZipBuffer({
        'public-input.json': { schema: 'stark-ballot.public_input', version: '1.0', votes: [] },
        'election-manifest.json': { electionId: 'election-1' },
        'close-statement.json': { treeSize: 1 },
        'receipt.json': { receipt: true },
        'journal.json': { journal: true },
      }),
    );
    vi.mocked(verifyBundleJournal).mockRejectedValueOnce(new Error(privateMessage));

    const response = await handler({
      Records: [
        {
          messageId: 'message-verifier-crash',
          attributes: { ApproximateReceiveCount: '3' },
          body: JSON.stringify({
            recordType: 'verification-work',
            sessionId,
            finalizationId,
            queuedAtMs: 1_700_000_000_000,
            bundleKey,
            expectedImageId: mappedImageId,
          }),
        },
      ],
    });

    expect(response).toEqual({ batchItemFailures: [{ itemIdentifier: 'message-verifier-crash' }] });
    expect(storeMocks.completeVerificationResult).toHaveBeenCalledWith(sessionId, finalizationId, {
      status: 'failed',
      failureCategory: 'verifier_crash',
    });
    expect(JSON.stringify(storeMocks.completeVerificationResult.mock.calls)).not.toContain(privateMessage);
  });

  it('returns the message to SQS retry when final state persistence fails after verifier success', async () => {
    const sessionId = '550e8400-e29b-41d4-a716-446655440000';
    const finalizationId = 'exec-sqs-store-timeout';
    setCommittedFinalization(sessionId, finalizationId);
    const bundleKey = `sessions/${sessionId}/${finalizationId}/bundle.zip`;
    storeMocks.completeVerificationResult.mockRejectedValueOnce(new Error('simulated store timeout'));

    vi.mocked(downloadFromS3).mockResolvedValue(
      await buildZipBuffer({
        'public-input.json': { schema: 'stark-ballot.public_input', version: '1.0', votes: [] },
        'election-manifest.json': { electionId: 'election-1' },
        'close-statement.json': { treeSize: 1 },
        'receipt.json': { receipt: true },
        'journal.json': { journal: true },
      }),
    );
    vi.mocked(verifyBundleJournal).mockImplementation(async ({ bundlePath, reportPath }) => {
      const report = {
        status: 'success' as const,
        verifier_version: 'test',
        verified_at: '2026-06-12T00:00:00.000Z',
        duration_ms: 1,
        expected_image_id: mappedImageId,
        receipt_image_id: mappedImageId,
        dev_mode_receipt: false as const,
      };
      await fs.writeFile(reportPath, JSON.stringify(report), 'utf-8');
      return {
        status: 'success',
        bundlePath,
        reportPath,
        report,
      };
    });

    const response = await handler({
      Records: [
        {
          messageId: 'message-store-timeout',
          body: JSON.stringify({
            recordType: 'verification-work',
            sessionId,
            finalizationId,
            queuedAtMs: 1_700_000_000_000,
            bundleKey,
            expectedImageId: mappedImageId,
          }),
        },
      ],
    });

    expect(response).toEqual({ batchItemFailures: [{ itemIdentifier: 'message-store-timeout' }] });
    expect(storeMocks.recordAwsVerificationDeliveryMetadata).toHaveBeenCalledTimes(1);
    expect(storeMocks.completeVerificationResult).toHaveBeenCalledTimes(1);
  });
});
