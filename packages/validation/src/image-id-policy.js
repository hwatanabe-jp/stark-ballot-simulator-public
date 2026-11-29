import { parseImageIdMapping } from './image-id-mapping.js';

/** @param {unknown} mapping @param {number} [methodVersion] @returns {string} */
export function resolveExpectedImageIdFromMapping(mapping, methodVersion) {
  const parsed = parseImageIdMapping(mapping);
  const key = methodVersion === undefined ? parsed.current : String(methodVersion);
  const entry = parsed.mappings[key];
  if (!Object.hasOwn(parsed.mappings, key) || !entry) throw new Error(`Unknown method version: ${key}`);
  return entry.imageId;
}
