/**
 * Current-finalization bitmap proof endpoint.
 * See public-book/src/protocol/bitmap-merkle.md for the per-slot opening and audit path.
 *
 * Returns Merkle proof materials for individual vote verification
 * Server opens one status leaf; the client authenticates it against the journal.
 */

import { generateBitmapMerkleProof } from '@stark-ballot/verification/merkle/bitmap-merkle-tree';
import { computeBitmapRoot } from '@stark-ballot/zkvm-contract/zkvm/bitmap';
import { type BitmapKind } from '@stark-ballot/api-contract/schemas/artifacts';
import type { BitmapProofResponse } from '@stark-ballot/verification/bitmap-proof-types';
import { createHash } from 'crypto';
import type { ApiHandlerArguments, SessionAdmittedContext } from '../context';
import { currentFinalizationBitmapProofRoute } from '@stark-ballot/api-contract/routes';
import { matchesIfNoneMatch } from '../../http/etag';
import { errorResponse } from '../../http/response';
import { ErrorCode } from '@stark-ballot/api-contract/errors/apiErrors';
import { logger } from '@stark-ballot/diagnostics/logger';
import { normalizeHexString } from '@stark-ballot/crypto-primitives';
import { respondWithRoute } from '../utils/responseSchema';
import { asBitmapBitIndex, type BitmapBitIndex } from '@stark-ballot/verification/bitmap-proof-types';

// Cache configuration
const CACHE_MAX_AGE = 86400; // 24 hours (bitmap is immutable after finalization)
const CACHE_STALE_WHILE_REVALIDATE = 3600; // 1 hour
type HeadersInput = NonNullable<ConstructorParameters<typeof Headers>[0]>;

interface BitmapProofData {
  bitmapSeed: string;
  includedBitmap: boolean[];
  includedBitmapRoot: string;
  seenBitmap?: boolean[];
  seenBitmapRoot?: string;
  treeSize: number;
}

export interface BitmapProofFinalizationResult {
  journal: {
    includedBitmapRoot?: string;
    seenBitmapRoot?: string;
    treeSize: number;
  };
}

type BitmapProofResolution = { ok: true; response: BitmapProofResponse } | { ok: false; message: string };

/**
 * Validate index parameter
 * Must be a non-negative integer
 */
function validateIndex(index: number): BitmapBitIndex | null {
  try {
    return asBitmapBitIndex(index);
  } catch {
    return null;
  }
}

/**
 * Generate ETag for proof data
 */
function generateETag(data: BitmapProofResponse): string {
  const hash = createHash('sha256');
  hash.update(JSON.stringify(data));
  return `W/"${hash.digest('hex').substring(0, 16)}"`;
}

/**
 * Create cache headers for bitmap proof
 * Bitmap data is immutable after finalization, so can be cached aggressively
 */
function getCacheHeaders(etag: string): HeadersInput {
  return {
    ETag: etag,
    'Content-Type': 'application/json',
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': `private, max-age=${CACHE_MAX_AGE}, stale-while-revalidate=${CACHE_STALE_WHILE_REVALIDATE}, immutable`,
    Vary: 'X-Session-Capability',
  };
}

/**
 * Create error response
 */
function bitmapProofErrorResponse(message: string): Response {
  return errorResponse(ErrorCode.INVALID_BITMAP_PROOF_REQUEST, { details: message });
}

function hasMatchingBitmapRoot(params: {
  bitmap: boolean[];
  seed: string;
  kind: BitmapKind;
  storedRoot: string | undefined;
  journalRoot: string | undefined;
  treeSize: number;
  journalTreeSize: number;
}): boolean {
  if (!params.storedRoot || !params.journalRoot) {
    return false;
  }
  if (params.treeSize !== params.journalTreeSize || params.bitmap.length !== params.treeSize) {
    return false;
  }

  const computedRoot = computeBitmapRoot(params.bitmap, { seed: params.seed, kind: params.kind });
  const normalizedComputed = normalizeHexString(computedRoot);
  return (
    normalizedComputed === normalizeHexString(params.storedRoot) &&
    normalizedComputed === normalizeHexString(params.journalRoot)
  );
}

export function resolveBitmapProofResponse(params: {
  bitmapData: BitmapProofData;
  finalizationResult: BitmapProofFinalizationResult;
  index: BitmapBitIndex;
  kind: BitmapKind;
}): BitmapProofResolution {
  const { bitmapData, finalizationResult, index, kind } = params;
  if (index >= bitmapData.treeSize) {
    return { ok: false, message: `Index ${index} is out of range (0-${bitmapData.treeSize - 1})` };
  }

  const bitmap = kind === 'seen' ? (bitmapData.seenBitmap ?? null) : bitmapData.includedBitmap;
  if (!Array.isArray(bitmap)) {
    return { ok: false, message: `Bitmap data not found for kind '${kind}'.` };
  }
  const storedRoot = kind === 'seen' ? bitmapData.seenBitmapRoot : bitmapData.includedBitmapRoot;
  const journalRoot =
    kind === 'seen' ? finalizationResult.journal.seenBitmapRoot : finalizationResult.journal.includedBitmapRoot;
  if (
    !hasMatchingBitmapRoot({
      bitmap,
      seed: bitmapData.bitmapSeed,
      kind,
      storedRoot,
      journalRoot,
      treeSize: bitmapData.treeSize,
      journalTreeSize: finalizationResult.journal.treeSize,
    })
  ) {
    return { ok: false, message: `Bitmap root mismatch for kind '${kind}'.` };
  }

  const proof = generateBitmapMerkleProof(bitmap, index, { seed: bitmapData.bitmapSeed, kind });
  return {
    ok: true,
    response: {
      leaf: proof.leaf,
      auditPath: proof.auditPath,
    },
  };
}

