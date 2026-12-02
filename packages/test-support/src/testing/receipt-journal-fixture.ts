import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import hostJournal from '../../../../zkvm/contract-core/testdata/current-journal-host-json-sentinel.json';
import receipt from '../../../../verifier-service/testdata/current-development-receipt.json';
import { parseHostZkVMOutput } from '@stark-ballot/zkvm-contract/zkvm/host-io';
import type { VerifiedTally } from '@stark-ballot/zkvm-contract/zkvm/types';

export const nativeVerifierPath = fileURLToPath(
  new URL('../../../../verifier-service/target/release/verifier-service', import.meta.url),
);
export const hasNativeVerifier = existsSync(nativeVerifierPath);

export function createReceiptJournalMismatch(imageId: string) {
  const receiptJournal = { ...parseHostZkVMOutput(hostJournal), imageId };
  const expectedJournal = { ...receiptJournal, verifiedTally: [0, 2, 1, 1, 1] satisfies VerifiedTally };
  return { receipt: { receipt, image_id: imageId }, receiptJournal, expectedJournal };
}
