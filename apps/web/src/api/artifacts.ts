import {
  admitInitialArtifactRange,
  admitNextArtifactRange,
  resolveArtifactChunkSize,
  readArtifactContentLength,
} from '@stark-ballot/api-contract/http/artifact-response';
import { API_ROUTES, buildApiRouteUrl } from '@stark-ballot/api-contract/routes';
import { isSafeVerifierSegment } from '@stark-ballot/validation/safe-verifier-segment';
import {
  parseVerifierServiceWireReport,
  type VerifierServiceWireReport,
} from '@stark-ballot/verification/verifier-service-report';
import { readResponseJsonSafely } from '@stark-ballot/web/verification/client-api-errors';
import { apiFetch } from './apiFetch';
import { ApiClientError, buildPathSessionHeaders, resolveWebApiUrl, type ApiSessionIdentity } from './client';

type BundleSource = 'authenticated-endpoint';

export interface DownloadCandidate {
  kind: 'bundle';
  url: string;
  source: BundleSource;
  sessionId: string;
  finalizationId: string;
}

export interface ReportCandidate {
  kind: 'report';
  url: string;
  source: BundleSource;
  sessionId: string;
  finalizationId: string;
}

interface ArtifactDownloadOptions {
  identity: ApiSessionIdentity;
  signal: AbortSignal;
  assertCurrent: () => void;
}

const DEFAULT_BUNDLE_RANGE_CHUNK_BYTES = 4 * 1024 * 1024;
const MAX_BUNDLE_DOWNLOAD_BYTES = 256 * 1024 * 1024;
const MAX_REPORT_DOWNLOAD_BYTES = 4 * 1024 * 1024;
const BUNDLE_RANGE_CHUNK_HEADER = 'x-stark-bundle-range-chunk-size';

export function buildAuthenticatedBundleDownloadUrl(sessionId: string, finalizationId: string): string {
  return resolveWebApiUrl(
    buildApiRouteUrl(API_ROUTES.finalizationArtifactBundle, {
      params: { sessionId, finalizationId },
    }),
  );
}

export function buildAuthenticatedReportDownloadUrl(sessionId: string, finalizationId: string): string {
  return resolveWebApiUrl(
    buildApiRouteUrl(API_ROUTES.finalizationArtifactReport, {
      params: { sessionId, finalizationId },
    }),
  );
}

export async function downloadBundle(candidate: DownloadCandidate, options: ArtifactDownloadOptions): Promise<void> {
  assertTrustedAuthenticatedDownloadCandidate(candidate);
  options.assertCurrent();
  const blob = await fetchBundleBlob(candidate.url, options);
  options.assertCurrent();
  saveBundleBlob(blob);
}

export async function fetchVerificationReport(
  candidate: ReportCandidate,
  options: ArtifactDownloadOptions,
): Promise<VerifierServiceWireReport> {
  assertTrustedAuthenticatedReportCandidate(candidate);
  options.assertCurrent();
  const response = await apiFetch(candidate.url, {
    signal: options.signal,
    headers: buildPathSessionHeaders(options.identity),
  });
  await throwIfDownloadFailed(response, options.signal);
  if (response.status !== 200) {
    throw new Error('Invalid verification report response');
  }

  const rawBody = await readVerificationReportJsonWithLimit(response, options.signal);
  try {
    return parseVerifierServiceWireReport(rawBody);
  } catch {
    throw new Error('Invalid verification report response');
  }
}

async function fetchBundleBlob(url: string, options: ArtifactDownloadOptions): Promise<Blob> {
  const firstResponse = await fetchBundleRange(url, options, 0, DEFAULT_BUNDLE_RANGE_CHUNK_BYTES - 1);
  if (firstResponse.status !== 206) {
    await throwIfDownloadFailed(firstResponse, options.signal);
    if (firstResponse.status !== 200) {
      throw new Error('Invalid bundle download response');
    }
    return readBundleBodyWithLimit(firstResponse, options.signal);
  }

  const { range: contentRange, representationIdentity } = admitInitialArtifactRange(firstResponse.headers, {
    chunkBytes: DEFAULT_BUNDLE_RANGE_CHUNK_BYTES,
    maxBytes: MAX_BUNDLE_DOWNLOAD_BYTES,
  });
  const chunks: Blob[] = [await readRangeBody(firstResponse, contentRange.advertisedLength, options.signal)];
  const chunkSize = resolveArtifactChunkSize(
    firstResponse.headers.get(BUNDLE_RANGE_CHUNK_HEADER),
    DEFAULT_BUNDLE_RANGE_CHUNK_BYTES,
  );
  let nextStart = contentRange.end + 1;

  while (nextStart < contentRange.total) {
    const nextEnd = Math.min(nextStart + chunkSize - 1, contentRange.total - 1);
    options.assertCurrent();
    const response = await fetchBundleRange(url, options, nextStart, nextEnd);
    await throwIfDownloadFailed(response, options.signal);
    if (response.status !== 206) {
      throw new Error('Invalid ranged bundle response');
    }

    const range = admitNextArtifactRange(response.headers, {
      start: nextStart,
      end: nextEnd,
      total: contentRange.total,
      representationIdentity,
    });
    chunks.push(await readRangeBody(response, range.advertisedLength, options.signal));
    nextStart = range.end + 1;
  }

  return new Blob(chunks, { type: 'application/zip' });
}

