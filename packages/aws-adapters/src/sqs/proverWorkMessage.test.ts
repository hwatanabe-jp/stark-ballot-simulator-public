import { describe, it, expect } from 'vitest';
import { PROVER_WORK_RECORD_TYPE, parseProverWorkMessage } from '@stark-ballot/aws-adapters/sqs/proverWorkMessage';

const scenarioContext = {
  scenarios: [],
  tamperMode: 'none',
  claimedCounts: { A: 1, B: 0, C: 0, D: 0, E: 0 },
  claimedTotalVotes: 1,
  summary: {
    ignoredCount: 0,
    recountedCount: 0,
    userRecountChoice: null,
  },
} as const;

const commonMessage = {
  recordType: PROVER_WORK_RECORD_TYPE,
  sessionId: 'f4a2476f-21f3-4dde-8bc9-47cb0e606f3a',
  finalizationId: '01HVN5WA1CEH94868G90QGJ7HX',
  queuedAtMs: 1730000000000,
  expectedImageId: '0x' + '1'.repeat(64),
  scenarios: [],
  simulateTampering: false,
  scenarioContext,
} as const;

function s3Message(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    ...commonMessage,
    inputSource: 's3',
    inputS3Key: 'sessions/f4a2476f-21f3-4dde-8bc9-47cb0e606f3a/01HVN5WA1CEH94868G90QGJ7HX/input.json',
    outputS3Prefix: 'sessions/f4a2476f-21f3-4dde-8bc9-47cb0e606f3a/01HVN5WA1CEH94868G90QGJ7HX',
    bundleS3Key: 'sessions/f4a2476f-21f3-4dde-8bc9-47cb0e606f3a/01HVN5WA1CEH94868G90QGJ7HX/bundle.zip',
    ...overrides,
  };
}

describe('parseProverWorkMessage', () => {
  it.each(['contractGeneration', 'zkvmInput', 'electionConfig', 'zkvmInputCommitment'])(
    'rejects an unexpected S3 record field %s',
    (field) => {
      expect(() => parseProverWorkMessage(s3Message({ [field]: {} }))).toThrow(/unsupported field/);
    },
  );

  it.each(['scenarios', 'simulateTampering', 'scenarioContext', 'inputSource'])(
    'requires the queue record field %s',
    (field) => {
      const raw = s3Message();
      delete raw[field];
      expect(() => parseProverWorkMessage(raw)).toThrow();
    },
  );

  it('rejects an unknown queue record type', () => {
    expect(() => parseProverWorkMessage(s3Message({ recordType: 'v1.0' }))).toThrow(/recordType/);
  });

  it('normalizes the expected ImageID', () => {
    const parsed = parseProverWorkMessage(s3Message({ expectedImageId: 'A'.repeat(64) }));
    expect(parsed.expectedImageId).toBe('0x' + 'a'.repeat(64));
  });

  it('creates a fresh scenarios array for each parse', () => {
    const raw = s3Message();

    const first = parseProverWorkMessage(raw);
    const second = parseProverWorkMessage(raw);

    expect(first.scenarios).not.toBe(second.scenarios);

    first.scenarios.push('S1');

    expect(second.scenarios).toEqual([]);
    expect(parseProverWorkMessage(raw).scenarios).toEqual([]);
  });

  it('accepts target S3 artifact keys without inline private prover input', () => {
    const parsed = parseProverWorkMessage(s3Message());

    expect(parsed.inputSource).toBe('s3');
    expect(parsed.inputS3Key).toBe(
      'sessions/f4a2476f-21f3-4dde-8bc9-47cb0e606f3a/01HVN5WA1CEH94868G90QGJ7HX/input.json',
    );
    expect(parsed.outputS3Prefix).toBe('sessions/f4a2476f-21f3-4dde-8bc9-47cb0e606f3a/01HVN5WA1CEH94868G90QGJ7HX');
    expect(parsed.bundleS3Key).toBe(
      'sessions/f4a2476f-21f3-4dde-8bc9-47cb0e606f3a/01HVN5WA1CEH94868G90QGJ7HX/bundle.zip',
    );
    expect(parsed).not.toHaveProperty('zkvmInput');
    expect(parsed).not.toHaveProperty('electionConfig');
  });

  it.each(['bad/segment-123', 'bad.segment-123', 'https://example.invalid/execution'])(
    'rejects unsafe finalizationId segment %s',
    (finalizationId) => {
      const raw = s3Message({
        finalizationId,
        inputS3Key: `sessions/f4a2476f-21f3-4dde-8bc9-47cb0e606f3a/${finalizationId}/input.json`,
        outputS3Prefix: `sessions/f4a2476f-21f3-4dde-8bc9-47cb0e606f3a/${finalizationId}`,
        bundleS3Key: `sessions/f4a2476f-21f3-4dde-8bc9-47cb0e606f3a/${finalizationId}/bundle.zip`,
      });

      expect(() => parseProverWorkMessage(raw)).toThrow(/finalizationId/i);
    },
  );

  it('rejects invalid imageId length', () => {
    const invalid = s3Message({
      expectedImageId: '0x1234',
    });

    expect(() => parseProverWorkMessage(invalid)).toThrow(/expectedImageId/i);
  });
});
