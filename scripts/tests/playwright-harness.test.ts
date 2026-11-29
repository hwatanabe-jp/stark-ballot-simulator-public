import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';

it.each(['local-proof-development', 'local-proof-production'])('rejects a browser run requesting %s', (profile) => {
  const run = spawnSync('pnpm', ['test:e2e:mock', '--list', '--reporter=list'], {
    env: { ...process.env, RUNTIME_PROFILE: profile },
    encoding: 'utf8',
  });
  expect(run.status).toBe(1);
  expect(run.stderr).toContain('Playwright requires static-mock-e2e');
});

it('isolates and removes each browser store, including after server failure', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'browser-store-'));
  try {
    const parent = path.join(root, 'custom');
    const marker = path.join(root, '.tmp/mock-sessions/owner');
    mkdirSync(path.dirname(marker), { recursive: true });
    writeFileSync(marker, 'retained');
    mkdirSync(parent);
    mkdirSync(path.join(root, 'dist'));
    writeFileSync(path.join(root, 'dist/index.html'), 'test');
    const probe =
      '#!/bin/sh\nprintf "%s\\n" "$FILE_MOCK_STORE_DIR" >> "$STORE_LOG"\ntest -d "$FILE_MOCK_STORE_DIR" || exit 3\nexit "$SERVER_EXIT"\n';
    for (const tool of ['pnpm', 'node']) writeFileSync(path.join(root, tool), probe, { mode: 0o755 });
    // The start script resolves its build and storage paths from the launch directory.
    symlinkSync(path.resolve('scripts'), path.join(root, 'scripts'), 'dir');
    const script = path.join(root, 'scripts/start-test-server.sh');
    for (const status of [0, 7]) {
      const run = spawnSync('bash', [script], {
        cwd: root,
        encoding: 'utf8',
        env: {
          ...process.env,
          FILE_MOCK_STORE_DIR: parent,
          STORE_LOG: path.join(root, 'stores'),
          SERVER_EXIT: String(status),
          SKIP_VITE_BUILD: '1',
          PATH: `${root}:${process.env['PATH']}`,
        },
      });
      expect(run.status, run.stderr).toBe(status);
    }
    const stores = readFileSync(path.join(root, 'stores'), 'utf8').trim().split('\n');
    expect(new Set(stores).size).toBe(2);
    for (const store of stores) {
      expect(path.dirname(store)).toBe(parent);
      expect(existsSync(store)).toBe(false);
    }
    expect(existsSync(parent)).toBe(true);
    expect(readFileSync(marker, 'utf8')).toBe('retained');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
