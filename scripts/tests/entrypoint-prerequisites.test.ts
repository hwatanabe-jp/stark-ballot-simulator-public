import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';

it.each(['env', 'timeout'])('requires GNU %s on the prover entrypoint path', (missing) => {
  const root = mkdtempSync(path.join(tmpdir(), 'entrypoint-tools-'));
  try {
    for (const dir of ['caller', 'system', 'infra/docker', 'scripts/tests'])
      mkdirSync(path.join(root, dir), { recursive: true });
    const harness = path.join(root, 'scripts/tests/entrypoint-bundle.test.sh');
    cpSync('scripts/tests/entrypoint-bundle.test.sh', harness);
    writeFileSync(path.join(root, 'infra/docker/entrypoint.sh'), `  export PATH="${root}/system"\n`);
    for (const tool of ['env', 'timeout']) {
      const gnu = `#!/bin/sh\necho '${tool} (GNU coreutils) 9'\n`;
      writeFileSync(path.join(root, 'caller', tool), gnu, { mode: 0o755 });
      writeFileSync(path.join(root, 'system', tool), tool === missing ? '#!/bin/sh\necho other\n' : gnu, {
        mode: 0o755,
      });
    }
    const result = spawnSync('bash', [harness], {
      encoding: 'utf8',
      env: { ...process.env, PATH: `${root}/caller:${process.env['PATH']}` },
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`requires GNU Coreutils ${missing}`);
    expect(result.stderr).toContain('bwrap --ro-bind');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
