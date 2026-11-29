import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { MockInstance } from 'vitest';
import type { FinalizationWorkItem } from '@stark-ballot/application/finalize/finalization-work-item';
import { publishFinalizeMessageWithRetry } from '@stark-ballot/application/finalize/finalization-queue';
import { logger } from '@stark-ballot/diagnostics/logger';

const message = { sessionId: 'test-session' } as FinalizationWorkItem;

describe('publishFinalizeMessageWithRetry', () => {
  let warnSpy: MockInstance<typeof logger.warn>;

  beforeEach(() => {
    warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    warnSpy.mockRestore();
  });

  it('retries until success', async () => {
    const publish = vi
      .fn()
      .mockRejectedValueOnce(new Error('fail-1'))
      .mockRejectedValueOnce(new Error('fail-2'))
      .mockResolvedValueOnce(undefined);

    await publishFinalizeMessageWithRetry(publish, message, 3);

    expect(publish).toHaveBeenCalledTimes(3);
  });

  it('throws after exhausting attempts', async () => {
    const publish = vi.fn().mockRejectedValue(new Error('fail'));

    await expect(publishFinalizeMessageWithRetry(publish, message, 2)).rejects.toThrow('fail');
    expect(publish).toHaveBeenCalledTimes(2);
  });

  it.each([0, 0.5, NaN, Infinity])('attempts publication once for an invalid limit (%s)', async (limit) => {
    const publish = vi.fn().mockRejectedValue(new Error('fail'));

    await expect(publishFinalizeMessageWithRetry(publish, message, limit)).rejects.toThrow('fail');
    expect(publish).toHaveBeenCalledTimes(1);
  });
});
