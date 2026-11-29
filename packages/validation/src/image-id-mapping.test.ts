import { describe, expect, it } from 'vitest';
import { parseImageIdMapping } from './image-id-mapping.js';
import { resolveExpectedImageIdFromMapping } from './image-id-policy.js';

const method = {
  imageId: `0x${'a'.repeat(64)}`,
  guestElfSha256: 'b'.repeat(64),
  risc0Version: '3.1.0',
  guestToolchain: 'r0.1.97.0',
  canonicalBuild: 'infra/docker/Dockerfile.prover#canonical-build',
};

describe('ImageID mapping', () => {
  const mapping = { current: '15', mappings: { '15': method, '16': { ...method, imageId: `0x${'c'.repeat(64)}` } } };
  it('resolves exactly the entry for the requested method', () => {
    expect(resolveExpectedImageIdFromMapping(mapping)).toBe(method.imageId);
    expect(resolveExpectedImageIdFromMapping(mapping, 16)).toBe(mapping.mappings['16'].imageId);
    expect(() => resolveExpectedImageIdFromMapping(mapping, 14)).toThrow('Unknown method version');
  });

  it.each([
    { ...mapping, current: '17' },
    { ...mapping, mappings: { '015': method } },
    { ...mapping, metadata: {} },
    { ...mapping, mappings: { '15': { methodVersion: 15, variants: { default: { state: 'unconfirmed' } } } } },
    ...Object.keys(method).map((key) => ({ ...mapping, mappings: { '15': { ...method, [key]: 'invalid' } } })),
  ])('rejects missing methods and malformed evidence', (invalid) => {
    expect(() => parseImageIdMapping(invalid)).toThrow();
  });
});
