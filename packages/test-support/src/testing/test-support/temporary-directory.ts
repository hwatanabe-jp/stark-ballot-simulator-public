import { mkdtempDisposableSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished } from 'vitest';

export function createTestDirectory(prefix: string): string {
  const directory = mkdtempDisposableSync(join(tmpdir(), prefix));
  onTestFinished(() => directory.remove());
  return directory.path;
}
