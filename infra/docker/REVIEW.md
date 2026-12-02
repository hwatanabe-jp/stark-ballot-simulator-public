# GPU prover runtime contract

App Terraform configures the state machine to call the published x86_64 prover
synchronously on Lambda Managed Instances. Pipeline Smoke checks the published
function and state machine against the plan.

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
runtime. The image assumes Lambda supplies `libcuda.so.1`. Without it, `r0vm`
cannot load. See the [CUDA notice](../../THIRD_PARTY_NOTICES.md#cuda-prover).

On a RISC Zero upgrade, record any change in the upstream checkout's Rust
compiler for `rzup` and CUDA `r0vm` (1.97.1 for 3.1.0). Change the modified
guest Rust pin only as part of a RISC Zero upgrade and regenerate the canonical guest evidence.
Keep application Rust pinned independently and advance it once the host and
verifier build and both Rust workspaces pass their gates. Retry the Groth16
CUDA build without the pre-include on the pinned base. Its necessity depends
on the upstream header order with glibc 2.34. Keep host and device assertions
enabled for that check.

The canonical build supplies the production host and artifact tool. Runtime
assembly checks the embedded method and ImageID against `public/imageId-mapping.json`
copied from the selected source checkout.
Canonical prover CI also compares the guest ELF hash, development host and
production evidence. The adapter belongs to the zkVM Cargo workspace and its
license inventory. Linux Rust Tests runs its process tests with the pinned workspace
toolchain.

Use one T4, 3 vCPUs, 12 GiB of function memory, a 300-second function timeout,
and per-execution-environment concurrency 1. The runtime assumes a non-root
user, a read-only root filesystem and writable `/tmp`. It rejects root at
startup and retires if it cannot create or clear its private workspace.

| Supplied by Lambda                                                                                             | Use                                                                                                                          |
| -------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| AWS_ACCOUNT_ID, AWS_REGION                                                                                     | Twelve-digit artifact owner and region for the salt, writer, and state machine                                               |
| AWS_LAMBDA_MAX_CONCURRENCY                                                                                     | Must equal `1`                                                                                                               |
| AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY, AWS_SESSION_TOKEN                                                    | Required execution-role credentials. The adapter reads its environment for each initializer or invocation shell it launches. |
| AWS_LAMBDA_RUNTIME_API, AWS_LAMBDA_FUNCTION_NAME, AWS_LAMBDA_FUNCTION_VERSION, AWS_LAMBDA_FUNCTION_MEMORY_SIZE | Runtime client endpoint and function metadata                                                                                |
| Invocation ID and absolute deadline                                                                            | Runtime API context for each request                                                                                         |

| Set in function configuration   | Accepted value or source                                                                                                                       |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| PROVER_IMAGE_DIGEST             | Published image manifest digest, `sha256:` and 64 lowercase hex digits. Set atomically with the image                                          |
| S3_PROOF_BUCKET                 | One bucket for the private input and finalization artifacts                                                                                    |
| PROVER_STATE_MACHINE_ARN        | Unqualified state machine ARN in the configured account and region. Derive from its fixed name if needed to avoid a Terraform dependency cycle |
| PROVER_START_ADMISSION_FUNCTION | Finalization writer function name in that region                                                                                               |
| RUNTIME_DEPLOYMENT_ENV          | `develop` or `main`                                                                                                                            |
| DEPLOYMENT_ID, APP_SOURCE_SHA   | `dep_` and 32 lowercase hex digits, and full lowercase Git SHA respectively                                                                    |
| DEPLOY_MODE                     | `normal` or `rollback`                                                                                                                         |
| LOG_IP_HASH_SALT_REF            | Target's SSM parameter name for `app/secrets/log-ip-hash-salt`, scoped to the deployment tier                                                  |

The adapter owns the prover profile. It sets `RUNTIME_PROFILE=target-aws-async`
for its children even when the application uses `target-aws-async-quiesced`.
Omit the variable from function configuration. The prover must initialize even
during a quiesced deployment because publication can start an environment before the zero minimum takes effect.

Before polling, the adapter disables core dumps, registers as a child subreaper,
checks for surviving processes, clears scratch, and runs its initializer with
no new privileges. The initializer checks the image files, initializes the injected
CUDA driver, requires one device, checks the `r0vm` version, and reads the salt
once using the execution role. The returned parameter name, ARN and `SecureString`
type must match the reference, account and region. The salt stays in memory and the private child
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

The adapter reads `imageDigest` first. A mismatch returns `ImageDigestMismatch`
before other field checks, shell launch, writer admission or private input access.
An unreadable digest or an invalid request with a matching digest returns
`InvalidProverRequest`. On every update, the deployment owner must bind the configured digest to the published image.

The successful response payload is JSON `null`. An unsuccessful supervised task
raises a function error with type and message `ProverTaskFailed`. The runtime
retires if supervision fails, the worker fails or the watchdog expires. Treat
function errors and ambiguous service failures as terminal. Retry only a service throttle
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
3. The shell sends the writer a `RUNNING` request. Before fetching input or
   installing failure-marker handling, it requires `status: "success"`,
   `state.status: "running"` and matching session and finalization IDs. It runs
   the production host with the CUDA IPC prover, a 120-second host timeout and 10-second kill grace.
   ZIP membership inspection and expected S3 owner checks precede delivery.
   A post-admission error attempts to publish the bounded, create-only
   [failure marker](prover-failure-marker-contract.json). A concurrent signal
   after durable publication preserves success. A hard kill can prevent marker
   delivery. For `PROVER_TASK_FAILED`, the writer uses a valid marker's category
   and falls back to `prover_execution` if the marker is missing or invalid.
4. The adapter sends TERM to the shell group 25 seconds before the invocation
   deadline, then KILL after 10 seconds. Once the shell exits, it kills and reaps
   any adopted descendants, including separate process groups and sessions.
   A shell that left descendants fails the attempt. Success requires exit zero,
   a quiescent process tree and verified scratch removal.
   A watchdog reserves the final five seconds for the Runtime API. An uncertain
   process or filesystem state, supervision failure or watchdog expiry exits the
   runtime before another poll.

### Process ownership and replacement

The adapter assumes Linux permits `PR_SET_CHILD_SUBREAPER` and `setpriv --no-new-privs`
and lists adopted children in `/proc/self/task/<tid>/children`. It retires if
registration, restricted initializer launch or descendant cleanup fails. The subreaper
adopts orphaned descendants even if they call `setsid` or change process groups. It waits for all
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
inaccessible or already exited PID gives no identity. Retirement assumes Lambda
fails the in-flight invocation and replaces the environment, discarding its
processes and private scratch. If Lambda restarts the adapter in place, a hidden
survivor or one whose executable and arguments no longer identify the prover
can escape the scan and retain access to scratch.
[AWS execution environment lifecycle](https://docs.aws.amazon.com/lambda/latest/dg/lambda-managed-instances-execution-environment.html)

## Checks

The Linux tests copy a local fixture and run Bash and `sleep` as host and prover
stand-ins in a separate session. They check cleanup after interruption or early
shell exit, warm reuse, stale files, digest rejection and surviving prover identities
among unrelated processes. The shell harness checks bundle, signal, admission and
marker semantics with stubbed AWS calls.

```sh
cargo test --locked --manifest-path zkvm/Cargo.toml -p prover-runtime
pnpm test:entrypoint-bundle
scripts/tests/prover-container-smoke.sh <built-image>
```

The network-isolated Docker smoke checks the image entrypoint, architecture and
init failure on missing configuration. It runs stub hosts through the invocation
shell as a non-root user with a read-only root filesystem.
Normal develop Smoke runs one S0 proof, verifies the receipt and rejects a modified seal.
Cold and warm starting conditions and managed deadline interruption require separate evidence.
Quiesced develop Smoke checks closed session admission, paused queue consumers, zero minimum and maximum scaling, and a drained fleet.
With a minimum of zero, an idle fleet can scale to zero.

Warm reuse assumes valid execution-role credentials at each child launch. If
expired values persist, the next shell's AWS calls fail. Confirm refresh across
credential expiry in the same warm environment.

## Published image identity

The build must compare the embedded host ImageID with the source mapping and set the OCI config
label `org.stark-ballot.image-id` to that checked value before signing. The App smoke reads the
label from the checksum-verified config of the exact published linux/amd64 manifest. Supply a fresh
`DEPLOYMENT_ID` for each deployment, including another attempt with the same digest.
