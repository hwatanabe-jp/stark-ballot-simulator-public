import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import * as yazl from 'yazl';
import { writeZipArchive } from '@stark-ballot/node-adapters/zip';
import { resolvePublicBundlePolicy } from '@stark-ballot/verification/public-bundle-manifest';

export async function writeTestBundle(directory: string, encoding: 'stored' | 'deflated'): Promise<Buffer> {
  const policy = resolvePublicBundlePolicy('sync');
  await mkdir(directory, { recursive: true });
  const members = [...policy.requiredMembers].sort();
  for (const member of members) {
    await writeFile(path.join(directory, member), JSON.stringify({ member }));
  }
  const destination = path.join(directory, 'bundle.zip');
  const zip = new yazl.ZipFile();
  for (const member of members) {
    zip.addFile(path.join(directory, member), member, { mtime: new Date(0), compress: encoding === 'deflated' });
  }
  await writeZipArchive(zip, destination);
  return readFile(destination);
}
