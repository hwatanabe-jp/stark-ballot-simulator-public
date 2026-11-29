import { requireRecord } from './internal.js';

/** ECR omits severities with no findings. A missing summary is inconclusive.
 * @param {unknown} response
 * @param {string} digest
 */
export function countBlockingImageFindings(response, digest) {
  const findings = requireRecord(response, 'ECR image scan');
  const status = requireRecord(findings['imageScanStatus'], 'Scan status')['status'];
  if (status !== 'COMPLETE') {
    throw new Error(
      `Image scan status: expected COMPLETE, observed ${typeof status === 'string' && /^[A-Z_]+$/u.test(status) ? status : '<invalid>'}`,
    );
  }
  const scanned = requireRecord(findings['imageId'], 'Scanned image')['imageDigest'];
  if (scanned !== digest) {
    throw new Error(
      `Scanned image digest: expected ${digest}, observed ${typeof scanned === 'string' && /^sha256:[0-9a-f]{64}$/u.test(scanned) ? scanned : '<invalid digest>'}`,
    );
  }
  const summary = requireRecord(findings['imageScanFindings'], 'Image scan findings');
  const counts = requireRecord(summary['findingSeverityCounts'], 'Image scan finding counts');
  const severities = ['INFORMATIONAL', 'LOW', 'MEDIUM', 'HIGH', 'CRITICAL', 'UNDEFINED'];
  let blocking = 0;
  for (const [severity, count] of Object.entries(counts)) {
    if (!severities.includes(severity) || typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0)
      throw new Error(
        `Invalid scan counts: expected a supported severity and a nonnegative safe integer, observed ${severities.includes(severity) ? severity : '<unknown severity>'} with ${typeof count === 'number' ? count : typeof count}.`,
      );
    if (severity === 'HIGH' || severity === 'CRITICAL') blocking += count;
  }
  if (!Number.isSafeInteger(blocking)) throw new Error('Invalid scan count sum.');
  return blocking;
}
