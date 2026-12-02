import { PutObjectCommand } from '@aws-sdk/client-s3';
import { promises as fs } from 'fs';
import path from 'path';
import { getS3Client, getS3Config } from './s3-client';
import type { ResolvedRuntimeProfile } from '@stark-ballot/runtime-config/env/runtimeProfile';
import { logger } from '@stark-ballot/diagnostics/logger';
import { hashKeyPrefixForLogging } from '@stark-ballot/diagnostics/logging';
import { assertSafeVerifierSegment } from '@stark-ballot/validation/safe-verifier-segment';
import { getNumberProperty, getObjectProperty, getStringProperty } from '@stark-ballot/validation/unknown-value-guards';

interface UploadFailureDiagnostic {
  error_name:
    | 'AccessDenied'
    | 'Throttled'
    | 'NoSuchBucket'
    | 'NoSuchKey'
    | 'KmsError'
    | 'LocalFileError'
    | 'NetworkError'
    | 'TimeoutError'
    | 'Error';
  s3_http_status?: number;
  s3_fault?: 'client' | 'server';
}

type S3UploadResult =
  | { success: true; bucket: string; key: string; uploadedAtMs: number }
  | { success: false; error: UploadFailureDiagnostic['error_name'] };

/**
 * Upload Options
 */
interface S3UploadOptions {
  profile: ResolvedRuntimeProfile;
  sessionId: string;
  finalizationId: string;
  filePath: string;
  contentType?: string;
  maxRetries?: number;
}

function classifySdkError(code: string): UploadFailureDiagnostic['error_name'] | undefined {
  if (code.startsWith('KMS.')) return 'KmsError';
  switch (code) {
    case 'NoSuchBucket':
    case 'NoSuchKey':
      return code;
    case 'AccessDenied':
    case 'AccessDeniedException':
    case 'Forbidden':
      return 'AccessDenied';
    case 'SlowDown':
    case 'Throttling':
    case 'ThrottlingException':
    case 'TooManyRequestsException':
    case 'RequestLimitExceeded':
      return 'Throttled';
    case 'RequestTimeout':
    case 'RequestTimeoutException':
    case 'TimeoutError':
    case 'ETIMEDOUT':
      return 'TimeoutError';
    case 'NetworkingError':
    case 'Http2StreamError':
    case 'ECONNRESET':
    case 'ECONNREFUSED':
    case 'ENOTFOUND':
    case 'EAI_AGAIN':
    case 'EPIPE':
    case 'ENETUNREACH':
    case 'EHOSTUNREACH':
      return 'NetworkError';
    default:
      return undefined;
  }
}

function sdkFailureDiagnostic(error: unknown): UploadFailureDiagnostic {
  try {
    const status = getNumberProperty(getObjectProperty(error, '$metadata'), 'httpStatusCode');
    const fault = getStringProperty(error, '$fault');
    const diagnostic: UploadFailureDiagnostic = {
      error_name: status === 429 ? 'Throttled' : status === 408 ? 'TimeoutError' : 'Error',
      ...(status !== undefined && Number.isInteger(status) && status >= 100 && status <= 599
        ? { s3_http_status: status }
        : {}),
      ...(fault === 'client' || fault === 'server' ? { s3_fault: fault } : {}),
    };
    for (const field of ['Code', 'code', 'name']) {
      const identity = getStringProperty(error, field);
      const classification = identity && classifySdkError(identity);
      if (classification) return { ...diagnostic, error_name: classification };
    }
    return diagnostic;
  } catch {
    // Unreadable SDK properties must not interrupt retries.
    return { error_name: 'Error' };
  }
}

/**
 * Upload a file to S3 with retry logic
 *
 * @param options Upload options
 * @returns The uploaded object location and timestamp, or the failure classification
 */
export async function uploadFileToS3(options: S3UploadOptions): Promise<S3UploadResult> {
  const { profile, sessionId, finalizationId, filePath, contentType = 'application/zip', maxRetries = 3 } = options;

  assertSafeVerifierSegment(sessionId, 'sessionId');
  assertSafeVerifierSegment(finalizationId, 'finalizationId');

  const config = getS3Config(profile);
  const client = getS3Client(profile);

  // Construct S3 key: sessions/<sessionId>/<finalizationId>/bundle.zip
  const fileName = path.basename(filePath);
  const key = `${config.prefix}${sessionId}/${finalizationId}/${fileName}`;

  let failure: UploadFailureDiagnostic = { error_name: 'Error' };
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    let readingFile = true;
    try {
      const uploadedAtMs = Date.now();
      // Read file content
      const fileContent = await fs.readFile(filePath);
      readingFile = false;

      // Upload to S3
      const command = new PutObjectCommand({
        Bucket: config.bucket,
        Key: key,
        Body: fileContent,
        ContentType: contentType,
        ExpectedBucketOwner: config.expectedBucketOwner,
        Metadata: {
          sessionId,
          finalizationId,
          uploadedAtMs: String(uploadedAtMs),
        },
      });

      await client.send(command);

      logger.info('[S3] Upload successful', {
        s3: {
          operation: 'putObject',
          key_prefix: hashKeyPrefixForLogging(key),
        },
      });

      return {
        bucket: config.bucket,
        key,
        uploadedAtMs,
        success: true,
      };
    } catch (error) {
      failure = readingFile ? { error_name: 'LocalFileError' } : sdkFailureDiagnostic(error);
      logger.warn(`[S3] Upload attempt ${attempt}/${maxRetries} failed`, failure);

      // Wait before retry (exponential backoff)
      if (attempt < maxRetries) {
        const delay = Math.min(1000 * Math.pow(2, attempt - 1), 5000);
        await new Promise((resolve) => setTimeout(resolve, delay));
      }
    }
  }

  logger.error(`[S3] Upload failed after ${maxRetries} attempts`, failure);

  return { success: false, error: failure.error_name };
}

/**
 * Check if S3 upload is enabled
 */
export function isS3UploadEnabled(profile: ResolvedRuntimeProfile): boolean {
  if (profile.artifacts.kind !== 's3') {
    return false;
  }

  try {
    getS3Config(profile);
    return true;
  } catch {
    return false;
  }
}
