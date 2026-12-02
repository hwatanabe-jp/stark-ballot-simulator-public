import { API_ROUTES } from '@stark-ballot/api-contract/routes';
import {
  type VerificationObservationRequest,
  type VerificationObservationResponse,
  type VerificationResourceQuery,
  type VerificationRunResponse,
} from '@stark-ballot/api-contract/schemas/verification';
import {
  ApiClientContractError,
  ApiClientError,
  buildPathSessionHeaders,
  requestJsonRoute,
  type ApiClientRequestOptions,
  type ApiSessionIdentity,
} from './client';

import { VerificationReadFailure, type VerificationReadResult } from './verification-read';
import { readStandardApiErrorCode, readStandardApiErrorMessage } from './responseAdmission';

export async function getVerification(
  identity: ApiSessionIdentity,
  finalizationId: string,
  query: VerificationResourceQuery = {},
  options: ApiClientRequestOptions = {},
): Promise<VerificationReadResult> {
  try {
    const result = await requestJsonRoute(
      API_ROUTES.verification,
      {
        params: { sessionId: identity.sessionId, finalizationId },
        query,
        headers: buildPathSessionHeaders(identity),
      },
      'verification',
      options,
    );
    if (result.body.data.finalizationId !== finalizationId) {
      return new VerificationReadFailure(
        'corrupt',
        finalizationId,
        'Verification response finalization identity mismatch',
        result.status,
      );
    }
    return result.body.data;
  } catch (error) {
    if (error instanceof ApiClientContractError) {
      return new VerificationReadFailure('corrupt', finalizationId, error.message, 200);
    }
    if (error instanceof ApiClientError) {
      const code = readStandardApiErrorCode(error.responseBody);
      const message = readStandardApiErrorMessage(error.responseBody) ?? error.message;
      if (error.status === 404 && code === 'VERIFICATION_NOT_FOUND') {
        return new VerificationReadFailure('unavailable', finalizationId, message, error.status);
      }
      if (error.status === 500 && code === 'INVALID_FINALIZATION_ARTIFACT') {
        return new VerificationReadFailure('corrupt', finalizationId, message, error.status);
      }
    }
    throw error;
  }
}

export async function runVerification(
  identity: ApiSessionIdentity,
  finalizationId: string,
  options: ApiClientRequestOptions = {},
): Promise<VerificationRunResponse['data']> {
  const result = await requestJsonRoute(
    API_ROUTES.runVerification,
    {
      params: { sessionId: identity.sessionId, finalizationId },
      headers: buildPathSessionHeaders(identity),
      body: {},
    },
    'verification run',
    options,
  );
  if (result.body.data.finalizationId !== finalizationId) {
    throw new ApiClientContractError('Verification run response finalization identity mismatch');
  }
  return result.body.data;
}

export async function recordVerificationObservation(
  identity: ApiSessionIdentity,
  finalizationId: string,
  request: VerificationObservationRequest,
  options: ApiClientRequestOptions = {},
): Promise<VerificationObservationResponse['data']> {
  const result = await requestJsonRoute(
    API_ROUTES.recordVerificationObservation,
    {
      params: { sessionId: identity.sessionId, finalizationId },
      headers: buildPathSessionHeaders(identity),
      body: request,
    },
    'verification observation',
    options,
  );
  return result.body.data;
}
