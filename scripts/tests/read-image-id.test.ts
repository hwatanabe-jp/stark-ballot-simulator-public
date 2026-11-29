import committedMapping from '../../public/imageId-mapping.json';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';

const reader = 'verifier-service/scripts/read-image-id.mjs';
it('prints the mapped current ImageID', () => {
  expect(execFileSync(process.execPath, [reader, 'public/imageId-mapping.json'], { encoding: 'utf8' })).toBe(
    committedMapping.mappings['15'].imageId,
  );
});
it('rejects a receipt supplied as trust material', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'read-image-id-'));
  try {
    const file = path.join(dir, 'receipt.json');
    writeFileSync(file, JSON.stringify({ image_id: committedMapping.mappings['15'].imageId }));
    expect(spawnSync(process.execPath, [reader, file]).status).toBe(1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
