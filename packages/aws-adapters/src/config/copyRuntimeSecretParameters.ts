import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { SecretsManagerClient, GetSecretValueCommand } from '@aws-sdk/client-secrets-manager';
import { SSMClient, GetParameterCommand, PutParameterCommand } from '@aws-sdk/client-ssm';

const suffixes = [
  'session-capability-secret',
  'vote-secret-encryption-key',
  'turnstile-secret-key',
  'expected-origin-verify-header',
  'log-ip-hash-salt',
] as const;

interface CopyTarget {
  region: string;
  account: string;
  prefix: string;
  profile: string;
  overwrite: boolean;
}

function clients({ profile, region }: CopyTarget) {
  const options = { region, profile };
  const source = new SecretsManagerClient(options);
  const destination = new SSMClient(options);
  return {
    readSource: (name: string) =>
      source.send(new GetSecretValueCommand({ SecretId: name, VersionStage: 'AWSCURRENT' })),
    put: (name: string, value: string, overwrite: boolean) =>
      destination.send(
        new PutParameterCommand({
          Name: name,
          Value: value,
          Type: 'SecureString',
          Tier: 'Standard',
          KeyId: 'alias/aws/ssm',
          Overwrite: overwrite,
        }),
      ),
    readParameter: (name: string) => destination.send(new GetParameterCommand({ Name: name, WithDecryption: true })),
  };
}

export async function copyRuntimeSecretParameters(
  target: CopyTarget,
  report: (line: string) => void = (line) => process.stdout.write(line + '\n'),
): Promise<void> {
  const aws = clients(target);
  async function readSource(name: string): Promise<string> {
    const source = await aws.readSource(name);
    const prefix = `arn:aws:secretsmanager:${target.region}:${target.account}:secret:${name}-`;
    if (
      source.Name !== name ||
      !source.ARN?.startsWith(prefix) ||
      !/^[A-Za-z0-9]{6}$/u.test(source.ARN.slice(prefix.length)) ||
      !source.VersionStages?.includes('AWSCURRENT') ||
      !source.SecretString ||
      Buffer.byteLength(source.SecretString) > 4096
    ) {
      throw new Error('The current target secret must contain text that fits a standard parameter.');
    }
    return source.SecretString;
  }
  for (const suffix of suffixes) {
    const name = target.prefix + '/' + suffix;
    const value = await readSource(name);
    const put = await aws.put(name, value, target.overwrite);
    const current = await readSource(name);
    const { Parameter: result } = await aws.readParameter(name);
    const matches =
      put.Tier === 'Standard' &&
      typeof put.Version === 'number' &&
      result?.Version === put.Version &&
      result.Name === name &&
      result.ARN === `arn:aws:ssm:${target.region}:${target.account}:parameter${name}` &&
      result.Type === 'SecureString' &&
      result.Value === current &&
      current === value;
    report(`${name} ${matches ? 'match' : 'differs'}`);
    if (!matches) throw new Error('Read-back differs.');
  }
}

function isCopyTarget(input: unknown): input is CopyTarget {
  return (
    typeof input === 'object' &&
    input !== null &&
    'region' in input &&
    typeof input.region === 'string' &&
    'account' in input &&
    typeof input.account === 'string' &&
    /^[0-9]{12}$/u.test(input.account) &&
    'prefix' in input &&
    typeof input.prefix === 'string' &&
    'profile' in input &&
    typeof input.profile === 'string' &&
    'overwrite' in input &&
    typeof input.overwrite === 'boolean'
  );
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    const input: unknown = JSON.parse(readFileSync(0, 'utf8'));
    if (!isCopyTarget(input)) throw new Error('Expected registered target coordinates.');
    await copyRuntimeSecretParameters(input);
  } catch {
    process.exitCode = 1;
  }
}
