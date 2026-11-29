# GPU prover runtime contract

The App state machine calls the x86_64 prover synchronously on Lambda Managed
Instances. This document specifies the image and invocation contract for that
integration. Deployment wiring and live acceptance are separate work.

## Image and startup

Build `infra/docker/Dockerfile.prover` with the repository root as context,
`--platform linux/amd64`, and target `runtime`. The adapter at
`/opt/zkvm/bin/prover-runtime` is the image entrypoint. The CUDA build uses
the pinned Amazon Linux 2023 snapshot, signed CUDA 12.8 Update 1 packages,
and the Rust toolchain specified by the checksum-verified upstream RISC Zero
source. It compiles the locked upstream graph with the CUDA feature and a
Groth16-specific nvcc pre-include. The build checks the r0vm version, cubins
(sm_75, sm_86, sm_89), glibc requirements and dynamic driver dependency. This
stage has no repository-source COPY. Only its checked r0vm binary enters the
runtime. Lambda injects the driver. See the [CUDA notice](../../THIRD_PARTY_NOTICES.md#cuda-prover).

On a RISC Zero upgrade, record any change in the upstream checkout's Rust
compiler for `rzup` and CUDA `r0vm` (1.97.1 for 3.1.0). Change the modified
guest Rust pin only as part of a RISC Zero upgrade and regenerate the canonical guest evidence.
Keep application Rust pinned independently and advance it once the host and
verifier build and both Rust workspaces pass their gates. Retry the Groth16
CUDA build without the pre-include on the pinned base. Its necessity depends
on the upstream header order with glibc 2.34. Keep host and device assertions
enabled for that check.

The canonical build supplies the production host and artifact tool. Runtime
assembly checks the embedded method and ImageID against the deployed mapping.
Canonical prover CI also compares the guest ELF hash, development host and
production evidence. The adapter belongs to the zkVM Cargo workspace and its
license inventory. Linux Rust Tests runs its process tests with the pinned workspace
toolchain.

Use one T4, 3 vCPUs, 12 GiB of function memory, a 300-second function timeout,
and per-execution-environment concurrency 1. The function runs as a non-root user
(measured 993:990) with a read-only root filesystem and writable `/tmp`.

| Supplied by Lambda                                                                                             | Use                                                                                                                                                                     |
| -------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| AWS_ACCOUNT_ID, AWS_REGION                                                                                     | Twelve-digit artifact owner and region for the salt, writer, and state machine                                                                                          |
| AWS_LAMBDA_MAX_CONCURRENCY                                                                                     | Must equal `1`                                                                                                                                                          |
| AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY, AWS_SESSION_TOKEN                                                    | Execution-role credentials observed in the managed environment. Each initializer or invocation shell receives the values read from the adapter environment at its spawn |
| AWS_LAMBDA_RUNTIME_API, AWS_LAMBDA_FUNCTION_NAME, AWS_LAMBDA_FUNCTION_VERSION, AWS_LAMBDA_FUNCTION_MEMORY_SIZE | Runtime client endpoint and function metadata                                                                                                                           |
| Invocation ID and absolute deadline                                                                            | Runtime API context for each request                                                                                                                                    |

| Set in function configuration   | Accepted value or source                                                                                                                       |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| PROVER_IMAGE_DIGEST             | Published image manifest digest, `sha256:` and 64 lowercase hex digits. Set atomically with the image                                          |
| S3_PROOF_BUCKET                 | One bucket for the private input and finalization artifacts                                                                                    |
| PROVER_STATE_MACHINE_ARN        | Unqualified state machine ARN in the configured account and region. Derive from its fixed name if needed to avoid a Terraform dependency cycle |
| PROVER_START_ADMISSION_FUNCTION | Finalization writer function name in that region                                                                                               |
| RUNTIME_DEPLOYMENT_ENV          | `develop` or `main`                                                                                                                            |
| DEPLOYMENT_ID, APP_SOURCE_SHA   | `dep_` and 32 lowercase hex digits, and full lowercase Git SHA respectively                                                                    |
| DEPLOY_MODE                     | `normal` or `rollback`                                                                                                                         |
| LOG_IP_HASH_SALT_REF            | Target's existing Secrets Manager name for `app/secrets/log-ip-hash-salt`, scoped to the deployment tier                                       |

The adapter owns the prover profile. It sets `RUNTIME_PROFILE=target-aws-async`
for its children even when the application uses `target-aws-async-quiesced`.
Omit the variable from function configuration. Publication was observed to start
one environment before the requested zero minimum took effect about two minutes
later. That environment must finish initialization during a quiesced deployment.

Before polling, the adapter disables core dumps, registers as a child subreaper,
checks for surviving processes, clears scratch, and runs its initializer with
no new privileges. The initializer checks the image files, initializes the injected
CUDA driver, requires one device, checks the `r0vm` version, and reads the salt
once using the execution role. The returned secret name and ARN must match the
reference, account and region. The salt stays in memory and the private child
environment. A 45-second watchdog bounds initialization.

Initialization failure and subsequent runtime retirement exit with status 1
and emit one JSON error record. For example, a refused secret read emits
`{"level":"error","event":"prover_environment_unusable","step":"secret_read"}`.
A configuration error names only the variable in `step`. The initializer reports
`files`, `gpu_driver`, `r0vm_version`, `secret_read` or `secret_shape`. Other
step names identify the failed runtime check, including `subreaper`,
`descendant_check`, `descendant_reap`, `prover_process_scan`, `prior_prover`,
`workspace_cleanup`, and the initialization or invocation deadline. Subprocess
diagnostics and rejected values stay out of the record.

## Request and response

Send exactly these fields as a JSON object. The state machine projects the three
start-identity fields from dispatcher input. It supplies the digest used by
signature verification and the execution identity from its own context.

```json
{
  "imageDigest": "sha256:<64 lowercase hex digits>",
  "startPayload": {
    "sessionId": "session-a",
    "finalizationId": "attempt-a",
    "queuedAtMs": 1720000000000
  },
  "executionArn": "arn:aws:states:<region>:<account>:execution:<machine>:attempt-a",
  "finalizationId": "attempt-a",
  "inputS3Key": "sessions/session-a/attempt-a/input.json",
  "outputS3Prefix": "sessions/session-a/attempt-a"
}
```

Both objects are closed, including duplicate-field rejection. IDs use ASCII
letters, digits and hyphens. The queue time is a nonnegative safe integer in
Unix milliseconds. The execution name and both finalization IDs must agree.
The machine, session-scoped input key and output prefix must match exactly.
The request ID comes from Lambda context. The event cannot supply shell
arguments, static configuration, local paths or credentials.

A digest mismatch returns the function error `ImageDigestMismatch` before
writer admission, private input access or shell launch. Invalid events return
`InvalidProverRequest`. A match binds the caller's verified digest to the
configured image. The deployment owner must bind that setting to the actual
image digest on every update.

The successful response payload is JSON `null`. A failed attempt raises a
function error with constant type and message `ProverTaskFailed`. Treat function
errors and ambiguous service failures as terminal. Retry only a service throttle
that guarantees execution never started. Artifact references already belong
to the caller. Request bytes, shell diagnostics, secret values and artifact
locations are excluded from responses and function logs.

## Invocation lifecycle

1. Before each event the adapter checks process quiescence, removes
   `/tmp/prover-work` and checks its absence. For an admitted event it creates a
   fresh mode-0700 directory at `/tmp/prover-work/<Lambda request ID>`. It launches
   one shell via `setpriv --no-new-privs` in a new session and process group.
   Processes outside that session cannot join the group targeted by TERM and KILL.
2. The adapter sets `PROVER_INVOCATION_ID`, `PROVER_START_PAYLOAD`,
   `PROVER_EXECUTION_ARN`, `FINALIZATION_ID`, the S3 bucket/key/prefix inputs,
   and `PROVER_WORK_DIR` in the child's environment. Current directory, HOME,
   TMPDIR, CUDA cache, downloaded input, sibling host artifacts, marker retry
   metadata, admission files and public ZIP staging all belong to this request.
   Outputs are under its `output/`. Shell data streams are suppressed. Only the
   entrypoint's structured JSON log and summary records are forwarded.
3. The shell requires the writer's matching RUNNING response before fetching
   input or installing failure-marker handling. It runs the production host
   with the CUDA IPC prover, a 120-second host timeout and 10-second kill grace.
   ZIP membership inspection and expected S3 owner checks precede delivery.
   A post-admission error attempts to publish the bounded, create-only
   [failure marker](prover-failure-marker-contract.json). A concurrent signal
   after durable publication preserves success. A hard kill can prevent marker
   delivery. The caller handles a missing marker as an unclassified failure.
4. The adapter sends TERM to the shell group 25 seconds before the invocation
   deadline, then KILL after 10 seconds. Once the shell exits, it kills and reaps
   any adopted descendants, including separate process groups and sessions.
   A shell that left descendants fails the attempt. Success requires exit zero,
   a quiescent process tree and verified scratch removal.
   A watchdog reserves the final five seconds for the Runtime API. An uncertain
   process or filesystem state, supervision failure or watchdog expiry exits the
   runtime before another poll.

### Process ownership and replacement

With the Linux child subreaper registered, orphaned descendants are adopted
even if they change process groups or call `setsid`. The reaper waits for all
child types across threads until `waitpid(-1, WNOHANG | __WALL)` returns
`ECHILD`. With one invocation at a time, that kernel result establishes that no
descendant of this adapter remains. The adapter requires `ECHILD` on both sides
of initialization and each invocation, including a rejected event. Other
platform or extension processes may share the environment. Signals go only to
the launched shell group and the adapter's adopted children.

A new adapter cannot wait on children of a previous incarnation. At each
quiescence check it also inspects visible process identities. An exact match for
the installed host, `r0vm`, artifact tool, or Bash running the installed
entrypoint or initializer retires the environment before scratch reuse. The scan
uses `/proc/<pid>/exe` and, for scripts or a hidden executable, the leading
NUL-delimited launch arguments. It never signals a PID found by the scan. An
inaccessible or already exited PID gives no identity. A hidden survivor or one
whose executable and arguments no longer identify the prover could escape this
check if the platform restarted the adapter in place. AWS describes unhealthy
Managed Instances containers as terminated and replaced.
[AWS execution environment lifecycle](https://docs.aws.amazon.com/lambda/latest/dg/lambda-managed-instances-execution-environment.html)

A probe on a `g4dn.xlarge` function on November 26, 2026 measured the platform
behavior that this design relies on:

- The environment showed two processes: `init` as PID 1, owned by root with an
  unreadable `exe`, and the runtime as its child under uid 993. The kernel was
  6.1.190.
- `PR_SET_CHILD_SUBREAPER` succeeded, an orphaned grandchild was adopted by the
  runtime, `/proc/self/task/<tid>/children` listed the runtime's child, and
  `setpriv --no-new-privs` ran.
- When the runtime exited with status 1 during an invocation, the caller
  received the function error `Runtime.ExitError`. Lambda terminated the
  execution environment within 0.4 seconds and created a new one on the same
  instance 6.2 seconds after the exit. The new environment had an empty `/tmp`,
  and a detached process that the old runtime had left behind was gone.

## Checks

The Linux tests exercise interruption after input fetch, a shell that exits
ahead of an independently grouped host and prover, two warm invocations, stale
files at entry, digest rejection, unrelated visible processes and surviving prover identities. The shell harness exercises bundle, signal,
admission and marker semantics with stubbed AWS calls.

```sh
cargo test --locked --manifest-path zkvm/Cargo.toml -p prover-runtime
pnpm test:entrypoint-bundle
scripts/tests/prover-container-smoke.sh <built-image>
```

The network-isolated Docker smoke inspects the actual image entrypoint and
architecture, requires init failure on missing configuration, and runs the invocation shell with stub hosts under the measured
identity and filesystem posture. Managed T4 acceptance covers cold and warm
largest-input proofs and receipt verification, quiesced publication, access to
the real secret and injected driver, and deadline interruption with this
adapter. Confirm execution-role credential
refresh across a long-lived warm environment. The credentials were observed in
the three environment variables above. Refresh across hours has not been
measured. Idle environments scaled to zero about 16 minutes after their last
invocation.

## Published image identity

The build must compare the embedded host ImageID with the source mapping and set the OCI config
label `org.stark-ballot.image-id` to that checked value before signing. The App smoke reads the
label from the checksum-verified config of the exact published linux/amd64 manifest. Supply a fresh
`DEPLOYMENT_ID` for each deployment, including another attempt with the same digest.
