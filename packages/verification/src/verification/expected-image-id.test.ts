import committedMapping from '../../../../public/imageId-mapping.json';
import { expect, it, vi } from 'vitest';
import { CURRENT_METHOD_VERSION } from '@stark-ballot/zkvm-contract/zkvm/types';
import { resolveExpectedImageId } from './expected-image-id';

it('resolves the supported method from the supplied artifact', async () => {
  const load = vi.fn().mockResolvedValue(committedMapping);
  expect(committedMapping.current).toBe(String(CURRENT_METHOD_VERSION));
  await expect(resolveExpectedImageId(load)).resolves.toBe(committedMapping.mappings['15'].imageId);
  expect(load).toHaveBeenCalledOnce();
});

it('rejects an unsupported method even if the mapping contains it', async () => {
  const load = vi.fn().mockResolvedValue({ current: '14', mappings: { '14': committedMapping.mappings['15'] } });
  await expect(resolveExpectedImageId(load, 14)).rejects.toThrow('Unsupported method version');
});

it('propagates a missing or invalid mapping', async () => {
  await expect(resolveExpectedImageId(vi.fn().mockRejectedValue(new Error('mapping missing')))).rejects.toThrow(
    'mapping missing',
  );
  await expect(resolveExpectedImageId(vi.fn().mockResolvedValue({}))).rejects.toThrow();
});
