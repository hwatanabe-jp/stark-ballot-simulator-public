# zkVM Prover Workspace

The RISC Zero guest tallies the votes supplied to the host and commits the result to a journal.
The [guest specification](../public-book/src/zkvm/guest-program.md) defines the tally rules,
and the [verifier CLI](../verifier-service/README.md#cli-usage) checks the resulting receipt.

## Architecture and Sources of Truth

| Owner                                                              | Contract                                                                                                                                                  |
| ------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Rust contract core](./contract-core/src/types.rs)                 | Input and logical journal types, field order and method version. The core also owns commitment encoding, inclusion proofs, bitmap roots and work budgets. |
| [Guest](./methods/guest/src/main.rs)                               | Reads the private input, applies the [tally rules](./methods/guest/src/tally.rs) and commits `VerificationOutput`.                                        |
| [Host](./host/src/main.rs)                                         | Parses JSON, runs the embedded guest and writes raw artifacts. The [artifact tool](./host/src/artifacts.rs) projects and checks the public audit files.   |
| [TypeScript contract](../packages/zkvm-contract/src/zkvm/types.ts) | Application input and journal types. [Host I/O](../packages/zkvm-contract/src/zkvm/host-io.ts) converts between application and host representations.     |
| [Prover runtime](./prover-runtime/)                                | Linux invocation admission, process supervision and scratch cleanup for the GPU function.                                                                 |

The [semantic descriptor](./contract-core/src/current-zkvm-semantic-contract.json) records
Rust constants and field order, including the host's optional `election_config` and the public
input's filename, schema, version and fields. Rust tests compare it with the actual serde order.
Its `semanticSha256` hashes the key-sorted, whitespace-free JSON body. TypeScript admits the
exact keys and fingerprint before exposing the descriptor to server code and tools.
Browser code consumes only the generated method,
input-format, tally-width, domain-tag and host-journal-key projection. Build and import checks
keep the full descriptor and private artifact names out of browser assets.

### Shared-core laws

| Law                                                                                                                                                                                                         | Rust implementation and tests                                                     | TypeScript implementation and tests                                                                                                                                                                                                                                                     |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Input commitment.** Permuting the votes preserves the encoded bytes. Sort by index, then commitment bytes, then Merkle-path bytes in lexicographic order (shorter path first when one is a prefix).       | [Encoder, ordering and exact vector tests](./contract-core/src/encoding.rs)       | [Encoder](../packages/zkvm-contract/src/zkvm/types.ts), [permutation and tie-break tests](../packages/zkvm-contract/src/zkvm/input-commitment.property.test.ts), [exact vector tests](../packages/zkvm-contract/src/zkvm/formal-input-commitment-vectors.test.ts)                       |
| **RFC 6962 inclusion.** Promote an unpaired node at odd widths. A valid path reconstructs the root. Changing the leaf, path or root fails verification.                                                     | [Proof fold and TypeScript fixture tests](./contract-core/src/inclusion_proof.rs) | [Tree and proof implementation](../packages/merkle/src/rfc6962-merkle-tree.ts), [tree tests](../packages/merkle/src/rfc6962-merkle-tree.test.ts), [odd-width golden vectors](../scripts/tests/rfc6962-golden-vectors.test.ts)                                                           |
| **Bitmap roots.** Each slot has one leaf. Its commitment binds value, kind, index and a nonce derived from the private seed. Each kind's root must match the independent HMAC/CT calculation for that kind. | [Bitmap implementation and vector tests](./contract-core/src/bitmap.rs)           | [Leaf and root construction](../packages/zkvm-contract/src/zkvm/bitmap-core.ts), [proof properties](../packages/verification/src/merkle/bitmap-merkle-tree.property.test.ts), [formal root and proof vectors](../packages/verification/src/merkle/formal-bitmap-merkle-vectors.test.ts) |

