import { isNonArrayObject } from './record-guards.js';

/**
 * @typedef {{
 *   readonly imageId: string;
 *   readonly guestElfSha256: string;
 *   readonly risc0Version: string;
 *   readonly guestToolchain: string;
 *   readonly canonicalBuild: string;
 * }} ImageIdMethodMapping
 */

/**
 * @typedef {{
 *   readonly current: string;
 *   readonly mappings: Readonly<Record<string, ImageIdMethodMapping>>;
 * }} ImageIdMapping
 */

class ImageIdMappingValidationError extends Error {
  /**
   * @param {string} message
   */
  constructor(message) {
    super(message);
    this.name = 'ImageIdMappingValidationError';
  }
}

/**
 * @param {unknown} value
 * @param {string} label
 * @returns {Record<string, unknown>}
 */
function requireRecord(value, label) {
  if (!isNonArrayObject(value)) {
    throw new ImageIdMappingValidationError(`${label} must be an object.`);
  }
  return value;
}

/**
 * @param {Record<string, unknown>} value
 * @param {readonly string[]} keys
 * @param {string} label
 */
function requireExactKeys(value, keys, label) {
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  if (actual.length !== expected.length || actual.some((key, index) => key !== expected[index])) {
    throw new ImageIdMappingValidationError(`${label} must contain only the semantic contract keys.`);
  }
}

/**
 * @param {unknown} value
 * @param {string} label
 * @param {RegExp} pattern
 * @returns {string}
 */
function requireString(value, label, pattern) {
  if (typeof value !== 'string' || !pattern.test(value)) {
    throw new ImageIdMappingValidationError(`${label} is invalid.`);
  }
  return value;
}

/**
 * @param {unknown} value
 * @param {string} methodKey
 * @returns {ImageIdMethodMapping}
 */
function parseMethodMapping(value, methodKey) {
  const label = `ImageID method mapping ${methodKey}`;
  const entry = requireRecord(value, label);
  requireExactKeys(entry, ['imageId', 'guestElfSha256', 'risc0Version', 'guestToolchain', 'canonicalBuild'], label);
  return {
    imageId: requireString(entry['imageId'], `${label} imageId`, /^0x[0-9a-f]{64}$/),
    guestElfSha256: requireString(entry['guestElfSha256'], `${label} guestElfSha256`, /^[0-9a-f]{64}$/),
    risc0Version: requireString(entry['risc0Version'], `${label} risc0Version`, /^\d+\.\d+\.\d+$/),
    guestToolchain: requireString(entry['guestToolchain'], `${label} guestToolchain`, /^r0\.\d+\.\d+\.\d+$/),
    canonicalBuild: requireString(
      entry['canonicalBuild'],
      `${label} canonicalBuild`,
      /^(?:[\w-]+\/)+Dockerfile[\w.-]*#[\w-]+$/,
    ),
  };
}

/** @param {unknown} value @returns {ImageIdMapping} */
export function parseImageIdMapping(value) {
  const record = requireRecord(value, 'ImageID mapping');
  requireExactKeys(record, ['current', 'mappings'], 'ImageID mapping');
  const methodKeyPattern = /^[1-9]\d*$/;
  const current = requireString(record['current'], 'ImageID mapping current', methodKeyPattern);
  const rawMappings = requireRecord(record['mappings'], 'ImageID mappings');
  /** @type {Record<string, ImageIdMethodMapping>} */
  const mappings = {};
  for (const [key, entry] of Object.entries(rawMappings)) {
    if (!methodKeyPattern.test(key) || !Number.isSafeInteger(Number(key))) {
      throw new ImageIdMappingValidationError(`ImageID method mapping key ${key} is invalid.`);
    }
    mappings[key] = parseMethodMapping(entry, key);
  }
  if (!Object.hasOwn(mappings, current)) {
    throw new ImageIdMappingValidationError('ImageID mapping current method is missing.');
  }
  return { current, mappings };
}
