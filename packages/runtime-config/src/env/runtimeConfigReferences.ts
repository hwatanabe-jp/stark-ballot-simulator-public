import { isUnresolvedRuntimeSecretPlaceholder } from '@stark-ballot/runtime-config/env/runtimeSecretPlaceholders';
import { RuntimeConfigValidationError } from '@stark-ballot/runtime-config/env/configValidationError';

export type RuntimeConfigReferenceName =
  | 'SESSION_CAPABILITY_SECRET'
  | 'VOTE_SECRET_ENCRYPTION_KEY'
  | 'SESSION_CAPABILITY_TTL_SECONDS'
  | 'TURNSTILE_SECRET_KEY'
  | 'LOG_IP_HASH_SALT'
  | 'EXPECTED_ORIGIN_VERIFY_HEADER'
  | 'VITE_TURNSTILE_SITE_KEY';

type RuntimeConfigReferenceEnvName = `${RuntimeConfigReferenceName}_REF`;

interface RuntimeConfigReference {
  name: RuntimeConfigReferenceName;
  reference: string;
}

interface RuntimeConfigReferenceResolver {
  resolve(reference: RuntimeConfigReference): string | undefined;
}

interface RuntimeConfigReferenceValidationOptions {
  expectedAccountId?: string;
  expectedDeploymentEnvironment: 'develop' | 'main';
  expectedRegion?: string;
}

interface BoundRuntimeConfigReferenceResolver {
  readonly resolver: RuntimeConfigReferenceResolver;
  readonly validationOptions: Readonly<RuntimeConfigReferenceValidationOptions>;
}

let activeResolver: BoundRuntimeConfigReferenceResolver | undefined;

const TARGET_RUNTIME_REFERENCE_IDENTITIES = [
  { accountAlias: 'stark-dev', deploymentEnvironment: 'develop' },
  { accountAlias: 'stark-prod', deploymentEnvironment: 'main' },
] as const;

const TARGET_RUNTIME_REFERENCE_SUFFIXES: Record<RuntimeConfigReferenceName, string> = {
  SESSION_CAPABILITY_SECRET: 'secrets/session-capability-secret',
  VOTE_SECRET_ENCRYPTION_KEY: 'secrets/vote-secret-encryption-key',
  SESSION_CAPABILITY_TTL_SECONDS: 'config/session-capability-ttl-seconds',
  TURNSTILE_SECRET_KEY: 'secrets/turnstile-secret-key',
  LOG_IP_HASH_SALT: 'secrets/log-ip-hash-salt',
  EXPECTED_ORIGIN_VERIFY_HEADER: 'secrets/expected-origin-verify-header',
  VITE_TURNSTILE_SITE_KEY: 'config/vite-turnstile-site-key',
};

function referenceEnvName(name: RuntimeConfigReferenceName): RuntimeConfigReferenceEnvName {
  return `${name}_REF`;
}

function referenceConfigError(name: RuntimeConfigReferenceName, message: string): RuntimeConfigValidationError {
  return new RuntimeConfigValidationError([referenceEnvName(name)], undefined, message);
}

function expectedRuntimeConfigReferencePaths(
  name: RuntimeConfigReferenceName,
  options: RuntimeConfigReferenceValidationOptions,
): string[] {
  const identities = TARGET_RUNTIME_REFERENCE_IDENTITIES.filter(
    (identity) => identity.deploymentEnvironment === options.expectedDeploymentEnvironment,
  );
  const suffix = TARGET_RUNTIME_REFERENCE_SUFFIXES[name];
  return identities.map(
    (identity) => `/stark-ballot-simulator/${identity.accountAlias}/${identity.deploymentEnvironment}/app/${suffix}`,
  );
}

function formatExpectedReferencePaths(paths: readonly string[]): string {
  return paths.length === 1 ? (paths[0] ?? '') : `one of ${paths.join(', ')}`;
}

function assertExpectedReferencePath(
  name: RuntimeConfigReferenceName,
  actualPath: string,
  expectedPaths: string[],
): void {
  if (!expectedPaths.includes(actualPath)) {
    throw referenceConfigError(name, `${name}_REF must reference ${formatExpectedReferencePaths(expectedPaths)}.`);
  }
}

