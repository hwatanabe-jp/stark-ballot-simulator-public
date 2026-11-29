import { resolveExpectedImageIdFromMapping } from '@stark-ballot/validation/image-id-policy';
import { CURRENT_METHOD_VERSION } from '@stark-ballot/zkvm-contract/zkvm/types';

export async function resolveExpectedImageId(
  loadImageIdMapping: () => Promise<unknown>,
  methodVersion: number = CURRENT_METHOD_VERSION,
): Promise<string> {
  if (methodVersion !== CURRENT_METHOD_VERSION) throw new Error(`Unsupported method version: ${methodVersion}`);
  return resolveExpectedImageIdFromMapping(await loadImageIdMapping(), methodVersion);
}
