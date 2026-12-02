import {
  availableVerificationResourceSchema,
  type VerificationResource,
} from '@stark-ballot/api-contract/schemas/verification';

// These terminal read outcomes live only in the browser's in-memory view and poll snapshots.
export class VerificationReadFailure {
  readonly availability: 'unavailable' | 'corrupt';
  readonly finalizationId: string;
  readonly message: string;
  readonly responseStatus: number;

  constructor(
    availability: 'unavailable' | 'corrupt',
    finalizationId: string,
    message: string,
    responseStatus: number,
  ) {
    this.availability = availability;
    this.finalizationId = finalizationId;
    this.message = message;
    this.responseStatus = responseStatus;
  }
}

export type VerificationReadResult = VerificationResource | VerificationReadFailure;

export function admitVerificationResourceSnapshot(
  input: unknown,
  expectedFinalizationId: string,
): VerificationReadResult {
  if (input instanceof VerificationReadFailure && input.finalizationId === expectedFinalizationId) return input;
  const parsed = availableVerificationResourceSchema.safeParse(input);
  if (!parsed.success) {
    const issue = parsed.error.issues[0]?.message ?? 'schema validation failed';
    return new VerificationReadFailure(
      'corrupt',
      expectedFinalizationId,
      `Invalid verification snapshot: ${issue}`,
      200,
    );
  }
  if (parsed.data.finalizationId !== expectedFinalizationId) {
    return new VerificationReadFailure(
      'corrupt',
      expectedFinalizationId,
      'Verification snapshot finalization identity mismatch',
      200,
    );
  }
  return parsed.data;
}
