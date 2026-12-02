import { randomUUID } from 'node:crypto';
import {
  GetSecretValueCommand,
  type GetSecretValueCommandOutput,
  SecretsManagerClient,
} from '@aws-sdk/client-secrets-manager';
import {
  GetParameterCommand,
  type GetParameterCommandOutput,
  PutParameterCommand,
  type PutParameterCommandOutput,
  SSMClient,
} from '@aws-sdk/client-ssm';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { copyRuntimeSecretParameters } from './copyRuntimeSecretParameters';

const target = {
  region: 'ap-northeast-1',
  account: '1'.repeat(12),
  prefix: '/target/app/secrets',
  profile: 'test',
  overwrite: false,
};

function fixture(fault = '') {
  const value = ' \n' + randomUUID() + 'あ\t';
  let reads = 0;
  const report = vi.fn();
  const source: { send(command: GetSecretValueCommand): Promise<GetSecretValueCommandOutput> } =
    SecretsManagerClient.prototype;
  const destination: {
    send(
      command: GetParameterCommand | PutParameterCommand,
    ): Promise<GetParameterCommandOutput | PutParameterCommandOutput>;
  } = SSMClient.prototype;
  vi.spyOn(source, 'send').mockImplementation(async (command) => {
    if (!(command instanceof GetSecretValueCommand)) throw new Error('Expected a secret read.');
    const name = command.input.SecretId;
    expect(command.input.VersionStage).toBe('AWSCURRENT');
    reads++;
    return {
      $metadata: {},
      Name: name,
      ARN: `arn:aws:secretsmanager:${target.region}:${target.account}:secret:${name}-Aa00Bb`,
      VersionStages: ['AWSCURRENT'],
      SecretString: fault === 'size' ? 'あ'.repeat(1400) : fault === 'rotation' && reads > 1 ? value + ' ' : value,
    };
  });
  const send = vi.spyOn(destination, 'send').mockImplementation(async (command) => {
    if (command instanceof PutParameterCommand) {
      expect(command.input).toEqual({
        Name: expect.stringMatching(/^\/target\/app\/secrets\//),
        Value: value,
        Type: 'SecureString',
        Tier: 'Standard',
        KeyId: 'alias/aws/ssm',
        Overwrite: fault === 'overwrite',
      });
      if (fault === 'existing') throw new Error('ParameterAlreadyExists');
      return { $metadata: {}, Version: 1, Tier: 'Standard' };
    }
    if (!(command instanceof GetParameterCommand)) throw new Error('Expected a parameter read.');
    const name = command.input.Name;
    expect(command.input.WithDecryption).toBe(true);
    return {
      $metadata: {},
      Parameter: {
        Name: name,
        ARN: `arn:aws:ssm:${target.region}:${target.account}:parameter${name}`,
        Version: 1,
        Type: fault === 'type' ? 'String' : 'SecureString',
        Value: fault === 'value' ? value.trim() : value,
      },
    };
  });
  return {
    run: () => copyRuntimeSecretParameters({ ...target, overwrite: fault === 'overwrite' }, report),
    send,
    report,
  };
}

describe('runtime secret copy', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });
  it.each(['', 'overwrite'])('verifies exact bytes for each target name with overwrite mode %s', async (fault) => {
    const { run, report, send } = fixture(fault);
    await run();
    expect(send).toHaveBeenCalledTimes(10);
    expect(report.mock.calls.flat()).toEqual(
      [
        'session-capability-secret',
        'vote-secret-encryption-key',
        'turnstile-secret-key',
        'expected-origin-verify-header',
        'log-ip-hash-salt',
      ].map((s) => target.prefix + '/' + s + ' match'),
    );
  });
  it('refuses an existing parameter without overwrite', async () => {
    const { run, report } = fixture('existing');
    await expect(run()).rejects.toThrow('ParameterAlreadyExists');
    expect(report).not.toHaveBeenCalled();
  });
  it('checks UTF-8 size before writing', async () => {
    const { run, send } = fixture('size');
    await expect(run()).rejects.toThrow('standard parameter');
    expect(send).not.toHaveBeenCalled();
  });
  it.each(['type', 'value', 'rotation'])('stops at the first differing %s', async (fault) => {
    const { run, report, send } = fixture(fault);
    await expect(run()).rejects.toThrow('Read-back differs.');
    expect(send).toHaveBeenCalledTimes(2);
    expect(report.mock.calls.flat()).toEqual([target.prefix + '/session-capability-secret differs']);
  });
});