The [guest property tests](./methods/guest/src/property_tests.rs) exercise all three laws,
including tampered inclusion paths and the independent bitmap oracle. The [fixture generators](../scripts/tests/README.md#fixture-vector-and-proof-diagnostics)
own the TypeScript-to-Rust RFC 6962 and bitmap golden files under `contract-core/testdata/`.
Rust also serializes the bitmap artifact sentinel that the [TypeScript admission test](../packages/zkvm-contract/src/zkvm/bitmap-artifacts.test.ts) reads.
TypeScript checks all six [formal vector families](../docs/formal/README.md#models-and-vector-consumers) generated by Lean.
Rust checks the input-commitment, bitmap and guest-model families. Each consumer checks the envelope shape
and modeled bounds against its contract and recomputes the fingerprint from the envelope contents.

Use the [full-guest benchmark](../scripts/tests/README.md#full-guest-production-benchmark)
to measure the ballot verifier with its commitment, inclusion and bitmap work.

## Toolchain and Features

The current pins are:

- host Rust: **1.100.1**
- RISC Zero guest Rust toolchain: **`r0.1.97.0`**
- RISC Zero: **3.1.0**

Rotate the host, its IPC prover (`r0vm`) and the verification worker together.
Keep RISC Zero at 3.1.0 or later because 3.1.0 fixes rv32im execution-boundary and `sys_read` range-check flaws
that make earlier releases unsound for this project's Composite receipts, as well as a CUDA kernel bounds issue
([3.1.0 release notes](https://github.com/risc0/risc0/releases/tag/v3.1.0),
[GHSA-g6qg-9j8p-7j87](https://github.com/risc0/risc0/security/advisories/GHSA-g6qg-9j8p-7j87),
[GHSA-qvmf-qrrq-p2w4](https://github.com/risc0/zirgen/security/advisories/GHSA-qvmf-qrrq-p2w4), [CUDA fix](https://github.com/risc0/risc0/issues/3803)).
The rv32im seal format and control root in 3.1.0 differ from those in earlier releases, so receipts do not verify
across that boundary in either direction. Regenerate receipts for the new verifier and retest consumers of
`inner.Composite.segments[].seal`, including the tamper check.

The host Rust pin is declared in `rust-toolchain.toml`, `zkvm/rust-toolchain.toml`
and `verifier-service/rust-toolchain.toml`. RISC Zero versions and crate features are declared
in the workspace Cargo manifests. See the [image toolchain review](../infra/docker/REVIEW.md#image-and-startup) when changing pins.

Guest crates use `no_std`. With `risc0-zkvm` defaults disabled, the guest selects `heap-embedded-alloc`,
the proving host selects `client` and `bonsai`, and the native verifier selects `std`.
The host `production` feature enables `risc0-zkvm/disable-dev-mode`, so proving rejects
`RISC0_DEV_MODE=1`. ImageID-only mode returns before the prover starts.

See the [RISC Zero setup guide](../docs/guides/risc0-setup.md) for installation.

## Build, Test, Prove, and Verify

Run from the repository root. `pnpm build:zkvm` builds the production host and
`pnpm build:zkvm:dev-mode` builds the dev-mode-capable host. Both write
`zkvm/target/release/host`. For a receipt matching the deployed ImageID, use the
[canonical build](#canonical-x86_64-build).

### Run the checked-in fixtures

Build the development binaries from the [canonical x86_64 build](#canonical-x86_64-build)
and install jq. The diagnostic runs both inputs with the exported development host and r0vm,
compares the complete journals, and checks the ImageID against `public/imageId-mapping.json` in the checkout.

```bash
RISC0_SERVER_PATH="$PWD/.tmp/prover-cli/r0vm" bash scripts/tests/test-zkvm.sh .tmp/prover-cli/host
```

The valid input yields `rejectedRecords = 0` and `excludedSlots = 0`. The tampered
fixture yields a nonzero `rejectedRecords`. To run just the valid fixture, choose
the invocation for the installed host:

```bash
# Development host, fake receipt
RISC0_SERVER_PATH="$PWD/.tmp/prover-cli/r0vm" RISC0_DEV_MODE=1 ./zkvm/target/release/host zkvm/test-data/test-fixture-valid.json

# Canonical production host, production receipt
env -u RISC0_DEV_MODE ./zkvm/target/release/host zkvm/test-data/test-fixture-valid.json
```

Regenerate the two inputs, both expected guest journals and the valid fixture's two private bitmap snapshots with
`pnpm tsx scripts/tests/generate-zkvm-fixtures.ts`. Reproduce other host outputs locally
with the build under investigation. For a receipt and its proof-bound values use the
[verifier commands](../verifier-service/README.md#cli-usage).

### Run contract tests

Host Cargo runs both workspaces in `pnpm rust:verify`. The full run requires the pinned guest compiler,
`cargo-risczero` and `r0vm` to build and execute the embedded guest.
`pnpm rust:verify native` runs formatting, Clippy and the verifier, core, prover-runtime, guest-library
and non-proving host tests with host Rust. To isolate compatibility, budget or encoding failures, use the workspace tests:

```bash
cd zkvm
RISC0_DEV_MODE=1 cargo test
cargo test -p contract-core
cargo test -p contract-core --test current_semantic_contract
cargo test -p guest property_
```

## Input Contract

`host <INPUT_JSON_PATH>` reads the JSON from `serializeZkvmAggregatorInput()`. The
[valid fixture](./test-data/test-fixture-valid.json) shows the snake_case input and vote records.
The optional host-only `election_config` accepts `totalExpected`, `choices`, `version`, `botCount`
and `merkleTreeDepth`. Unknown top-level, vote and configuration keys are rejected. The Rust timestamp is a `u64`
in Unix milliseconds. The TypeScript serializer requires a positive safe integer.

| Bound                                                                                             | Enforcement         |
| ------------------------------------------------------------------------------------------------- | ------------------- |
| `tree_size` is 1–1,000,000. `total_expected` and presented vote count are each at most 1,000,000. | Host and guest      |
| Each record has at most 65,535 Merkle path nodes. The sum across records is at most 1,000,000.    | Host and guest      |
| Estimated structural input is at most 64 MiB.                                                     | Host and guest      |
| Serialized input file is at most 64 MiB.                                                          | Host before proving |

The guest checks the budget before journal emission. Checked tally increments reject overflow.
The candidate counts sum to the valid vote count, and none can exceed the presented record count.
The [input commitment](../public-book/src/protocol/input-commitment.md) binds the public subset.
Vote openings and the 32-byte, CSPRNG-generated `bitmap_seed` remain private.

## Raw Host Artifacts

The host writes files beside its input. ImageID-only mode reads no input and writes no artifacts.

| Host file            | Contents and use                                                                                                                                                                                                                                                                 |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `*-receipt.json`     | Envelope with top-level `receipt` and the compiled guest's `image_id`. Deserialize the RISC Zero receipt by variant. A Composite receipt has `inner.Composite.segments[].seal`, a dev-mode receipt has `inner.Fake`, and other SDK variants have their own seal representations. |
| `*-output.json`      | The host calls `receipt.journal.decode::<VerificationOutput>()` and writes camelCase JSON. UUIDs and hashes are byte arrays. The host adds `imageId` as comparison metadata.                                                                                                     |
| `*-bitmap.json`      | Exact counted bitmap when its reconstructed root matches the journal's `includedBitmapRoot`. Fields are `schema` (`stark-ballot.included_bitmap`), `version` (`1.0`), `treeSize`, `bitmapSeed`, `includedBitmapRoot` and `includedBitmap`.                                       |
| `*-seen-bitmap.json` | Exact presented-index bitmap when its reconstructed root matches `seenBitmapRoot`. The corresponding schema is `stark-ballot.seen_bitmap`, with `seenBitmapRoot` and `seenBitmap` and the same version, size and seed fields.                                                    |

The two bitmap files support session restoration and [per-slot opening proofs](../public-book/src/protocol/bitmap-merkle.md).
Either single-fixture command above writes the decoded journal beside the input for inspection with `jq`.

```bash
jq '{methodVersion, excludedSlots, rejectedRecords, inputCommitment}' zkvm/test-data/test-fixture-valid-output.json
```

The receipt's `journal.bytes` use RISC Zero serde. Rust tests round-trip the logical fields.
The [guest chapter](../public-book/src/zkvm/guest-program.md#レシート内部と-json-の表現) describes
the host projection, verified decode and public `journal.json`. The synchronous builder selects
public fields with [`toPublicZkvmJournal()`](../packages/zkvm-contract/src/zkvm/public-journal.ts),
and the async artifact tool uses Rust's `public_journal()`. Independent verification
takes the journal from the production receipt that passed against the release ImageID. The
verifier checks top-level `image_id` even when the application also supplies `imageId` in the
envelope or nested receipt. To compare receipt sizes or timings, hold the input, build, proof
mode, hardware, serialization and compression constant.

## ImageID Trust and Rotation

`zkvm/target/release/host --print-image-id` reports the embedded guest ImageID without
proving. Add `--json` for `imageId` and `methodVersion`. Compare the method and ImageID
with the [mapping](../public/imageId-mapping.json) shipped in the deployment. Its `current`
key selects method 15. Each mapping entry records one canonical guest ImageID, guest ELF
SHA-256, RISC Zero release, guest toolchain and Dockerfile path and stage. The API rejects
unsupported methods and invalid or absent mappings. The verification worker checks the work
item against its deployed copy. Setting `EXPECTED_IMAGE_ID` in the verification environment
fails startup.

### Canonical x86_64 build

From the repository root, use a native x86_64 Docker builder and the pinned
BuildKit driver. The Dockerfile uses its bundled frontend, the Amazon Linux
snapshot, and fixed source and Cargo paths. A different checkout or registry
path inside the build can change the guest ELF.

```bash
docker buildx create --name ballot-prover --driver docker-container \
  --driver-opt "image=$(cat infra/docker/prover-buildkit-image.txt)" --use
docker buildx build --platform linux/amd64 -f infra/docker/Dockerfile.prover \
  --target evidence --output type=local,dest=.tmp/prover-evidence .
cat .tmp/prover-evidence/image-id.json .tmp/prover-evidence/guest.sha256
```

To run the development receipt flow on x86_64 Linux, export the development
host, verifier and r0vm from the same builder. The build checks the guest ELF,
program binary and embedded ImageID against the production evidence.

```bash
docker buildx build --platform linux/amd64 -f infra/docker/Dockerfile.prover \
  --target cli-binaries --output type=local,dest=.tmp/prover-cli .
install -Dm755 .tmp/prover-cli/host zkvm/target/release/host
install -Dm755 .tmp/prover-cli/verifier-service verifier-service/target/release/verifier-service
PATH="$PWD/.tmp/prover-cli:$PATH" RISC0_SERVER_PATH="$PWD/.tmp/prover-cli/r0vm" pnpm test:cli:real-dev
```

For a production receipt, export the production host into the release
directory. With the released CPU r0vm on PATH, build the production verifier
and run the S0 check.

```bash
docker buildx build --platform linux/amd64 -f infra/docker/Dockerfile.prover \
  --target production-binaries --output type=local,dest=zkvm/target/release .
pnpm build:verifier-service
pnpm test:cli:real-prod:s0
```

### Rotating a mapped guest

The canonical host reports the method and ImageID in `image-id.json`. The evidence target
exports the measured entry in `guest-build.json`. CI prints the computed ImageID and guest
ELF SHA-256 and compares the complete mapping entry. Investigate a different result for
identical inputs using the pinned container paths. A toolchain change can alter the ImageID
while preserving the journal method. Review and commit the guest and mapping together. With existing sessions, account for stored verification results before rotation:
the handler can return a saved success for the same finalization before it reads the mapping
or checks the receipt again.

For a guest, public input, proof input, journal, bundle-format or ImageID change, build the host,
run the unit suite and real-dev, and pass the normal develop pipeline Smoke for that commit.
Smoke verifies a production S0 receipt and requires rejection of the modified seal.
The [completion matrix](../scripts/tests/README.md#completion-gates-by-change-area) lists the commands.

## Integration

### Synchronous/local

The [executor factory](../packages/node-adapters/src/zkvm/executor-factory.ts) uses the resolved
runtime proof profile. For mock execution the [JavaScript executor](../packages/node-adapters/src/zkvm/mock-executor.ts)
recomputes commitments, checks choices and duplicates, tallies the supplied votes and builds
the kind-specific bitmap roots. The bot service supplies its votes before finalization. The
mock skips Merkle inclusion-proof verification and returns an application test object. Real-dev
executes the guest's inclusion checks with a fake development receipt. Real-prod generates
a production STARK receipt. See [CLI modes](../docs/guides/cli.md#modes) for build selection.

The [local Rust host adapter](../packages/node-adapters/src/zkvm/executor.ts) sets the child process
environment from the profile, serializes the input, validates the host journal, normalizes UUID/hash
fields and restores the available exact bitmaps. It passes the receipt payload to synchronous
finalization, where the normalizer requires a seal and journal. On success or failure, the adapter
attempts to delete the temporary input and four host outputs. Missing files are harmless.
Other deletion errors produce a safe warning and preserve the original result.

The host runs in its own POSIX process group on Linux, WSL or macOS. The adapter enforces a
30-minute deadline. On timeout or host exit it sends SIGTERM to the owned group. Cleanup finishes
once the host streams close and the group exits. If cleanup is still pending after five seconds,
the adapter sends SIGKILL and waits up to one more second. Success requires confirmed group
termination. A child that creates a separate session is outside that group. On SIGTERM or
SIGINT the static server stops admission, waits for owned hosts and closes remaining connections
so artifact cleanup can finish. A server killed with SIGKILL cannot run that handler.

Diagnostics distinguish spawn failure, nonzero exit, external signal, shutdown and deadline.
They record deadline, elapsed time, exit code, signal and the last admitted stage
(`starting`, `proving` or `output_decoded`). Raw host streams are drained. For client timeouts
and saved run reports see [CLI evidence and failures](../docs/guides/cli.md#run-evidence-and-failures).

### Asynchronous

The GPU invocation shell obtains RUNNING admission for the attempt before reading private input.
The [artifact tool](./host/src/artifacts.rs) requires `election_config` for async projection,
rejects duplicate indices, computes the config, input and STH hashes and checks the serialized
artifacts together. It derives the method and public-input schema/version from the Rust contract.
Change the artifact tool and semantic descriptor with the Rust types when the journal changes.

The shell copies the host receipt, packages the checked public projections under the
[public bundle manifest](../packages/verification/src/verification/public-bundle-manifest.json)
and promotes each available exact bitmap to a private artifact. A missing bitmap produces a
warning and ZIP creation continues. The verification report is delivered
separately. The [verification contract](../docs/verification/README.md#proof-bundle) owns ZIP
membership and delivery. The [GPU runtime contract](../infra/docker/REVIEW.md) and
[async prover specification](../public-book/src/aws/async-prover.md)
cover image admission, retries, timeouts, process cleanup and terminal outcomes.

## License

Apache-2.0
