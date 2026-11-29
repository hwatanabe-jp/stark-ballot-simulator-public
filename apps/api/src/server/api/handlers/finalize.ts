import { ErrorCode } from '@stark-ballot/api-contract/errors/apiErrors';
import { createFinalizationRoute } from '@stark-ballot/api-contract/routes';
import type { FinalizeSessionInput } from '@stark-ballot/application/finalize/usecases/finalize-session';
import type { FinalizationDependencies } from '../../composition/finalizationDependencies';
import type { ApiHandlerArguments, RouteBoundResponse, SessionAdmittedContext } from '../context';
import type { FinalizeRateLimitContext } from '../middleware/rateLimit';
import { projectFinalizeSyncPayloadForResponse } from '../utils/finalizationResultProjection';
import { projectStoredFinalizationResource } from '../utils/finalizationStateProjection';
import { respondWithRoute, respondWithRouteError } from '../utils/responseSchema';
import { respondWithApplicationError } from '../utils/applicationErrorResponse';
import type { ResolvedRuntimeProfile } from '@stark-ballot/runtime-config/env/runtimeProfile';

function resolveExecutorModeLabel(profile: ResolvedRuntimeProfile): string {
  if (profile.proof.executor === 'mock') {
    return '[API] Mock zkVM mode (JavaScript, ~100ms)';
  }
  if (profile.proof.evidence === 'development') {
    return '[API] Real zkVM dev mode (Rust binary, ~40ms, Fake receipts)';
  }
  return '[API] Real zkVM production mode (Rust binary, individual status leaves, STARK proofs)';
}

/**
 * Finalize a voting session and trigger verification workflows.
 */
type FinalizeHandlerContext = SessionAdmittedContext & {
  finalizeRateLimit: FinalizeRateLimitContext;
  finalizationDependencies: FinalizationDependencies;
};

export async function finalizeSessionHandler({
  input,
  context,
}: ApiHandlerArguments<typeof createFinalizationRoute, FinalizeHandlerContext>): Promise<
  RouteBoundResponse<typeof createFinalizationRoute>
> {
  const debugFinalize = process.env['DEBUG_FINALIZE'] === '1';
  const { session, sessionId, store, finalizeRateLimit, runtimeProfile } = context;
  const dependencies = context.finalizationDependencies;
  const { clientIp: resolvedClientIp, rateLimiter } = finalizeRateLimit;
  const proofBundleService = dependencies.createProofBundleService(store);

  let expectedImageId: string;
  try {
    expectedImageId = await dependencies.resolveExpectedImageId();
  } catch (error) {
    return respondWithRouteError(createFinalizationRoute, {
      code: ErrorCode.INTERNAL_ERROR,
      status: 500,
      details: { details: error instanceof Error ? error.message : 'Failed to resolve expected ImageID' },
    });
  }

  const publishMaxAttempts = Number(process.env['PROVER_PUBLISH_MAX_ATTEMPTS'] ?? 3);
  const finalizeInputBase = {
    sessionId,
    identity: session.identity,
    voting: session.voting,
    currentFinalization: session.finalization,
    scenarioId: input.body.scenarioId,
    expectedImageId,
    publishMaxAttempts,
    allowDevMode: runtimeProfile.proof.evidence === 'development',
    debugFinalize,
    debugFileStore: process.env['DEBUG_FILE_STORE'] === '1',
    executorModeLabel: resolveExecutorModeLabel(runtimeProfile),
    bitmapProofSource: runtimeProfile.proof.executor === 'mock' ? ('mock' as const) : ('real' as const),
  };
  const finalizeInput: FinalizeSessionInput = {
    ...finalizeInputBase,
    finalizationMode: { kind: runtimeProfile.finalization.mode },
  };

  const usecaseResult = await dependencies.finalizeSession(finalizeInput, {
    store,
    finalizationQueue: dependencies.finalizationQueue,
    proofBundleService,
    getExecutor: dependencies.getExecutor,
    persistAsyncProverInput: dependencies.persistAsyncProverInput,
  });

  if (!usecaseResult.ok) {
    if (usecaseResult.error.kind === 'invalid_image_id') {
      return respondWithRouteError(createFinalizationRoute, {
        code: ErrorCode.INVALID_IMAGE_ID,
        status: 400,
        details: { details: 'Finalization receipt ImageID did not match the expected ImageID' },
      });
    }

    return respondWithApplicationError(createFinalizationRoute, usecaseResult.error);
  }

  await dependencies.recordFinalizeRateLimit(rateLimiter, resolvedClientIp);

  if (usecaseResult.value.kind === 'accepted') {
    const resource = await projectStoredFinalizationResource(store, sessionId, usecaseResult.value.record);

    return respondWithRoute(
      createFinalizationRoute,
      {
        status: 202,
        content: 'json',
        body: { data: resource },
      },
      {
        headers: {
          'Cache-Control': 'no-store',
        },
      },
    );
  }

  return respondWithRoute(
    createFinalizationRoute,
    {
      status: 200,
      content: 'json',
      body: {
        data: projectFinalizeSyncPayloadForResponse(usecaseResult.value.payload),
      },
    },
    {
      headers: {
        'Cache-Control': 'no-store',
      },
    },
  );
}