function admitUserBitmapIndex(
  voting: SessionAdmittedContext['session']['voting'],
  voteIndex: number,
): { ok: true; index: BitmapBitIndex } | { ok: false; response: Response } {
  const index = validateIndex(voteIndex);
  if (index === null) return { ok: false, response: bitmapProofErrorResponse('Invalid or missing index parameter') };
  if (voting.userParticipation.status !== 'cast')
    return { ok: false, response: errorResponse(ErrorCode.USER_NOT_VOTED) };
  if (index !== voting.userParticipation.voteIndex)
    return {
      ok: false,
      response: bitmapProofErrorResponse('Bitmap proof requests are limited to the session user vote.'),
    };
  return { ok: true, index };
}

function bitmapProofResponse(
  responseData: BitmapProofResponse,
  ifNoneMatch: string | undefined,
  index: BitmapBitIndex,
  kind: BitmapKind,
  startTime: number,
): Response {
  // Generate ETag for caching
  const etag = generateETag(responseData);

  // Check for conditional request
  const clientETag = ifNoneMatch ?? null;
  if (matchesIfNoneMatch(clientETag, etag)) {
    // Return 304 Not Modified
    return new Response(null, {
      status: 304,
      headers: getCacheHeaders(etag),
    });
  }

  // Log performance in development
  if (process.env['NODE_ENV'] === 'development') {
    const duration = performance.now() - startTime;
    logger.debug(`[API] Bitmap proof generated in ${duration.toFixed(2)}ms`, {
      index,
      kind,
      leafIndex: index,
      pathLength: responseData.auditPath.length,
      responseSize: JSON.stringify(responseData).length,
    });
  }

  // Return proof with aggressive caching (data is immutable)
  return respondWithRoute(
    currentFinalizationBitmapProofRoute,
    { status: 200, content: 'json', body: { data: responseData } },
    { headers: getCacheHeaders(etag) },
  );
}

function logBitmapProofError(error: unknown, startTime: number): void {
  if (process.env['NODE_ENV'] !== 'test' && process.env['VITEST'] !== 'true') {
    logger.error('[API] Error generating bitmap proof:', {
      error: error instanceof Error ? error.message : 'Unknown error',
      duration: performance.now() - startTime,
    });
  }
}

/**
 * GET /api/sessions/:sessionId/finalizations/current/bitmap-proofs/:kind/:voteIndex
 *
 * Returns Merkle proof for a specific bit in the requested bitmap
 *
 * Path parameters:
 * - voteIndex: The session user's vote index (0-based)
 * - kind: included | seen
 *
 * Response:
 * - leaf: the requested slot value and its independent nonce
 * - auditPath: Merkle proof path to root
 *
 * Privacy warning:
 * Each proof opens only the session user's slot. Sibling openings and the
 * private bitmap seed remain on the server.
 */
/**
 * Return bitmap Merkle proof materials for a specific bit.
 */
export async function getCurrentFinalizationBitmapProofHandler({
  input,
  context,
}: ApiHandlerArguments<typeof currentFinalizationBitmapProofRoute, SessionAdmittedContext>): Promise<Response> {
  const startTime = performance.now();

  try {
    const { session, sessionId, store } = context;
    if (session.finalization?.state.status !== 'succeeded' || !session.finalization.finalizationResult) {
      return bitmapProofErrorResponse('Bitmap proof is unavailable until finalization has completed.');
    }
    const finalizationResult = session.finalization.finalizationResult;

    const { kind } = input.params;
    const admittedIndex = admitUserBitmapIndex(session.voting, input.params.voteIndex);
    if (!admittedIndex.ok) return admittedIndex.response;
    const index = admittedIndex.index;

    // Retrieve session-scoped bitmap data
    const bitmapData = await store.getBitmapData(sessionId, session.finalization.finalizationId);

    if (!bitmapData) {
      return bitmapProofErrorResponse('Bitmap data not found. Ensure finalization has completed.');
    }

    const proofResolution = resolveBitmapProofResponse({
      bitmapData,
      finalizationResult,
      index,
      kind,
    });
    if (!proofResolution.ok) {
      return bitmapProofErrorResponse(proofResolution.message);
    }
    const responseData = proofResolution.response;

    return bitmapProofResponse(responseData, input.headers['If-None-Match'], index, kind, startTime);
  } catch (error) {
    logBitmapProofError(error, startTime);

    return errorResponse(ErrorCode.INTERNAL_ERROR, { details: 'Failed to generate bitmap proof' });
  }
}

// Disable body parsing for GET requests
