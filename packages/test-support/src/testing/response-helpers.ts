import { ErrorCode } from '@stark-ballot/api-contract/errors/apiErrors';
import { getObjectProperty, getStringProperty, isNonNullObject } from '@stark-ballot/validation/unknown-value-guards';

// Messages of this type are suitable for the authenticated proof's build log.
export class SmokeCheckError extends Error {}

export function describeApiErrorCode(code: string | null | undefined): string {
  if (!code) return '<none>';
  return Object.values(ErrorCode).some((known) => known === code) ? code : '<unrecognized>';
}

// Schema messages can quote input. Select the field path without its value.
export function describeResponseSchemaIssue(
  issue: { message: string; path: readonly (string | number)[] } | undefined,
): string {
  if (!issue) return 'schema validation failed';
  if (issue.message === 'Unrecognized key') return 'unexpected response field';
  return 'schema violation at ' + (issue.path.join('.') || '<root>');
}

interface JsonResponseLike {
  json(): Promise<unknown>;
}

export async function readJsonRecord(response: JsonResponseLike, label = 'response'): Promise<Record<string, unknown>> {
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new SmokeCheckError(`${label}: expected a readable JSON response, observed a read or parse failure`);
  }
  if (!isNonNullObject(payload))
    throw new SmokeCheckError(
      `Expected ${label} to be a record, observed ${payload === null ? 'null' : typeof payload}`,
    );
  return payload;
}

export function requireDataRecord(payload: Record<string, unknown>, label = 'data'): Record<string, unknown> {
  const data = getObjectProperty(payload, 'data');
  if (!data) {
    throw new Error(`Expected ${label} to be present`);
  }
  return data;
}

export function getApiErrorCode(payload: unknown): string | undefined {
  return getStringProperty(getObjectProperty(payload, 'error'), 'code');
}
