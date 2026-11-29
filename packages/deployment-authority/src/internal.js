const GIT_COMMIT_SHA_PATTERN = /^[0-9a-f]{40}$/u;
const SHA256_PATTERN = /^[0-9a-f]{64}$/u;
const GROUPED_LOWERCASE_UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const ACCOUNT_ID_PATTERN = /^[0-9]{12}$/u;

/**
 * Freeze admitted acyclic records and arrays, including children of a frozen
 * shell. Callable ports pass through unchanged.
 *
 * @template T
 * @param {T} value
 * @returns {import('./canonical-json-value.js').ReadonlyData<T>}
 */
export function deepFreeze(value) {
  if (typeof value !== 'object' || value === null) {
    return /** @type {import('./canonical-json-value.js').ReadonlyData<T>} */ (value);
  }
  for (const nested of Object.values(value)) {
    deepFreeze(nested);
  }
  return /** @type {import('./canonical-json-value.js').ReadonlyData<T>} */ (Object.freeze(value));
}

/** @param {unknown} value @returns {value is Record<string, unknown>} */
function isPlainRecord(value) {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/** @param {unknown} value @param {string} label @returns {Record<string, unknown>} */
export function requireRecord(value, label) {
  if (!isPlainRecord(value)) {
    throw new Error(`${label} must be an object`);
  }
  return value;
}

/**
 * @param {unknown} value
 * @param {readonly string[]} expectedKeys
 * @param {string} label
 * @returns {Record<string, unknown>}
 */
export function requireExactKeys(value, expectedKeys, label) {
  const record = requireRecord(value, label);
  const ownKeys = Reflect.ownKeys(record);
  const actual = [];
  let admitsOnlyEnumerableStringDataProperties = true;
  for (const key of ownKeys) {
    const descriptor = Object.getOwnPropertyDescriptor(record, key);
    if (
      typeof key !== 'string' ||
      descriptor === undefined ||
      descriptor.enumerable !== true ||
      !Object.hasOwn(descriptor, 'value')
    ) {
      admitsOnlyEnumerableStringDataProperties = false;
      continue;
    }
    actual.push(key);
  }
  actual.sort();
  const expected = [...expectedKeys].sort();
  if (
    !admitsOnlyEnumerableStringDataProperties ||
    actual.length !== expected.length ||
    actual.some((key, index) => key !== expected[index])
  ) {
    throw new Error(`${label} must contain exactly ${expected.join(', ')}`);
  }
  return record;
}

/** @param {string} value @returns {boolean} */
function hasControlCharacter(value) {
  return [...value].some((character) => {
    const codePoint = character.codePointAt(0);
    return codePoint !== undefined && (codePoint <= 31 || codePoint === 127);
  });
}

/** @param {unknown} value @param {string} label @param {RegExp | undefined} [pattern] @returns {string} */
export function requireString(value, label, pattern) {
  if (typeof value !== 'string' || value.length === 0 || hasControlCharacter(value)) {
    throw new Error(`${label} is invalid`);
  }
  if (pattern !== undefined && !pattern.test(value)) {
    throw new Error(`${label} is invalid`);
  }
  return value;
}

/** @param {unknown} value @param {string} label @returns {string} */
export function requireGroupedLowercaseUuid(value, label) {
  return requireString(value, label, GROUPED_LOWERCASE_UUID_PATTERN);
}

/** @param {unknown} value @param {string} [label] @returns {string} */
export function parseGitCommitSha(value, label = 'source SHA') {
  if (typeof value !== 'string' || !GIT_COMMIT_SHA_PATTERN.test(value)) {
    throw new Error(`${label} must be a full 40-character lowercase Git SHA.`);
  }
  return value;
}

/** @param {unknown} value @param {string} [label] @returns {string} */
export function parseSha256(value, label = 'SHA-256') {
  if (typeof value !== 'string' || !SHA256_PATTERN.test(value)) {
    throw new Error(`${label} must be a lowercase SHA-256 hex digest`);
  }
  return value;
}

/** @param {unknown} value @param {string} [label] @returns {string} */
export function parseImageDigest(value, label = 'image digest') {
  if (typeof value !== 'string' || !value.startsWith('sha256:')) {
    throw new Error(`${label} must be a lowercase sha256 image digest`);
  }
  return `sha256:${parseSha256(value.slice('sha256:'.length), label)}`;
}

/** @param {unknown} value @param {string} [label] @returns {string} */
export function parseS3VersionId(value, label = 'S3 VersionId') {
  if (value === 'null') {
    throw new Error(`${label} must not be the literal S3 VersionId "null"`);
  }
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.trim() !== value ||
    Buffer.byteLength(value, 'utf8') > 1024 ||
    /\s/u.test(value) ||
    hasControlCharacter(value)
  ) {
    throw new Error(`${label} must be a valid opaque S3 VersionId`);
  }
  return value;
}

/** @param {unknown} value @returns {void} */
export function assertMatchingSourcePins(value) {
  const record = requireExactKeys(
    value,
    ['requestedSourceSha', 'resolvedSourceSha', 'sourceActionSourceSha'],
    'source pin comparison',
  );
  const requested = parseGitCommitSha(record['requestedSourceSha'], 'requested source SHA');
  const sourceAction = parseGitCommitSha(record['sourceActionSourceSha'], 'Source action source SHA');
  const resolved = parseGitCommitSha(record['resolvedSourceSha'], 'resolved source SHA');
  if (requested !== sourceAction || requested !== resolved) {
    throw new Error(
      `Source SHAs must match exactly: expected ${requested}, observed Source action ${sourceAction}, resolved ${resolved}`,
    );
  }
}

/**
 * @typedef {{ readonly partition: 'aws', readonly accountId: string, readonly region: string, readonly repository: string }} DigestPinnedImagePolicy
 * @typedef {DigestPinnedImagePolicy & { readonly digest: string, readonly imageUri: string }} DigestPinnedImageReference
 */

/** @param {unknown} value @param {DigestPinnedImagePolicy} policy @returns {DigestPinnedImageReference} */
export function parseDigestPinnedImageReference(value, policy) {
  const imageUri = requireString(value, 'image reference');
  const exactPolicy = requireExactKeys(
    policy,
    ['accountId', 'partition', 'region', 'repository'],
    'digest-pinned image policy',
  );
  if (exactPolicy['partition'] !== 'aws') {
    throw new Error('image reference must be the exact authorized digest-pinned ECR repository');
  }
  const accountId = requireString(exactPolicy['accountId'], 'image account ID', ACCOUNT_ID_PATTERN);
  const region = requireString(exactPolicy['region'], 'image region');
  const repository = requireString(exactPolicy['repository'], 'image repository');
  const prefix = `${accountId}.dkr.ecr.${region}.amazonaws.com/${repository}@`;
  const digest = imageUri.startsWith(prefix) ? imageUri.slice(prefix.length) : '';
  if (!/^sha256:[0-9a-f]{64}$/u.test(digest) || imageUri !== `${prefix}${digest}`) {
    throw new Error('image reference must be the exact authorized digest-pinned ECR repository');
  }
  return deepFreeze({
    partition: 'aws',
    accountId,
    region,
    repository,
    digest,
    imageUri,
  });
}

/** Validate the complete own-key set of an array without reading its elements.
 * @param {readonly PropertyKey[]} keys @param {number} length
 */
export function hasDenseArrayOwnKeys(keys, length) {
  return (
    keys.length === length + 1 &&
    keys.every(
      (key) =>
        typeof key === 'string' && (key === 'length' || (/^(?:0|[1-9][0-9]*)$/u.test(key) && Number(key) < length)),
    )
  );
}