export function validateRuntimeConfigReferenceSource(
  name: RuntimeConfigReferenceName,
  rawReference: string | undefined,
  options: RuntimeConfigReferenceValidationOptions,
): string {
  const value = rawReference?.trim();
  if (!value) {
    throw referenceConfigError(name, `${name}_REF must be set to an SSM parameter path or ARN.`);
  }
  if (isUnresolvedRuntimeSecretPlaceholder(value)) {
    throw referenceConfigError(name, `${name}_REF must not be an unresolved runtime secret placeholder.`);
  }

  const lowered = value.toLowerCase();
  if (
    lowered.includes('amplify') ||
    lowered.includes('legacy') ||
    lowered.includes('placeholder') ||
    lowered.startsWith('change-me')
  ) {
    throw referenceConfigError(name, `${name}_REF must reference a target-account SSM source.`);
  }

  const expectedPaths = expectedRuntimeConfigReferencePaths(name, options);
  if (value.startsWith('/')) {
    assertExpectedReferencePath(name, value, expectedPaths);
    return value;
  }

  validateRuntimeReferenceArn(name, value, options, expectedPaths);
  return value;
}

function validateRuntimeReferenceArn(
  name: RuntimeConfigReferenceName,
  value: string,
  options: RuntimeConfigReferenceValidationOptions,
  expectedPaths: string[],
): void {
  const match = /^arn:aws:ssm:([^:]+):([0-9]{12}):parameter(\/.+)$/.exec(value);
  if (!match?.[1] || !match[2] || !match[3]) {
    throw referenceConfigError(name, `${name}_REF must be an absolute SSM parameter path or ARN.`);
  }
  const [, region, accountId, parameterPath] = match;
  if (options.expectedRegion && region !== options.expectedRegion) {
    throw referenceConfigError(name, `${name}_REF region must match AWS_REGION/AWS_DEFAULT_REGION.`);
  }
  if (options.expectedAccountId && accountId !== options.expectedAccountId) {
    throw referenceConfigError(name, `${name}_REF account must match AWS_ACCOUNT_ID.`);
  }
  assertExpectedReferencePath(name, parameterPath, expectedPaths);
}

function normalizeReference(
  reference: RuntimeConfigReference,
  validationOptions: RuntimeConfigReferenceValidationOptions,
): RuntimeConfigReference {
  if (!reference.reference.trim()) {
    throw referenceConfigError(reference.name, `${reference.name}_REF must be set before resolving ${reference.name}.`);
  }

  const value = validateRuntimeConfigReferenceSource(reference.name, reference.reference, validationOptions);
  return { name: reference.name, reference: value };
}

export function setRuntimeConfigReferenceResolver(
  resolver: RuntimeConfigReferenceResolver,
  validationOptions: RuntimeConfigReferenceValidationOptions,
): void {
  activeResolver = {
    resolver,
    validationOptions: Object.freeze({ ...validationOptions }),
  };
}

export function clearRuntimeConfigReferenceResolver(): void {
  activeResolver = undefined;
}

export function installStaticRuntimeConfigReferenceResolver(
  values: ReadonlyMap<string, string>,
  validationOptions: RuntimeConfigReferenceValidationOptions,
): void {
  setRuntimeConfigReferenceResolver(
    {
      resolve(reference) {
        return values.get(reference.reference);
      },
    },
    validationOptions,
  );
}

export function resolveRuntimeConfigReference(reference: RuntimeConfigReference): string {
  if (!activeResolver) {
    throw referenceConfigError(
      reference.name,
      `${reference.name}_REF is configured but no target runtime resolver returned a value.`,
    );
  }
  const normalized = normalizeReference(reference, activeResolver.validationOptions);
  const resolved = activeResolver.resolver.resolve(normalized)?.trim();

  if (!resolved) {
    throw referenceConfigError(
      normalized.name,
      `${normalized.name}_REF is configured but no target runtime resolver returned a value.`,
    );
  }
  if (resolved === normalized.reference || isUnresolvedRuntimeSecretPlaceholder(resolved)) {
    throw referenceConfigError(
      normalized.name,
      `${normalized.name}_REF resolved to an unresolved or invalid ${normalized.name} value.`,
    );
  }

  return resolved;
}
