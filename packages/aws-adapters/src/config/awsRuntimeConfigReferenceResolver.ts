import { GetParameterCommand, SSMClient } from '@aws-sdk/client-ssm';
import {
  installStaticRuntimeConfigReferenceResolver,
  type RuntimeConfigReferenceName,
} from '@stark-ballot/runtime-config/env/runtimeConfigReferences';
import type { ResolvedRuntimeProfile } from '@stark-ballot/runtime-config/env/runtimeProfile';

type AwsRuntimeReferenceEnvName =
  | 'SESSION_CAPABILITY_SECRET_REF'
  | 'VOTE_SECRET_ENCRYPTION_KEY_REF'
  | 'SESSION_CAPABILITY_TTL_SECONDS_REF'
  | 'TURNSTILE_SECRET_KEY_REF'
  | 'LOG_IP_HASH_SALT_REF'
  | 'EXPECTED_ORIGIN_VERIFY_HEADER_REF';

export type AwsRuntimeEntrypoint =
  | 'public_api'
  | 'finalization_writer'
  | 'proof_dispatcher'
  | 'verification_worker'
  | 'ops_ledger_writer';

interface AwsRuntimeReferenceDescriptor {
  envName: AwsRuntimeReferenceEnvName;
  name: RuntimeConfigReferenceName;
  profileKey:
    | 'sessionCapabilitySecret'
    | 'voteSecretEncryptionKey'
    | 'sessionCapabilityTtlSeconds'
    | 'turnstileSecretKey'
    | 'expectedOriginVerifyHeader'
    | 'logIpHashSalt';
  type: 'SecureString' | 'String';
  targetEnvName?: string;
}

interface AwsSendClient {
  send(command: object): Promise<unknown>;
}

interface AwsRuntimeConfigInvalidNameCollector {
  add(name: AwsRuntimeReferenceEnvName): void;
}

interface AwsRuntimeConfigReferenceResolverOptions {
  profile: ResolvedRuntimeProfile;
  env?: NodeJS.ProcessEnv;
  ssmClient?: AwsSendClient;
  invalidNameCollector?: AwsRuntimeConfigInvalidNameCollector;
}

const TARGET_RUNTIME_REFERENCES: readonly AwsRuntimeReferenceDescriptor[] = [
  {
    envName: 'SESSION_CAPABILITY_SECRET_REF',
    name: 'SESSION_CAPABILITY_SECRET',
    profileKey: 'sessionCapabilitySecret',
    type: 'SecureString',
  },
  {
    envName: 'VOTE_SECRET_ENCRYPTION_KEY_REF',
    name: 'VOTE_SECRET_ENCRYPTION_KEY',
    profileKey: 'voteSecretEncryptionKey',
    type: 'SecureString',
  },
  {
    envName: 'SESSION_CAPABILITY_TTL_SECONDS_REF',
    name: 'SESSION_CAPABILITY_TTL_SECONDS',
    profileKey: 'sessionCapabilityTtlSeconds',
    type: 'String',
  },
  {
    envName: 'TURNSTILE_SECRET_KEY_REF',
    name: 'TURNSTILE_SECRET_KEY',
    profileKey: 'turnstileSecretKey',
    type: 'SecureString',
  },
  {
    envName: 'EXPECTED_ORIGIN_VERIFY_HEADER_REF',
    name: 'EXPECTED_ORIGIN_VERIFY_HEADER',
    profileKey: 'expectedOriginVerifyHeader',
    type: 'SecureString',
    targetEnvName: 'EXPECTED_ORIGIN_VERIFY_HEADER',
  },
  {
    envName: 'LOG_IP_HASH_SALT_REF',
    name: 'LOG_IP_HASH_SALT',
    profileKey: 'logIpHashSalt',
    type: 'SecureString',
    targetEnvName: 'LOG_IP_HASH_SALT',
  },
];

const TARGET_RUNTIME_REFERENCES_BY_ENTRYPOINT: Record<AwsRuntimeEntrypoint, readonly AwsRuntimeReferenceEnvName[]> = {
  public_api: [
    'SESSION_CAPABILITY_SECRET_REF',
    'VOTE_SECRET_ENCRYPTION_KEY_REF',
    'SESSION_CAPABILITY_TTL_SECONDS_REF',
    'TURNSTILE_SECRET_KEY_REF',
    'EXPECTED_ORIGIN_VERIFY_HEADER_REF',
    'LOG_IP_HASH_SALT_REF',
  ],
  finalization_writer: [
    'SESSION_CAPABILITY_SECRET_REF',
    'VOTE_SECRET_ENCRYPTION_KEY_REF',
    'SESSION_CAPABILITY_TTL_SECONDS_REF',
    'EXPECTED_ORIGIN_VERIFY_HEADER_REF',
    'LOG_IP_HASH_SALT_REF',
  ],
  proof_dispatcher: [
    'SESSION_CAPABILITY_SECRET_REF',
    'VOTE_SECRET_ENCRYPTION_KEY_REF',
    'SESSION_CAPABILITY_TTL_SECONDS_REF',
    'EXPECTED_ORIGIN_VERIFY_HEADER_REF',
    'LOG_IP_HASH_SALT_REF',
  ],
  verification_worker: [
    'SESSION_CAPABILITY_SECRET_REF',
    'VOTE_SECRET_ENCRYPTION_KEY_REF',
    'SESSION_CAPABILITY_TTL_SECONDS_REF',
    'EXPECTED_ORIGIN_VERIFY_HEADER_REF',
    'LOG_IP_HASH_SALT_REF',
  ],
  ops_ledger_writer: ['LOG_IP_HASH_SALT_REF'],
};

let preloadPromise: Promise<void> | undefined;
const entrypointPreloadPromises = new Map<AwsRuntimeEntrypoint, Promise<void>>();

