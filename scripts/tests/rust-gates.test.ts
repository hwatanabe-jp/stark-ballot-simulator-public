import mapping from '../../public/imageId-mapping.json';
import journals from '../../zkvm/methods/guest/testdata/fixture-journals.json';
import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';

let work: string;
beforeEach(() => {
  work = mkdtempSync(path.join(tmpdir(), 'ballot-rust-checks-'));
});
afterEach(() => rmSync(work, { recursive: true, force: true }));

function write(relative: string, content: string) {
  const file = path.join(work, relative);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, content);
  chmodSync(file, 0o700);
}

it('reports missing guest tools before building and refuses an empty production test selection', () => {
  write('bin/cargo', '#!/bin/sh\necho "$*" >> "$CALLS"; echo "test result: ok. 0 passed; 0 failed;"');
  write('bin/rustc', '#!/bin/sh\nexit 1');
  write('bin/r0vm', '#!/bin/sh\nexit 1');
  const env = {
    ...process.env,
    PATH: `${work}/bin:${process.env['PATH']}`,
    CALLS: `${work}/calls`,
    RISC0_SKIP_BUILD: '1',
  };
  const run = (mode: string) => spawnSync('bash', ['scripts/tests/rust-verify.sh', mode], { env, encoding: 'utf8' });
  const full = run('full');
  expect(full.status).toBe(1);
  for (const tool of ['guest Rust', 'r0vm', 'cargo-risczero', 'RISC0_SKIP_BUILD']) expect(full.stderr).toContain(tool);
  expect(readFileSync(env.CALLS, 'utf8').trim()).toBe('risczero --version');
  for (const mode of ['production-host', 'production-verifier']) expect(run(mode).status).toBe(1);
});

it('requires fresh, complete journals and successful host execution for both fixture runs', () => {
  write('scripts/tests/test-zkvm.sh', '');
  cpSync('scripts/tests/test-zkvm.sh', path.join(work, 'scripts/tests/test-zkvm.sh'));
  for (const file of ['public/imageId-mapping.json', 'zkvm/methods/guest/testdata/fixture-journals.json']) {
    write(file, readFileSync(file, 'utf8'));
  }
  for (const kind of ['valid', 'tampered'] as const) {
    write(`zkvm/test-data/test-fixture-${kind}.json`, readFileSync(`zkvm/test-data/test-fixture-${kind}.json`, 'utf8'));
    const journal = Object.fromEntries(
      Object.entries(journals[kind]).map(([key, value]) => [
        key.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase()),
        value,
      ]),
    );
    write(
      `${kind}-journal.json`,
      JSON.stringify({
        ...journal,
        imageId: Object.entries(mapping.mappings).find(([version]) => version === mapping.current)?.[1].imageId,
      }),
    );
  }
  write(
    'canonical binaries/host',
    `#!/bin/sh
kind=$(basename "$1" .json)
case "$MODE" in
  silent) exit 0 ;;
  failed) exit 1 ;;
  wrong_tampered) kind=valid ;;
esac
case "$MODE" in
  incomplete) filter='del(.bulletinRoot,.inputCommitment)' ;;
  wrong_image) filter='.imageId = "0x" + ("0" * 64)' ;;
  wrong_method) filter='.methodVersion = 0' ;;
  wrong_tally) filter='.verifiedTally = [0,0,0,0,.validVotes]' ;;
  object_tally) filter='.verifiedTally |= (to_entries | map(.key |= tostring) | from_entries)' ;;
  *) filter='.' ;;
esac
jq "$filter" "$kind-journal.json" > "\${1%.json}-output.json"
`,
  );
  const run = (mode: string) =>
    spawnSync('bash', ['scripts/tests/test-zkvm.sh', path.join(work, 'canonical binaries/host')], {
      cwd: work,
      env: { ...process.env, MODE: mode, CARGO_TARGET_DIR: path.join(work, 'cargo-target') },
      encoding: 'utf8',
    });
  const valid = run('valid');
  expect(valid.status, valid.stderr).toBe(0);
  write('.tmp/prover-cli/host', readFileSync(path.join(work, 'canonical binaries/host'), 'utf8'));
  const canonical = spawnSync('bash', ['scripts/tests/test-zkvm.sh'], {
    cwd: work,
    env: { ...process.env, MODE: 'valid', CARGO_TARGET_DIR: path.join(work, 'cargo-target') },
    encoding: 'utf8',
  });
  expect(canonical.status, canonical.stderr).toBe(0);
  const wrongImage = run('wrong_image');
  expect(wrongImage.status).not.toBe(0);
  expect(wrongImage.stderr).toContain('ImageID mismatch');
  for (const mode of [
    'silent',
    'failed',
    'incomplete',
    'wrong_method',
    'wrong_tampered',
    'wrong_tally',
    'object_tally',
  ]) {
    expect(run(mode).status, mode).not.toBe(0);
  }
});
