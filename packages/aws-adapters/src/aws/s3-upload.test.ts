import { describe, it, expect, beforeEach, afterEach, vi, type Mock } from 'vitest';
import { logger } from '@stark-ballot/diagnostics/logger';
import { promises as fs } from 'fs';
import { PutObjectCommand } from '@aws-sdk/client-s3';
import {
  localRuntimeProfile,
  targetRuntimeProfile,
} from '@stark-ballot/runtime-config/env/test-support/runtimeProfileFixtures';

const targetProfile = targetRuntimeProfile();

function strictDefined<T>(value: T, label = 'value'): NonNullable<T> {
  if (value === undefined || value === null) {
    throw new Error(`Expected ${label} to be defined`);
  }
  return value;
}

vi.mock('./s3-client', () => ({
  getS3Config: vi.fn(),
  getS3Client: vi.fn(),
}));
vi.mock('@stark-ballot/diagnostics/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

describe('uploadFileToS3', () => {
  let uploadFileToS3: typeof import('./s3-upload').uploadFileToS3;
  let isS3UploadEnabled: typeof import('./s3-upload').isS3UploadEnabled;
  let getS3Config: Mock;
  let getS3Client: Mock;
  let sendMock: Mock;
  let readFileSpy: Mock;

  beforeEach(async () => {
    vi.resetModules();
    vi.clearAllMocks();

    const s3ClientModule = await import('./s3-client');
    getS3Config = vi.mocked(s3ClientModule.getS3Config);
    getS3Client = vi.mocked(s3ClientModule.getS3Client);
    sendMock = vi.fn();
    getS3Config.mockReturnValue({
      region: 'ap-northeast-1',
      bucket: 'test-bucket',
      prefix: 'sessions/',
      expectedBucketOwner: '123456789012',
    });
    getS3Client.mockReturnValue({
      send: sendMock,
    });

    readFileSpy = vi.spyOn(fs, 'readFile').mockResolvedValue(Buffer.from('mock-zip'));

    ({ uploadFileToS3, isS3UploadEnabled } = await import('./s3-upload'));
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('uploads the bundle and logs its operation and hashed key', async () => {
    sendMock.mockResolvedValueOnce({});

    const result = await uploadFileToS3({
      profile: targetProfile,
      sessionId: 'session-123',
      finalizationId: 'exec-456',
      filePath: '/tmp/bundle.zip',
      contentType: 'application/zip',
    });

    expect(readFileSpy).toHaveBeenCalledWith('/tmp/bundle.zip');
    expect(sendMock).toHaveBeenCalledTimes(1);
    const command = strictDefined(sendMock.mock.calls[0])[0] as PutObjectCommand;
    expect(command).toBeInstanceOf(PutObjectCommand);
    expect(command.input.Bucket).toBe('test-bucket');
    expect(command.input.Key).toBe('sessions/session-123/exec-456/bundle.zip');
    expect(command.input.ExpectedBucketOwner).toBe('123456789012');
    expect(command.input.Metadata).toMatchObject({
      sessionId: 'session-123',
      finalizationId: 'exec-456',
    });
    if (!result.success) throw new Error('Expected upload to succeed');
    expect(result.bucket).toBe('test-bucket');
    expect(result.key).toBe('sessions/session-123/exec-456/bundle.zip');
    expect(result.uploadedAtMs).toEqual(expect.any(Number));
    expect(logger.info).toHaveBeenCalledExactlyOnceWith(expect.any(String), {
      s3: { operation: 'putObject', key_prefix: expect.stringMatching(/^key_[a-f0-9]{12}$/) },
    });
    const diagnostics = JSON.stringify(vi.mocked(logger.info).mock.calls);
    expect(diagnostics).not.toContain(result.bucket);
    expect(diagnostics).not.toContain(result.key);
  });

  it.each([
    ['sessionId', 'session/123', 'exec-456'],
    ['finalizationId with slash', 'session-123', 'bad/segment-123'],
    ['finalizationId with dot', 'session-123', 'bad.segment-123'],
    ['finalizationId as URL', 'session-123', 'https://example.invalid/execution'],
  ])('rejects unsafe %s before reading or uploading', async (_label, sessionId, finalizationId) => {
    await expect(
      uploadFileToS3({
        profile: targetProfile,
        sessionId,
        finalizationId,
        filePath: '/tmp/bundle.zip',
        contentType: 'application/zip',
      }),
    ).rejects.toThrow(/safe single path segment/);

    expect(readFileSpy).not.toHaveBeenCalled();
    expect(sendMock).not.toHaveBeenCalled();
  });

  it('reports each retry and the final failure by class while keeping SDK details private', async () => {
    vi.useFakeTimers();

    const attempts = [
      { name: 'SlowDown', $metadata: { httpStatusCode: 503 }, $fault: 'server' },
      { name: 'Error', code: 'ECONNRESET' },
      { name: 'AccessDenied', $metadata: { httpStatusCode: 403 }, $fault: 'client' },
    ];
    for (const failure of attempts) {
      sendMock.mockImplementationOnce((command: PutObjectCommand) => {
        const { Bucket, Key, ExpectedBucketOwner } = command.input;
        const error = new Error(`Request for ${Bucket}/${Key} from ${ExpectedBucketOwner} failed`);
        return Promise.reject(
          Object.assign(error, failure, {
            $metadata: { ...failure.$metadata, requestId: 'private-request', extendedRequestId: 'private-extended' },
          }),
        );
      });
    }
    const setTimeoutSpy = vi.spyOn(global, 'setTimeout');

    const promise = uploadFileToS3({
      profile: targetProfile,
      sessionId: 'session-123',
      finalizationId: 'exec-456',
      filePath: '/tmp/bundle.zip',
      contentType: 'application/zip',
      maxRetries: 3,
    });

    await vi.runAllTimersAsync();
    const result = await promise;

    expect(sendMock).toHaveBeenCalledTimes(3);
    expect(setTimeoutSpy).toHaveBeenNthCalledWith(1, expect.any(Function), 1000);
    expect(setTimeoutSpy).toHaveBeenNthCalledWith(2, expect.any(Function), 2000);
    const denied = { error_name: 'AccessDenied', s3_http_status: 403, s3_fault: 'client' };
    expect(vi.mocked(logger.warn).mock.calls).toEqual([
      [expect.any(String), { error_name: 'Throttled', s3_http_status: 503, s3_fault: 'server' }],
      [expect.any(String), { error_name: 'NetworkError' }],
      [expect.any(String), denied],
    ]);
    expect(logger.error).toHaveBeenCalledExactlyOnceWith(expect.any(String), denied);
    expect(result).toEqual({ success: false, error: 'AccessDenied' });
    const command = strictDefined(sendMock.mock.calls[0])[0] as PutObjectCommand;
    const diagnostics = JSON.stringify([...vi.mocked(logger.warn).mock.calls, ...vi.mocked(logger.error).mock.calls]);
    for (const privateValue of [
      command.input.Bucket,
      command.input.Key,
      command.input.ExpectedBucketOwner,
      'private-request',
      'private-extended',
    ]) {
      expect(diagnostics).not.toContain(strictDefined(privateValue));
    }
  });

  it.each([
    { name: 'missing bucket', failure: { name: 'NoSuchBucket' }, errorName: 'NoSuchBucket' },
    { name: 'missing key', failure: { Code: 'NoSuchKey' }, errorName: 'NoSuchKey' },
    { name: 'KMS', failure: { name: 'KMS.NotFoundException' }, errorName: 'KmsError' },
    { name: 'socket timeout', failure: { name: 'Error', code: 'ETIMEDOUT' }, errorName: 'TimeoutError' },
    { name: 'SDK timeout', failure: { name: 'TimeoutError' }, errorName: 'TimeoutError' },
    {
      name: 'unrecognized identifiers and invalid metadata',
      failure: {
        name: 'PrivateIdentifier',
        code: 'PrivateCode',
        $fault: 'private',
        $metadata: { httpStatusCode: 999 },
      },
      errorName: 'Error',
    },
    {
      name: 'an unreadable SDK exception',
      failure: {
        get name(): string {
          throw new Error('unreadable');
        },
      },
      errorName: 'Error',
    },
  ])('returns and logs only the admitted classification for $name', async ({ failure, errorName }) => {
    sendMock.mockRejectedValue(failure);
    const result = await uploadFileToS3({
      profile: targetProfile,
      sessionId: 'session-123',
      finalizationId: 'exec-456',
      filePath: '/tmp/bundle.zip',
      maxRetries: 1,
    });

    expect(logger.warn).toHaveBeenCalledExactlyOnceWith(expect.any(String), { error_name: errorName });
    expect(logger.error).toHaveBeenCalledExactlyOnceWith(expect.any(String), { error_name: errorName });
    expect(result).toEqual({ success: false, error: errorName });
  });

  it('identifies a local file read failure before the S3 request', async () => {
    readFileSpy.mockRejectedValueOnce(Object.assign(new Error('private file path'), { code: 'ENOENT' }));
    const result = await uploadFileToS3({
      profile: targetProfile,
      sessionId: 'session-123',
      finalizationId: 'exec-456',
      filePath: '/tmp/bundle.zip',
      maxRetries: 1,
    });

    expect(sendMock).not.toHaveBeenCalled();
    expect(logger.error).toHaveBeenCalledExactlyOnceWith(expect.any(String), { error_name: 'LocalFileError' });
    expect(result).toEqual({ success: false, error: 'LocalFileError' });
  });

  it('does not enable S3 for a local runtime profile', () => {
    expect(isS3UploadEnabled(localRuntimeProfile())).toBe(false);
    expect(getS3Config).not.toHaveBeenCalled();
  });

  it('enables S3 only when the target runtime profile config validates', () => {
    expect(isS3UploadEnabled(targetProfile)).toBe(true);
    expect(getS3Config).toHaveBeenCalledTimes(1);
  });

  it('does not enable S3 when target profile config validation fails', () => {
    getS3Config.mockImplementationOnce(() => {
      throw new Error('S3_PROOF_BUCKET is required for target AWS runtime');
    });

    expect(isS3UploadEnabled(targetProfile)).toBe(false);
  });
});