function getStringProperty(value: unknown, property: string): string | undefined {
  if (!value || typeof value !== 'object') {
    return undefined;
  }
  const candidate = (value as Record<string, unknown>)[property];
  return typeof candidate === 'string' && candidate.trim().length > 0 ? candidate : undefined;
}

function getNestedStringProperty(value: unknown, first: string, second: string): string | undefined {
  if (!value || typeof value !== 'object') {
    return undefined;
  }
  return getStringProperty((value as Record<string, unknown>)[first], second);
}

async function readParameter(
  client: AwsSendClient,
  descriptor: AwsRuntimeReferenceDescriptor,
  reference: string,
  arnPrefix: string,
): Promise<string> {
  const result = await client.send(
    new GetParameterCommand({ Name: reference, WithDecryption: descriptor.type === 'SecureString' }),
  );
  const name = reference.startsWith('/') ? reference : reference.slice(arnPrefix.length);
  const value = getNestedStringProperty(result, 'Parameter', 'Value');
  if (
    getNestedStringProperty(result, 'Parameter', 'Name') !== name ||
    getNestedStringProperty(result, 'Parameter', 'ARN') !== arnPrefix + name ||
    getNestedStringProperty(result, 'Parameter', 'Type') !== descriptor.type ||
    !value
  ) {
    throw new Error(`${descriptor.envName} requires its target ${descriptor.type} parameter.`);
  }
  return value;
}

async function loadAwsRuntimeConfigReferenceSelection(
  options: AwsRuntimeConfigReferenceResolverOptions,
  selectedEnvNames: readonly AwsRuntimeReferenceEnvName[],
): Promise<void> {
  if (options.profile.target.kind !== 'aws' || options.profile.external.kind !== 'aws') {
    throw new Error('AWS runtime config references require a target AWS runtime profile');
  }
  const external = options.profile.external;
  const env = options.env ?? process.env;
  const selectedNames = new Set(selectedEnvNames);
  const selectedReferences = TARGET_RUNTIME_REFERENCES.filter((descriptor) =>
    selectedNames.has(descriptor.envName),
  ).map((descriptor) => {
    const reference = env[descriptor.envName]?.trim() ?? '';
    if (reference !== external.secretReferences[descriptor.profileKey]) {
      options.invalidNameCollector?.add(descriptor.envName);
      throw new Error(`${descriptor.envName} must match the reference captured by the runtime profile.`);
    }
    return { descriptor, reference };
  });
  const clientConfig = { region: external.region };
  const ssmClient = options.ssmClient ?? new SSMClient(clientConfig);
  const arnPrefix = `arn:aws:ssm:${external.region}:${external.accountId}:parameter`;

  // The entrypoint allowlist bounds concurrency to at most six reads. Drain all
  // reads before rejecting so a retry cannot overlap an unfinished preload.
  const results = await Promise.allSettled(
    selectedReferences.map(async ({ descriptor, reference }) => {
      try {
        const value = await readParameter(ssmClient, descriptor, reference, arnPrefix);
        return { descriptor, reference, value };
      } catch (error) {
        options.invalidNameCollector?.add(descriptor.envName);
        throw error;
      }
    }),
  );
  const resolvedReferences = results.map((result) => {
    if (result.status === 'rejected') throw result.reason;
    return result.value;
  });

  // Publish neither the resolver nor environment values after a partial load.
  installStaticRuntimeConfigReferenceResolver(
    new Map(resolvedReferences.map(({ reference, value }) => [reference, value])),
    {
      expectedAccountId: external.accountId,
      expectedDeploymentEnvironment: options.profile.target.deploymentEnvironment,
      expectedRegion: external.region,
    },
  );
  for (const { descriptor, value } of resolvedReferences) {
    if (descriptor.targetEnvName) env[descriptor.targetEnvName] = value;
  }
}

export async function loadAwsRuntimeConfigReferences(options: AwsRuntimeConfigReferenceResolverOptions): Promise<void> {
  await loadAwsRuntimeConfigReferenceSelection(
    options,
    TARGET_RUNTIME_REFERENCES.map((descriptor) => descriptor.envName),
  );
}

export async function loadAwsRuntimeConfigReferencesForEntrypoint(
  entrypoint: AwsRuntimeEntrypoint,
  options: AwsRuntimeConfigReferenceResolverOptions,
): Promise<void> {
  const env = options.env ?? process.env;
  await loadAwsRuntimeConfigReferenceSelection(
    {
      ...options,
      env,
    },
    TARGET_RUNTIME_REFERENCES_BY_ENTRYPOINT[entrypoint],
  );
}

export async function ensureAwsRuntimeConfigReferencesLoaded(
  entrypoint: AwsRuntimeEntrypoint | undefined,
  options: AwsRuntimeConfigReferenceResolverOptions,
): Promise<void> {
  if (options.profile.target.kind !== 'aws') {
    return;
  }

  if (!entrypoint) {
    preloadPromise ??= loadAwsRuntimeConfigReferences(options).catch((error: unknown) => {
      preloadPromise = undefined;
      throw error;
    });
    await preloadPromise;
    return;
  }

  let entrypointPromise = entrypointPreloadPromises.get(entrypoint);
  if (!entrypointPromise) {
    entrypointPromise = loadAwsRuntimeConfigReferencesForEntrypoint(entrypoint, options).catch((error: unknown) => {
      entrypointPreloadPromises.delete(entrypoint);
      throw error;
    });
    entrypointPreloadPromises.set(entrypoint, entrypointPromise);
  }
  await entrypointPromise;
}

export function resetAwsRuntimeConfigReferenceResolverForTests(): void {
  preloadPromise = undefined;
  entrypointPreloadPromises.clear();
}
