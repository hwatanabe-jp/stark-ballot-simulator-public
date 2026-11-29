import { resolveExpectedImageId } from '@stark-ballot/verification/image-id';
import { loadPublicImageIdMapping } from '../image-id-mapping';

export function resolveMockImageId(methodVersion?: number): Promise<string> {
  return resolveExpectedImageId(loadPublicImageIdMapping, methodVersion);
}
