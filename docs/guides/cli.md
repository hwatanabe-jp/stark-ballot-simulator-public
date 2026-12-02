# STARK Ballot Simulator CLI Test Guide

For each scenario, the [voting harness](../../scripts/tests/cli-e2e-voting-flow.ts) creates a session, submits the user vote,
polls for the server's bot votes, finalizes and checks the downloaded evidence without a browser.
Run the following commands from the repository root after installing dependencies.

## Modes

| S0, user choice A            | Runtime profile           | What the run exercises                                                                                                                                                               |
| ---------------------------- | ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `pnpm test:cli:mock`         | `static-mock-e2e`         | File store, sync finalization. The JS mock checks commitments, builds bitmap roots and a mock receipt, and skips inclusion proofs. The CLI verifies the user's proof. No Rust build. |
| `pnpm test:cli:real-dev`     | `local-proof-development` | The real Rust host and verifier exercise the TypeScript/Rust contract with a fake development receipt.                                                                               |
| `pnpm test:cli:real-prod:s0` | `local-proof-production`  | The production-feature host generates a STARK receipt. The verifier checks it against the expected ImageID.                                                                          |

For real-dev on x86_64 Linux, install the host, verifier and matching r0vm from the
`cli-binaries` target. For real-prod, use the `production-binaries` host, the released CPU r0vm
and `pnpm build:verifier-service`. Both feature modes install to the same host and verifier paths.
The [canonical build instructions](../../zkvm/README.md#canonical-x86_64-build) give the export commands.
For changes requiring proof evidence, use the [completion matrix](../../scripts/tests/README.md#completion-gates-by-change-area).

## Options

The direct entry point is `pnpm test:cli -- <flags>`. For example, these run the
default S0 and S1 pair, the entire mock matrix, and one production scenario:

```bash
pnpm test:cli -- --user-choice A
pnpm test:cli -- --user-choice B --all-scenarios
pnpm test:cli -- --user-choice B --real-zkvm --zkvm-mode prod --scenario S3
```

| Flag                  | Behavior                                                                                          |
| --------------------- | ------------------------------------------------------------------------------------------------- |
| `--user-choice`, `-u` | Required on the direct harness. Accepts A–E, case-insensitive.                                    |
| `--scenario`, `-s`    | Select one of S0–S5. A single scenario takes precedence over `--all-scenarios`.                   |
| `--all-scenarios`     | Run S0–S5 sequentially for one choice. Omit both scenario flags for S0 and S1.                    |
| `--real-zkvm`         | Run the Rust host. The default is mock.                                                           |
| `--zkvm-mode`         | With `--real-zkvm`, choose `dev` (default) or `prod`. Accepts `development` and `production` too. |
| `--output`, `-o`      | Choose `table` (default), `json` or `markdown`.                                                   |
| `--verbose`, `-v`     | Show detailed step logs.                                                                          |
| `--skip-build`        | Accepted for compatibility; the CLI uses the API directly.                                        |
| `--help`, `-h`        | Print usage.                                                                                      |

The S0 package scripts supply their own flags. Repeated value options use the last value,
so `pnpm test:cli:mock -- --user-choice B` selects B. Use the direct harness for the full
matrix because the S0 scripts supply `--scenario`.

## Environment Resolution

The shell takes precedence over optional `.env.local`, then `scripts/tests/.env.test.defaults`.
The CLI clears replaced selectors and target-only inputs and sets `RUNTIME_PROFILE` and `VITE_RUNTIME_PROFILE` for the mode.
The profile selects the session store, executor, synchronous finalization, local artifacts, Turnstile settings,
rate-limit store and unknown-IP policy. Separate settings govern limits and windows.
Every mode reads the supported method's expected ImageID from `public/imageId-mapping.json`.
`EXPECTED_IMAGE_ID` is rejected. Set `VERIFIER_SERVICE_BIN` to select a verifier outside the
default `verifier-service/target/{release,debug}/verifier-service` paths.

| Wait                  | Setting and effective limit                                                                                                                                                                                                                                                          |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Mock finalization     | Defaults to 120 seconds. For a ten-minute wait, run `CLI_FINALIZE_TIMEOUT_MS=600000 pnpm test:cli:mock`.                                                                                                                                                                             |
| Real finalization     | Defaults to a minimum of **1,836 seconds**. The client allows 1,800 seconds for proving, 5 for termination, 1 for forced-exit collection and 30 for the HTTP response. Shorter requests are raised to the floor. Increasing the HTTP wait leaves the host deadline at 1,800 seconds. |
| HTTP headers and body | `CLI_HEADERS_TIMEOUT_MS` and `CLI_BODY_TIMEOUT_MS` each default to 0 (disabled). Set them in the calling shell because undici reads them at module import, before dotenv.                                                                                                            |

Production proving time depends on the guest workload and hardware. Even a 64-vote run can
exceed ten minutes. The local adapter supervises the POSIX process group on timeout and on host exit. It sends
SIGTERM, escalates to SIGKILL and requires confirmed termination. Host commands run directly,
including the fixture smoke, have their own lifecycle. See the [local adapter contract](../../zkvm/README.md#synchronouslocal).

## Server Startup

The harness starts Hono on a reserved loopback port and waits for the API to require a session capability.

The harness sets `VERIFIER_PUBLIC_BASE_URL` to that origin and creates a temporary directory at startup.
Only mock sessions use it. Real modes use memory. Teardown removes it. Test defaults supply a test-only `SESSION_CAPABILITY_SECRET`
when the shell and local file omit it. Teardown sends SIGTERM, allows seven seconds for host shutdown, then sends
SIGKILL and waits up to one further second. Unconfirmed server exit fails cleanup.

### External server runs

With `STARK_BALLOT_CLI_BASE_URL`, the operator manages Hono, its build, capability secret, storage, profile and prover.
Match the server's revision and mapping. Real modes need a local `verifier-service`. The CLI mode sets receipt handling
and the client deadline. To use a `local-proof-production` server at `http://127.0.0.1:<port>`, run

```bash
STARK_BALLOT_CLI_BASE_URL="http://127.0.0.1:<port>" \
  pnpm test:cli -- --user-choice A --real-zkvm --zkvm-mode prod --scenario S0
```

Async S3 targets require a separate verification POST and a wait for the report. See the [develop acceptance flow](../../scripts/tests/README.md#live-develop-acceptance).
Set `STARK_BALLOT_OPERATOR_AUTH_HEADER` and `STARK_BALLOT_OPERATOR_AUTH_VALUE` together if
the endpoint has an outer gate. That header accompanies session creation and subsequent requests.
Session-scoped requests also carry `X-Session-Capability` for the session in the path.

For a long-lived local Hono server, follow the [local environment setup](../../README.md#local-environment)
for the profile and capability signing secret. Supply them in the shell or optional `.env.local`. Start Hono with `pnpm start` and point the CLI at its origin.
`pnpm dev` serves the browser mock with an in-browser API.

## Bundle and Report Downloads

The harness polls a nonterminal finalization through the current resource. From the top-level
`finalizationId` it reads grouped verification with `include=journal` and requests the bundle and
report. All must refer to the same finalization. A missing or unsafe selector fails the run.
The CLI reads projected checks without starting verification or posting observations. For the
endpoints, capability and response envelopes, see the [API contract](../ui/api-contract.md).

- **Bundle**. The initial request covers at most 4 MiB. A partial response requires a
  `Content-Range` starting at zero, an exact body length and an `ETag`, `X-Amz-Version-Id` or
  both to identify the representation. The CLI caps the advertised chunk size at 4 MiB.
  Later chunks must match the exact requested interval, original total length and representation
  identity. Ranged and full responses are capped at 256 MiB.
- **Report**. The CLI requires one JSON response matching the strict verifier wire schema. Declared and
  received sizes are capped at 4 MiB. The [verification contract](../verification/README.md#proof-bundle)
  defines which artifacts may be distributed in the ZIP.

The local server's `VERIFIER_WORK_DIR` defaults to `<cwd>/.verifier-bundles`. Keep that setting
when reusing existing file-backed sessions. `CLI_VERIFIER_TMP_DIR` selects the real-mode CLI
verifier's temporary report directory (default OS temp). The CLI removes that temporary report
after verification.

## Run Evidence and Failures

The harness writes under `.tmp/cli-bundles/`:

| Path relative to that directory                                                 | Contents                                                                                                                     |
| ------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `run-<timestamp>/report.json`                                                   | Run conditions, results and per-scenario execution status. Table or Markdown output also writes `report.txt` or `report.md`. |
| `run-<timestamp>/finalization-polling-history.json`                             | Poll samples when a result has finalization history.                                                                         |
| `<sessionId>/bundle-authenticated-endpoint-<epoch-ms>-<uuid>.zip`               | Authenticated public bundle. Its SHA-256 is `verificationHash`.                                                              |
| `<sessionId>/verification-report-authenticated-endpoint-<epoch-ms>-<uuid>.json` | Downloaded protected verifier report. Its SHA-256 is `verificationReportHash`.                                               |
| `<sessionId>/extracted/<finalizationId>-authenticated-endpoint/`                | Extracted public artifacts for this finalization. Raw host files created by the executor are temporary.                      |

Before server startup or connection, the harness records
commit, dirty state, repository-wide tracked diff SHA-256, eligible untracked source path/hash pairs,
Node/pnpm versions, OS/architecture, profile, scenarios, expected ImageID and requested/effective
finalize waits. Real runs also record available binary hashes and Rust/RISC Zero versions.
Configured Rayon threads do not measure worker count. Local metadata cannot attest an external host.

Untracked-file hashes cover eligible regular files in manifest-owned workspaces, excluding secret candidates and symlinks.
The report flags incomplete identity and failed lookups and omits raw diffs, environment dumps and process stderr.
If collection fails, the harness keeps initial conditions, marks unknown fields and continues.

Read `scenarioExecution` alongside `runFailure`. After a `failed` scenario, the remaining selections run.
Setup exceptions record `setup_failed`. Later run exceptions record `run_interrupted`. Both keep completed
results and mark unexecuted selections `not_run` with the reason. Nonnumeric, nonfinite or nonpositive
finalize timeouts use the mode default. Positive finite values that are fractional or exceed 2,147,483,647 ms
fail setup, preserving the selected scenarios with an unknown effective deadline.

Report persistence is best effort. Argument and module errors can precede capture. A formatting
or write error warns and can leave a partial report. The harness saves results before teardown,
so cleanup can fail after the report is written. If setup or execution throws, cleanup preserves
the original error.

### Reading a scenario result

The harness enforces the registry's required checks for `counted_as_recorded` and `stark_verification`
with STH sources unconfigured. Missing required steps or checks, a success stage inconsistent
with its checks, an unexpected journal method, or count mirrors inconsistent with the journal fail every case.
The count mirrors cover `missingSlots`, `invalidPresentedSlots`, `validVotes` and `excludedSlots`. Required checks must
succeed for S0. After schema validation, [S1–S5](../../public-book/src/tamper/scenarios.md) allow unsuccessful required
checks and expect `isTampered` to be true regardless of which scenario the detector identifies. In every
scenario the CLI compares the cast record kept from the vote response with the verification receipt and
requires `recorded_consistency_proof` to succeed.

For inclusion, the CLI uses finalized voter evidence or requests the vote's inclusion proof.
When the tree size is available, a CT verification error counts as non-inclusion. In real runs
the CLI verifies an available downloaded bundle and accepts a `dev_mode` result only in the
development flow. Browser Cast-as-Intended stays `not_run`. The
[verification contract](../verification/README.md#検証-check-と-verdict-authority) defines the full verdict.

### Failure diagnosis

| Symptom                              | What to inspect                                                                                                                                                                                                                       |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Session creation fails before voting | Check the server's capability signing secret (at least 32 characters, non-placeholder). For a 401 on an artifact, check session path, capability and any outer gate.                                                                  |
| Finalization times out               | Compare requested and effective waits in the run report. The adapter logs deadline, elapsed time, exit code, signal and last stage. Distinguish its own deadline from a nonzero host exit, an external signal or unconfirmed cleanup. |
| Invalid ImageID                      | Match the method and ImageID from `zkvm/target/release/host --print-image-id --json` to the mapping. Check the ELF's SHA-256 against `guestElfSha256` and the receipt and report ImageIDs against the mapped ID.                      |
| Fake receipt or unexpected fields    | Check real-prod feature builds. Inspect `*-receipt.json` for the receipt and `*-output.json` for journal fields and ImageID. Use [verified journal decode](../../verifier-service/README.md#cli-usage) for production receipts.       |
| Artifact download fails              | Check the top-level finalization identity, range, representation headers and size limits above. Compare the saved download digests when inspecting files.                                                                             |

For finalization regressions, run the focused use-case and Hono route tests:

```bash
pnpm test:run packages/application/src/finalize/usecases/finalize-session.test.ts packages/application/src/finalize/usecases/finalize-sync.test.ts apps/api/src/server/api/routes/hono.test.ts
```