function fetchBundleRange(
  url: string,
  { identity, signal }: ArtifactDownloadOptions,
  start: number,
  end: number,
): Promise<Response> {
  return apiFetch(url, {
    signal,
    headers: {
      ...buildPathSessionHeaders(identity),
      Range: `bytes=${start}-${end}`,
    },
  });
}

async function throwIfDownloadFailed(response: Response, signal: AbortSignal): Promise<void> {
  if (response.ok) {
    return;
  }
  const body = response.body?.pipeThrough(new TransformStream<Uint8Array, Uint8Array>(), { signal });
  const rawBody = await readResponseJsonSafely(new Response(body));
  signal.throwIfAborted();
  throw new ApiClientError(`HTTP ${response.status}`, response.status, rawBody, response.statusText);
}

async function readRangeBody(response: Response, expectedLength: number, signal: AbortSignal): Promise<Blob> {
  const bytes = await readResponseBytesWithLimit(response, expectedLength, 'Invalid ranged bundle response', signal);
  if (bytes.byteLength !== expectedLength) {
    throw new Error('Invalid ranged bundle response');
  }
  return new Blob([bytes], { type: 'application/zip' });
}

async function readBundleBodyWithLimit(response: Response, signal: AbortSignal): Promise<Blob> {
  const bytes = await readResponseBytesWithLimit(
    response,
    MAX_BUNDLE_DOWNLOAD_BYTES,
    'Bundle download exceeds size limit',
    signal,
  );
  return new Blob([bytes], { type: 'application/zip' });
}

async function readVerificationReportJsonWithLimit(response: Response, signal: AbortSignal): Promise<unknown> {
  const bytes = await readResponseBytesWithLimit(
    response,
    MAX_REPORT_DOWNLOAD_BYTES,
    'Verification report exceeds size limit',
    signal,
  );
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) as unknown;
  } catch {
    throw new Error('Invalid verification report response');
  }
}

async function readResponseBytesWithLimit(
  response: Response,
  maxBytes: number,
  limitMessage: string,
  signal: AbortSignal,
): Promise<Uint8Array<ArrayBuffer>> {
  const declaredBytes = readArtifactContentLength(response.headers, maxBytes, limitMessage);

  if (!response.body) {
    return new Uint8Array();
  }

  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  await response.body.pipeTo(
    new WritableStream<Uint8Array>({
      write(chunk) {
        totalBytes += chunk.byteLength;
        if (totalBytes > maxBytes) throw new Error(limitMessage);
        chunks.push(chunk);
      },
    }),
    { signal },
  );

  if (declaredBytes !== undefined && declaredBytes !== totalBytes) {
    throw new Error(limitMessage);
  }

  const bytes = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

function saveBundleBlob(blob: Blob): void {
  const blobUrl = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = blobUrl;
  anchor.download = buildBundleFilename();
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(blobUrl);
}

function assertTrustedAuthenticatedDownloadCandidate(candidate: DownloadCandidate): void {
  const candidateKind: unknown = candidate.kind;
  const candidateSource: unknown = candidate.source;
  if (candidateKind !== 'bundle' || candidateSource !== 'authenticated-endpoint') {
    throw new Error('Invalid bundle download reference');
  }
  if (!isSafeVerifierSegment(candidate.sessionId) || !isSafeVerifierSegment(candidate.finalizationId)) {
    throw new Error('Invalid bundle download reference');
  }
  if (candidate.url !== buildAuthenticatedBundleDownloadUrl(candidate.sessionId, candidate.finalizationId)) {
    throw new Error('Invalid bundle download reference');
  }
}

function assertTrustedAuthenticatedReportCandidate(candidate: ReportCandidate): void {
  const candidateKind: unknown = candidate.kind;
  const candidateSource: unknown = candidate.source;
  if (candidateKind !== 'report' || candidateSource !== 'authenticated-endpoint') {
    throw new Error('Invalid verification report reference');
  }
  if (!isSafeVerifierSegment(candidate.sessionId) || !isSafeVerifierSegment(candidate.finalizationId)) {
    throw new Error('Invalid verification report reference');
  }
  if (candidate.url !== buildAuthenticatedReportDownloadUrl(candidate.sessionId, candidate.finalizationId)) {
    throw new Error('Invalid verification report reference');
  }
}

function buildBundleFilename(): string {
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  return `stark-ballot-verification-bundle-${timestamp}.zip`;
}
