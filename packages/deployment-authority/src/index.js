import configuration from '../deployment-targets.json' with { type: 'json' };
import { deepFreeze, requireString, requireExactKeys } from './internal.js';
export {
  assertMatchingSourcePins,
  parseDigestPinnedImageReference,
  parseGitCommitSha,
  parseImageDigest,
  parseS3VersionId,
  parseSha256,
} from './internal.js';
const ACCOUNT_ID_PATTERN = /^[0-9]{12}$/u;
/** @typedef {keyof typeof configuration.allowedTargets} DeploymentTargetKey */
/** @typedef {(typeof configuration.allowedTargets)[DeploymentTargetKey]} AllowedDeploymentTarget */
/** @typedef {{readonly accountId:string, readonly arn:string}} ValidatedAwsSsoCallerIdentity */
deepFreeze(configuration);
for (const [key, target] of Object.entries(configuration.allowedTargets)) {
  if (
    target.targetKey !== key ||
    key !== target.accountLabel + '/' + target.environmentId ||
    !ACCOUNT_ID_PATTERN.test(target.accountId) ||
    target.partition !== 'aws' ||
    !['develop', 'main'].includes(target.sourceBranch) ||
    target.sourceBranch !== target.environmentId
  )
    throw new Error('Invalid deployment target identity.');
  for (const [scope, root] of Object.entries(target.lanes)) {
    if (
      root.scope !== scope ||
      root.stateIdentity !== key + '/' + scope ||
      root.backendKey !== target.projectId + '/' + key + '/' + scope + '/terraform.tfstate'
    )
      throw new Error('Invalid Terraform state identity.');
  }
}
/** @param {unknown} key */
export function resolveAllowedDeploymentTarget(key) {
  if (key !== 'stark-dev/develop' && key !== 'stark-prod/main') throw new Error('Unknown deployment target.');
  return { ...configuration.allowedTargets[key], partition: /** @type {const} */ ('aws'), targetKey: key };
}
/** @param {AllowedDeploymentTarget} target */
export function resolveImageSigningIdentity(target) {
  const { signerProfile, proverRepository } = target.sharedNames;
  return {
    signingProfileArn: `arn:aws:signer:${target.region}:${target.accountId}:/signing-profiles/${signerProfile}`,
    repositories: { prover: proverRepository },
  };
}
/**
 * @param {unknown} value
 * @param {AllowedDeploymentTarget} target
 * @returns {ValidatedAwsSsoCallerIdentity}
 */
export function validateAwsSsoCallerIdentity(value, target) {
  try {
    return validateAwsSsoCallerIdentityForPermissionSet(
      value,
      target,
      resolveAllowedDeploymentTarget(target.targetKey).operatorPermissionSetName,
    );
  } catch (error) {
    if (error instanceof Error && error.message === 'AWS caller role does not match the reviewed permission set.') {
      throw new Error('AWS caller role does not match the reviewed operator permission set.');
    }
    throw error;
  }
}

/**
 * @param {unknown} value
 * @param {AllowedDeploymentTarget} target
 * @param {unknown} permissionSetName
 * @returns {ValidatedAwsSsoCallerIdentity}
 */
function validateAwsSsoCallerIdentityForPermissionSet(value, target, permissionSetName) {
  const allowedTarget = resolveAllowedDeploymentTarget(target.targetKey);
  let identity;
  try {
    identity = requireExactKeys(value, ['Account', 'Arn'], 'AWS caller identity');
  } catch {
    throw new Error('AWS caller identity must use exact Account and Arn fields.');
  }
  const accountId = requireString(identity['Account'], 'AWS caller account', ACCOUNT_ID_PATTERN);
  const arn = requireString(identity['Arn'], 'AWS caller ARN');
  if (accountId !== allowedTarget['accountId']) {
    throw new Error('AWS caller account does not match the reviewed deployment target.');
  }
  const admittedPermissionSetName = requireString(permissionSetName, 'AWS caller permission set');
  if (!/^[A-Za-z0-9+=,.@_-]{1,32}$/u.test(admittedPermissionSetName)) {
    throw new Error('AWS caller permission-set authority is invalid.');
  }
  const escapedPermissionSetName = admittedPermissionSetName.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
  const expectedArn = new RegExp(
    `^arn:${allowedTarget['partition']}:sts::${allowedTarget['accountId']}:assumed-role/AWSReservedSSO_${escapedPermissionSetName}_[0-9a-f]{16}/[A-Za-z0-9+=,.@_-]+$`,
    'u',
  );
  if (!expectedArn.test(arn)) {
    throw new Error('AWS caller role does not match the reviewed permission set.');
  }
  return deepFreeze({ accountId, arn });
}
