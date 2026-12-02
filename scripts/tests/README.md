# Test Scripts

Use the [CLI runbook](../../docs/guides/cli.md) for browserless voting, the
[Playwright guide](../../tests/e2e/README.md) for browser tests, and the
completion matrix below to select the checks required for a change.

## Choose a Test Path

| Purpose                           | Runtime mode                                           | Typical cost                            | Canonical command                                     |
| --------------------------------- | ------------------------------------------------------ | --------------------------------------- | ----------------------------------------------------- |
| Normal browserless voting flow    | Local Hono API, mock store and mock zkVM               | Low                                     | `pnpm test:cli:mock`                                  |
| Real host contract smoke          | Local real zkVM with `RISC0_DEV_MODE=1` fake receipts  | Medium                                  | `pnpm test:cli:real-dev`                              |
| Production proof smoke            | Local real zkVM production proof, S0 only              | High; expect minutes                    | `pnpm test:cli:real-prod:s0`                          |
| Full production proof matrix      | Local real zkVM, 5 choices × 6 scenarios               | Very high; 30 production proofs         | [Five-choice matrix](#local-cli-flows)                |
| Operator-gated develop HTTP smoke | Live develop, production STARK evidence                | Very high; AWS/operator access required | `pnpm exec tsx scripts/tests/develop-gated-smoke.ts`  |
| Prover image posture              | Deployment image, no real proof                        | Medium                                  | `scripts/tests/prover-container-smoke.sh <image-uri>` |
| Prover entrypoint contract        | Local/CI shell harness with stubbed host and AWS calls | Medium                                  | `pnpm test:entrypoint-bundle`                         |
| Script regression coverage        | Local Vitest                                           | Low                                     | `pnpm vitest run scripts/tests`                       |

Use the lightest row that proves the change. Development-mode receipts are not production STARK proofs.
Live acceptance and production proofs run outside default local and CI gates. Develop acceptance also
requires matching probe request IDs to Gateway access logs.

## Retained test value

- TDD is a design workflow, not a reason to retain every test written during Red/Green. During Refactor, remove or consolidate scaffolding tests unless they continue to protect an enduring requirement.
- A retained test must provide durable regression signal for a named product, domain, cryptographic, security, privacy, validation, fail-closed, public-contract, accessibility, persistence, integration, or operational invariant.
- Tests that merely mirror implementation details, restate compiler or framework behavior, duplicate stronger coverage, freeze incidental styling, or exist only to increase coverage count have negative value and should be removed.
- Large test deletions are acceptable when the remaining invariant coverage is explicitly reviewed and the applicable gates pass.

## Completion Gates by Change Area

Focused runs during development do not replace the complete TypeScript gates
(`pnpm format:check`, `pnpm lint`, `pnpm type-check`, `pnpm test:run`) or the
Rust gate for both workspaces (`pnpm rust:verify`). With only host Rust, use `pnpm rust:verify native` for the subset that runs without guest execution. Before reporting completion,
apply the following matrix as well; an intentional TDD red phase is the exception.
Documentation-only work checks references, commands, formatting, and affected
contracts; the explicit public-book and formal-document gates still apply.

`pnpm --include-workspace-root pipeline local-types --full` is optional local feedback backed by pnpm's experimental
pipeline cache. It caches the root `type-system:verify` task with the whole
repository as its input set. A cached local success does not replace the direct
completion checks above. Private CI and the broad local `pnpm ci:verify` gate run
`pnpm type-system:verify` directly, including `type-check`, checked JavaScript,
and workspace derivation checks. Both also run the private source checkout's
Fallow dead-code and dependency gate. See the
[tooling guide](../README.md#testing) for cache inputs and bypass commands.

| Change                                                                                          | Additional verification                                                                                                                                                         |
| ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Web routes/components, styling, copy                                                            | `pnpm type-check`, `pnpm test:run`, relevant route/component tests                                                                                                              |
| Interactive UI used by Playwright                                                               | `pnpm test:e2e:mock --grep @smoke --reporter=list`; `pnpm test:e2e:axe` for accessibility-sensitive changes                                                                     |
| API routes, request validation, response schemas                                                | Targeted route tests and one flow smoke (`pnpm test:cli:mock` or mock E2E), plus `pnpm test:run`                                                                                |
| `packages/verification/src/**`, `packages/merkle/src/**`, `packages/domain/src/lib/bulletin/**` | `pnpm test:run`; proof-semantics changes also need mock CLI and ideally real-dev                                                                                                |
| Guest/public input, proof inputs, bundle/journal format, ImageID                                | `pnpm build:zkvm`, `pnpm test:run`, `pnpm test:cli:real-dev`, and the normal develop pipeline’s production S0 proof and seal-tamper rejection for that commit before completion |
| Proof-input builder or public bundle manifest                                                   | Canonical prover checks the measured identity and exercises real-dev.                                                                                                           |
| Generated TypeScript vote-commitment domain projection                                          | Rust Tests runs the cross-language semantic contract.                                                                                                                           |
| `verifier-service/`                                                                             | `pnpm build:verifier-service`, `pnpm rust:verify`; `make -C verifier-service test-tamper` when verification behavior changes                                                    |
| DynamoDB store, table keys/indexes or Docker test harness                                       | Private DynamoDB Local CI must execute every case in `pnpm test:dynamodb-local`. Manual dispatch is available.                                                                  |
| `tests/e2e/`                                                                                    | `pnpm test:e2e:mock`                                                                                                                                                            |
| Terraform/Docker                                                                                | Applicable contracts, build/config syntax validation, smallest realistic affected flow                                                                                          |
| `formal/`, `docs/formal/`, vector consumers                                                     | `pnpm formal:verify`; affected TS/Rust consumer tests for implementation-contract changes                                                                                       |
| `public-book/`, `scripts/docs/`                                                                 | `pnpm docs:book:build`; update `public-book/src/introduction.md` final-updated date for public content changes                                                                  |
| Private documentation only                                                                      | Check source formatting, active references and references in edited archive notes. The private safety workflow also scans tracked source.                                       |
| Public export/safety boundary                                                                   | `pnpm public-safety:scan`, targeted export/security tests; when practical export into a disposable directory                                                                    |
| Broad or risky changes                                                                          | `pnpm ci:verify`                                                                                                                                                                |

## Test Placement

- Put Vitest tests beside the implementation or contract they verify, using
  `*.test.ts` or `*.test.tsx`. Tests spanning a feature stay in that feature's
  directory; repository policy tests stay with their owning tooling area.
- Put local shared test helpers and fixtures in `test-support/` under their
  owner. Production TypeScript projects exclude tests and these support
  directories; test projects include them. Cross-workspace test utilities
  remain in `packages/test-support/`.
- Keep generated snapshots in the adjacent `__snapshots__/` directory.
- Put browser component examples beside their components as `*.stories.tsx`.
  `apps/web/tsconfig.storybook.json` owns those files and `.storybook/` configuration;
  production TypeScript and the application import graph exclude them. Shared
  fixtures follow the same `test-support/` ownership rules. Storybook does not
  replace Vitest or Playwright. See the [component review guide](../../docs/ui/design-spec-transparent-trust.md#component-review-with-storybook).
- Keep Playwright browser tests under `tests/e2e/` as `*.spec.ts`, with the
  existing page objects and helpers. Keep `*.type-test.ts` files in their
  owning area for TypeScript checking, outside Vitest execution.

Placement does not select a runtime profile or authorize an expensive run.
Real zkVM E2E, production proofs, benchmarks, and live acceptance retain their
explicit commands and prerequisites. Tooling checks compiler and runner discovery for missing or duplicate
ownership. If `e2e-zkvm.test.ts` moves, update its path in `vitest.zkvm.config.ts`.

## Focused Vitest Runs

### Prerequisites and selection

Run commands from the repository root with dependencies installed from the
root package-manager declaration. Full private-repository `pnpm test:run`
requires jq and Terraform for the offline Smoke event delivery test, and the pinned Rust toolchain with Cargo: repository checks compare
cache paths with `cargo metadata --offline --no-deps`. Compiler ownership checks
invoke the installed TypeScript CLI, first admitting configuration with
`--noEmit --listFilesOnly` and then reading `--showConfig`; they do not replace
the compiler diagnostics checked by `pnpm type-system:verify`. These metadata
checks generate no proof. Focused selections need the tools used by their
selected tests.

```bash
pnpm test:run --project @stark-ballot/verification
pnpm test --watch --project @stark-ballot/web
pnpm test:run packages/merkle/src --testNamePattern inclusion
pnpm test:run --changed
pnpm test:run --changed origin/develop
pnpm exec vitest related --run packages/validation/src/schema.ts
pnpm test:run --experimental.importDurations.print --project @stark-ballot/verification
pnpm exec vitest doctor --project @stark-ballot/merkle
pnpm exec vitest --clearCache
```

`vitest run --changed` and `related` select tests through the import graph. Tests that
read fixtures, configuration, or source text through the filesystem may need
an explicit file/project selection; these shortcuts do not replace
`pnpm test:run` or the complete root gates. Package-local test commands pass
the root configuration explicitly, because Vitest 5 resolves it from the invocation
directory. `pnpm test:public` runs Vitest once over `apps`, `packages`, and `scripts/security`,
including private tests in the source checkout.

### Runtime isolation and performance

The default suite has one project per package in `apps/*` and `packages/*`, one for `scripts`,
plus `repo:tooling` and `repo:infra`. Vitest 5 shares the root Vite server and uses `fsModuleCache`
to reuse transforms within and between runs. Files stay isolated. Only the web project uses jsdom
and browser setup. Vitest's default `clearMocks` clears mock call history before each test.

Apps and libraries use the measured faster `threads` pool. Repository scripts,
infrastructure, and tooling use `forks`: their subprocess and filesystem-heavy
checks became slower with every project in threads. Both pools share one
CPU-aware worker budget. No machine-specific worker count is hardcoded;
`--maxWorkers` can bound a local run on a busy machine. Passing `--pool` overrides
the project choices, so omit it when measuring the configured suite.

`--experimental.importDurations.print` prints import costs together with Vitest's phase breakdown.
`vitest doctor` measures alternative pools and worker counts by running the
selected tests several times; use a focused project when investigating a
slow area. Review its isolation and environment tradeoffs before changing
the configuration. The file-system transform cache lives in `node_modules`;
clear it when changing a transform plugin that reads undeclared external
inputs. The default reporter writes to the terminal. File reporters can use `.vitest/` (ignored) or an explicit path.

Measure candidate configurations sequentially with the same test selection,
worker count, isolation, and cache conditions. Compare several repetitions and
check the full suite before adopting a change that helps one project. Vitest's
phase percentages sum worker time rather than dividing the wall-clock duration.
For expensive read-only fixtures, share setup within the owning suite and clean
it up after that suite. Tests that mutate inputs still need fresh fixtures;
determinism checks must retain independent executions.

Keep expensive isolated module imports in bounded setup hooks so they do not
consume the assertion timeout. Subprocesses need their own deadlines: a Vitest
timer cannot interrupt a synchronous child-process call. Test deadline policy
with a controlled clock and retain separate real-process lifecycle coverage;
do not assume startup finishes within a few hundred milliseconds. Real-process
tests budget startup and shutdown separately. Functional tests assert cache
behavior directly; timing comparisons belong in `pnpm exec tsx scripts/tests/performance-benchmark.ts`.

File-backed tests allocate a unique disposable directory for each test file and
execution, including when project names and worker IDs coincide across runs.
Within Vitest, `FILE_MOCK_STORE_DIR` selects the parent directory; setup creates
and later removes only its own child directory. The caller-owned parent and
other runs' stores are preserved. This does not change the application runtime's
meaning of `FILE_MOCK_STORE_DIR`.

The [Vitest 5 migration guide](https://vitest.dev/guide/migration/) and
[performance guide](https://vitest.dev/guide/improving-performance) describe
the inherited configuration, cache, and profiling behavior.

### Storybook declaration patch

`patches/storybook-react.patch` moves two bundled `@ts-expect-error` comments
immediately before the `ReactMeta` interface and its `story` overload in
`@storybook/react`. TypeScript then applies each directive to the intended
declaration with `skipLibCheck: false`. The workspace binds the patch to an
exact Storybook version. The source checkout's type-system tooling guide covers
refreshing it after a catalog bump.

## Local and CI Coverage

In the private source checkout, local `pnpm ci:verify` runs `pnpm test:e2e` once
for the union of the Axe and mock selections, sharing one frontend build and
test-server lifecycle. The private CI jobs retain their separate required names
and evidence. The generated public UI workflow also combines the selections;
the exported local `ci:verify` command still runs Axe and mock separately.

CI coverage depends on the checkout being tested:

| Checkout                  | Configured test coverage                                                                                                                                                                                                                                  |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Private source            | `core-checks.yml` prepares pinned Rust, runs `pnpm test:run` once, and runs `pnpm test:entrypoint-bundle`. Separate jobs run CLI mock, Playwright Axe, and Playwright mock. Validation jobs honor `CI_PAUSED`; CLI/UI jobs also skip draft pull requests. |
| Generated public snapshot | Public core CI runs `pnpm test:public`; a separate public CLI workflow runs `pnpm test:cli:mock`. Public UI CI combines mock and Axe coverage in one `pnpm test:e2e` invocation; the local `test:e2e:mock` and `test:e2e:axe` selectors remain available. |

Private core CI runs lint, typecheck, test, build, CLI mock and both Playwright jobs
independently. The required aggregate
admits exactly the declared job set with every result successful; paused CI,
draft pull requests, missing jobs, and skipped or failed results block success.

Private workflow contract tests inspect private workflow definitions and are
excluded from public export. A public subset pass does not establish private
repository-check coverage. Workflow definitions describe configured gates;
skipped jobs and inspected workflow source are not successful test executions.

## Local CLI Flows

The [CLI runbook](../../docs/guides/cli.md) covers flags, build and server ownership, and
[run evidence and failures](../../docs/guides/cli.md#run-evidence-and-failures). Mock CLI and
mock Playwright both run without `.env.local`. The Playwright server wrapper reads the shell
and test defaults. The CLI also reads the optional local file.

For all 30 production proofs, install the canonical production host and verifier. Each CLI
invocation runs six scenarios for one choice. This Bash loop records one log per choice,
allows a minute between choices and returns failure if any invocation fails.

```bash
(
  logs=$(mktemp -d) || exit 1
  echo "Proof logs in $logs"
  status=0
  for choice in A B C D E; do
    pnpm test:cli -- --user-choice "$choice" --real-zkvm --zkvm-mode prod --all-scenarios >"$logs/$choice.log" 2>&1 || status=1
    if [[ $choice != E ]]; then sleep 60; fi
  done
  exit "$status"
)
```

## Live Develop Acceptance

`scripts/tests/develop-gated-smoke.ts` is the operator-gated develop acceptance runner. It must use the
gated CloudFront hostname and probe the direct API origin for fail-closed rejection. Its positive owner
flow uses HTTP against deployed develop to produce and verify production-mode STARK evidence;
it invokes no local compiler, prover, container build, or receipt-verifier process. Both deployed targets require production
proofs, but this runner validates develop. Develop uses its signed-cookie gate;
production uses authenticated Cloudflare ingress, strict Cloudflare client-IP
admission, and server-side Turnstile. Target configuration, the App pipeline, and
artifact-retention policy are separately owned. A develop acceptance run does
not establish production acceptance.

The default acceptance matrix is `S0,S1,S2`: normal, one exclusion class, and one claimed-tally class.
Set `STARK_BALLOT_GATED_SMOKE_SCENARIOS=S0,S1,S2,S3,S4,S5` to exercise the full scenario set. A
configured matrix fails closed unless it includes `S0`, at least one of `S1`/`S3`/`S5`, and at least one
of `S2`/`S4`.

Before the probes, the validation package checks the exact shape of `public/imageId-mapping.json`
and resolves the expected ImageID once for the supported method. For every scenario, the runner:

- compares the API ImageID projections with that value
- sends `{}` to `POST /api/sessions/:sessionId/finalizations/:finalizationId/verification` and requires AWS to queue new durable verification work
- polls `GET /api/sessions/:sessionId/finalizations/:finalizationId/verification?include=journal` until verification succeeds,
  requiring the journal in each response
- requires every server-projected cast-as-intended check to remain `not_run`; it evaluates those checks
  locally from the retained vote opening and fresh receipt fields, compares the cast record retained from
  the vote response with that receipt, merges the local results with the
  grouped `verification.checks`, and only then derives the overall verdict through the shared
  presentation policy
- checks wrong-capability rejection on the authenticated bundle and report endpoints
- downloads the public bundle, rejects `input.json`, `verification.json`, `included-bitmap.json`, and
  `seen-bitmap.json`, and parses `receipt.json` as non-null JSON when present
- exact-admits the protected report with the verification owner before validating its execution-bound response
  metadata, status, expected and receipt ImageIDs, production-mode marker, and empty error result
- requires the deployed verifier to accept the STARK receipt in every scenario. The merged verdict
  must be `fully_verified` for S0 and fail closed for every configured tamper scenario

Obtain short-lived signed-cookie values through the approved KMS-backed
procedure in the private operator documentation.

KMS private key material is never exported or read from a secret store, repository file, or Terraform
state. Supply all four issued cookie values only through a protected local environment and do not write
them to logs or tracked files.

```bash
STARK_BALLOT_DEVELOP_BASE_URL=https://develop.stark-ballot-sim.hwatanabe.dev \
STARK_BALLOT_DIRECT_API_ORIGIN=https://<api-id>.execute-api.<region>.amazonaws.com/live \
STARK_BALLOT_OPERATOR_AUTH_HEADER=Cookie \
STARK_BALLOT_OPERATOR_AUTH_VALUE='CloudFront-Policy=<policy>; CloudFront-Signature=<signature>; CloudFront-Key-Pair-Id=<key-pair-id>; CloudFront-Hash-Algorithm=SHA256' \
pnpm exec tsx scripts/tests/develop-gated-smoke.ts
```

The operator-gated command does not require `STARK_BALLOT_SESSION_TURNSTILE_TOKEN`,
`STARK_BALLOT_VOTE_TURNSTILE_TOKEN`, or `STARK_BALLOT_FINALIZE_TURNSTILE_TOKEN`. In target develop, the
API skips server-side session, vote, and finalize Turnstile checks only after the outer CloudFront
operator gate and origin verification admit the request. The local-profile Turnstile bypass is not
projected into target static artifacts.

Do not put private key material, raw origin-header secrets, unsigned policy payloads, or full
signed-cookie values in tracked docs, logs, public handoff summaries, or release artifacts. Live
acceptance requires `STARK_BALLOT_DIRECT_API_ORIGIN`; only local non-acceptance runs may set
`STARK_BALLOT_ALLOW_LOCAL_GATED_SMOKE=1`.

Local contract coverage does not contact AWS:

```bash
pnpm exec vitest run scripts/tests/develop-gated-smoke.test.ts --reporter=dot
```

### Develop deployment proof

The operator scenario matrix runs each scenario sequentially. Post-apply smoke uses the same owner
flow for one S0 proof on develop. It reads the freshly downloaded public receipt, verifies the original
with the verifier from the exact planned worker ZIP, flips one seal bit and requires cryptographic
rejection. The protected smoke process receives a short-lived signed Cookie for the gated develop
origin. The finalization client allows 45 minutes, including GPU capacity wait. Quiesced smoke requires
session-create rejection, both queue consumers disabled, zero applied execution environments and a
drained provider. A normal production deployment checks the published configuration and image.

## Release And Container Contracts

### Prover image posture

Use `scripts/tests/prover-container-smoke.sh <image-uri>` with Python 3, Docker and a built
x86_64 candidate. The [image and startup contract](../../infra/docker/REVIEW.md#checks) defines
the network-isolated smoke and the separate GPU acceptance.

The read-only fixture and separate request directories exercise the invocation shell with stub
hosts. The success probe (`/bin/true`) requires exactly the expected `No output artifacts detected`
warning. The failure probe (`/bin/false`) admits the private marker's keys and category and
requires its prover-execution error and structured summary. Both reject unexpected diagnostics
and keep the expected signals out of candidate build logs. Image checks own the mapped ImageID,
registry scan and signing status. Normal develop Smoke proves S0 and rejects a modified seal.

### Prover entrypoint contract

`pnpm test:entrypoint-bundle` runs `entrypoint-bundle.test.sh` with stubbed proof-host and AWS
calls. It builds the Rust `prover-artifacts` tool with `RISC0_SKIP_BUILD=1`. Its evidence covers
start admission, archive membership, private report and bitmap retention, and cross-artifact
checks including a changed close timestamp and duplicate vote indices. The latter fixture uses
`pnpm tsx`. See the [runtime lifecycle](../../infra/docker/REVIEW.md#invocation-lifecycle).

Interruption cases cover TERM/INT forwarding, exits 143/130, the `infrastructure_interruption`
marker and summary, and bounded killing of an uncooperative host. TERM during the final upload is
deferred until publication is marked complete. An immediate host exit 137 remains a `prover_execution` failure.

Install the pinned Rust toolchain and Cargo, Node/pnpm dependencies, jq, Python 3, zip, unzip and GNU
Coreutils `timeout` and `env` on the proof host's search path for signal forwarding.
Core Checks selects both GNU tools on its runner. On Ubuntu systems that resolve the
system commands through uutils and provide `gnutimeout` and `gnuenv`, run from the
repository root in a private mount namespace:

```bash
bwrap --ro-bind / / --dev /dev --proc /proc --bind /tmp /tmp --bind "$PWD" "$PWD" --ro-bind /usr/bin/gnutimeout /usr/lib/cargo/bin/coreutils/timeout --ro-bind /usr/bin/gnuenv /usr/lib/cargo/bin/coreutils/env --unshare-net pnpm test:entrypoint-bundle
```

## Fixture, Vector, And Proof Diagnostics

### Host fixture smoke

Use jq and the development host and r0vm from the
[canonical x86_64 build](../../zkvm/README.md#canonical-x86_64-build). The diagnostic sets
`RISC0_DEV_MODE=1` and checks the complete journals for both fixtures against their expected
fields and the ImageID registered in `public/imageId-mapping.json`.

```bash
RISC0_SERVER_PATH="$PWD/.tmp/prover-cli/r0vm" bash scripts/tests/test-zkvm.sh .tmp/prover-cli/host
```

The optional argument selects the host executable. Its default is `.tmp/prover-cli/host` in the repository.

### Host input fixture generator

`generate-zkvm-fixtures.ts` regenerates the host inputs, their expected guest journals and the valid input's private bitmap artifacts used by the entrypoint bundle test.

```bash
pnpm tsx scripts/tests/generate-zkvm-fixtures.ts
```

Outputs:

- `zkvm/test-data/test-fixture-valid.json`
- `zkvm/test-data/test-fixture-tampered.json`
- `zkvm/test-data/test-fixture-valid-bitmap.json`
- `zkvm/test-data/test-fixture-valid-seen-bitmap.json`
- `zkvm/methods/guest/testdata/fixture-journals.json`

### RFC 6962 golden-vector generator

`generate-rfc6962-golden-vectors.ts` regenerates the checked-in TypeScript-to-Rust inclusion-proof
fixture:

```bash
pnpm tsx scripts/tests/generate-rfc6962-golden-vectors.ts
```

It writes `zkvm/contract-core/testdata/rfc6962-ts-golden-vectors.json`.
`scripts/tests/rfc6962-golden-vectors.ts` builds the deterministic cases, Vitest covers them, and Rust
tests in `zkvm/contract-core/src/inclusion_proof.rs` consume the fixture, so the TypeScript and Rust
implementations stay in agreement.

### Bitmap golden-vector generator

`generate-bitmap-golden-vectors.ts` regenerates the exact-current TypeScript-to-Rust bitmap root
and proof fixture:

```bash
pnpm tsx scripts/tests/generate-bitmap-golden-vectors.ts
```

It writes `zkvm/contract-core/testdata/bitmap-ts-golden-vectors.json` from the deterministic seeds in
`bitmap-golden-vectors.ts`. The freshness test exact-admits the complete envelope before comparing
it with the producer, and Rust rejects unknown envelope, case, proof, and audit-node keys.

### Receipt tamper generator

`tamper-stark-proof.ts` creates a tampered copy of a valid `Composite` receipt:

```bash
pnpm tsx scripts/tests/tamper-stark-proof.ts
pnpm tsx scripts/tests/tamper-stark-proof.ts SINGLE_VALUE_CHANGE
```

Supported modes are `SINGLE_BIT_FLIP`, `SINGLE_VALUE_CHANGE`, `MULTIPLE_VALUES`, and `ZERO_OUT_RANGE`.
The script reads `zkvm/test-data/test-fixture-valid-receipt.json` and writes
`zkvm/test-data/test-fixture-tampered-stark-receipt.json`. Generate a real receipt first with
`make -C verifier-service refresh-fixture-receipt`.

## Benchmarks

### TypeScript performance benchmark

`performance-benchmark.ts` is an opt-in local runner for rough throughput comparisons:

```bash
pnpm exec tsx scripts/tests/performance-benchmark.ts
pnpm exec tsx scripts/tests/performance-benchmark.ts --iterations 50
```

It prints timing summaries without enforcing thresholds and is intentionally excluded from
`pnpm test:run` because VM and CI timing noise makes fixed thresholds flaky. Use it for local regression
checks or before/after comparisons when optimizing hot paths.

### Full-guest production benchmark

`zkvm-full-guest-benchmark.ts` is an opt-in production-mode benchmark for the Rust host:

```bash
pnpm tsx scripts/tests/zkvm-full-guest-benchmark.ts
pnpm tsx scripts/tests/zkvm-full-guest-benchmark.ts -- --iterations 3 --slots 64 --output .tmp/zkvm-full-guest-benchmark.json
```

Build the host with `pnpm build:zkvm` first. The benchmark runs with `RISC0_DEV_MODE` unset and writes a
structured JSON report. Use `--keep-artifacts` only when you need to inspect the generated input, output,
receipt, and bitmap artifacts.

## Regression Coverage

### Focused `scripts/tests` coverage

Tests live beside the maintained harnesses, fixture generators, and smoke
wrappers. For example, `lib/cli-run-evidence.test.ts` covers the evidence collector in `lib/`.

Run them directly or with the full one-shot Vitest suite:

```bash
pnpm vitest run scripts/tests
pnpm test:run
```

### Node STH public-runtime smoke

`sth-public-runtime-node-smoke.ts` checks that Node-side runtime configuration resolves public STH
sources and the minimum-match threshold under `tsx` without relying on Vite `import.meta.env`:

```bash
pnpm tsx scripts/tests/sth-public-runtime-node-smoke.ts
```
