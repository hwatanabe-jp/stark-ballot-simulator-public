import type { FinalizationRecord } from '@stark-ballot/application/finalize/finalization-record';
import { admitPersistedFinalizationBitmapData } from '@stark-ballot/application/finalize/finalization-bitmap-admission';
import type { SessionId } from '@stark-ballot/domain/types/identifiers';
import type { ApiContextStore } from '../context';
import { projectFinalizationResultForPublicResponse } from './finalizationResultProjection';
import type { FinalizationState } from '@stark-ballot/application/finalize/finalization-types';
import type { FinalizationResource, FinalizationResult } from '@stark-ballot/api-contract/schemas/finalizations';
import type { AwsFinalizationRuntimeState } from '@stark-ballot/aws-adapters/finalize/finalizationRuntimeStore';
import { omitUndefinedProperties } from '@stark-ballot/validation/definedProperties';

export function projectFinalizationResourceForPublicResponse(params: {
  state: AwsFinalizationRuntimeState | FinalizationState;
  result?: FinalizationResult;
}): FinalizationResource {
  const { state, result } = params;
  const common = {
    finalizationId: state.finalizationId,
    queuedAtMs: state.queuedAtMs,
  };

  switch (state.status) {
    case 'pending':
      return {
        ...common,
        status: 'pending',
      };
    case 'running':
      return {
        ...common,
        status: 'running',
        startedAtMs: state.startedAtMs,
      };
    case 'succeeded':
      if (!result) {
        throw new Error('Succeeded finalization requires a canonical public result');
      }
      return {
        ...common,
        status: 'succeeded',
        startedAtMs: state.startedAtMs,
        completedAtMs: state.completedAtMs,
        result,
      };
    case 'failed':
      return {
        ...common,
        status: 'failed',
        ...omitUndefinedProperties({ startedAtMs: state.startedAtMs }),
        failedAtMs: state.failedAtMs,
        error: {
          code: state.error.code,
          message: state.error.message,
        },
      };
    case 'timeout':
      return {
        ...common,
        status: 'timeout',
        ...omitUndefinedProperties({ startedAtMs: state.startedAtMs }),
        timeoutAtMs: state.timeoutAtMs,
      };
  }
}

export async function projectStoredFinalizationResource(
  store: ApiContextStore,
  sessionId: SessionId,
  record: FinalizationRecord,
): Promise<FinalizationResource> {
  const finalizationState = record.state;
  if (record.sessionId !== sessionId || record.finalizationId !== finalizationState.finalizationId) {
    throw new Error('Stored finalization identity mismatch');
  }
  if (finalizationState.status === 'succeeded') {
    if (!record.finalizationResult || record.finalizationResult.finalizationId !== record.finalizationId) {
      throw new Error('Succeeded finalization is missing canonical result authority');
    }
    const [verificationRecord, deliveryMetadata, persistedBitmapData] = await Promise.all([
      store.getVerificationResultRecord(sessionId, finalizationState.finalizationId),
      store.getAwsVerificationDeliveryMetadata(sessionId, finalizationState.finalizationId),
      store.getBitmapData(sessionId, finalizationState.finalizationId),
    ]);
    const bitmapData = admitPersistedFinalizationBitmapData(record, persistedBitmapData);
    const result = projectFinalizationResultForPublicResponse(record.finalizationResult, undefined, {
      ...omitUndefinedProperties({ verificationResult: verificationRecord?.verificationResult }),
      ...omitUndefinedProperties({ deliveryMetadata }),
      ...omitUndefinedProperties({ bitmapData: bitmapData ?? undefined }),
    });
    return projectFinalizationResourceForPublicResponse({ state: finalizationState, result });
  }
  return projectFinalizationResourceForPublicResponse({ state: finalizationState });
}
