# verifier-service

This standalone Rust CLI verifies a RISC Zero receipt against the expected guest ImageID.
Use `verify` for the verifier report and `decode-journal` to inspect the journal bound to a
verified production receipt. The [verification contract](../docs/verification/README.md)
defines the additional checks on the public bundle, ballots and claimed tally.

## What It Accepts

Both commands use the same receipt discovery and parser.

| Input                | Receipt selected                                                                                   |
| -------------------- | -------------------------------------------------------------------------------------------------- |
| JSON file            | The named file. Use this form to select a particular host fixture.                                 |
| Directory            | The first sorted regular file named `receipt.json` or ending in `-receipt.json` in that directory. |
| ZIP archive (`.zip`) | The first entry in archive order whose name ends with `receipt.json`.                              |

The 64 MiB limit applies to the receipt file or the selected ZIP entry after expansion. ZIP limits are 256 MiB and 10,000 entries.

Filename matching for directory and ZIP discovery is case-insensitive. The verifier accepts
a raw RISC Zero `Receipt` JSON payload or a top-level object containing `receipt`.
For a non-development receipt it requires top-level `image_id` metadata and checks it against
the expected ImageID before calling `Receipt::verify(expected_image_id)`. A nested
`receipt.imageId` does not satisfy the metadata check. Selecting a ZIP verifies its receipt.
For a comparison with the adjacent public artifacts, use the [bundle audit](../public-book/src/reproducibility/audit-bundle.md).

## Build

From the repository root, run `pnpm build:verifier-service` for production proofs and
release artifacts. The `production` feature enables `risc0-zkvm/disable-dev-mode`. For local
development and fake-receipt diagnostics use `pnpm build:verifier-service:dev-mode`.
These run `cargo build --release --features production` and `cargo build --release`
respectively in this workspace. Both write `verifier-service/target/release/verifier-service`.
Neither build reports a fake receipt as successful.

## CLI Usage

Public audit coverage begins with the [method-15 guest and registered ImageID](../public-book/src/reproducibility/audit-bundle.md#公開監査の対象範囲) identified in `public/imageId-mapping.json`. Earlier receipts require the registration in effect when they were issued. This repository does not distribute those registrations.

Use `public/imageId-mapping.json` from the public checkout that reproduces the guest registration used by the deployment.
The reader validates the mapping and returns `mappings[current].imageId`.
Pass it explicitly. The CLI rejects `EXPECTED_IMAGE_ID` in its environment at startup.
The argument must have exactly 64 hexadecimal characters, with an optional lowercase `0x`
prefix. The parser normalizes the value to lowercase with the prefix.

Both subcommands accept positional `<bundle-path> <expected-image-id>` or the options below.

| Option                      | Meaning                                                                           |
| --------------------------- | --------------------------------------------------------------------------------- |
| `-b`, `--bundle <path>`     | File, directory or ZIP containing the receipt.                                    |
| `-i`, `--image-id <id>`     | Expected guest ImageID.                                                           |
| `-o`, `--output <path>`     | Write the report (`verify`) or host-format JSON (`decode-journal`) to a file.     |
| `--expected-journal <path>` | Public journal to compare with the receipt's journal (`verify`). `-` reads stdin. |
| `--journal-output <path>`   | With `--expected-journal`, write the decoded journal of a production receipt.     |
| `-q`, `--quiet`             | Suppress stdout. Use with `--output` to retain the result.                        |
| `-h`, `--help`              | Print usage.                                                                      |

To check a release bundle and save the report, run from the matching source checkout:

```bash
./verifier-service/target/release/verifier-service verify /path/to/bundle.zip \
  --image-id "$(node verifier-service/scripts/read-image-id.mjs public/imageId-mapping.json)" \
  --output /tmp/verification.json
```

With `--expected-journal`, `verify` decodes the journal from the receipt it verified and compares
all guest fields with the given public journal. UUIDs and hashes are compared by value in any
admitted spelling, the tally is compared in order, and a stored `imageId` is left to the ImageID check.

To inspect the proof-bound fields without rerunning the prover, write to a file separate
from the bundle's `journal.json`:

```bash
./verifier-service/target/release/verifier-service decode-journal \
  --bundle /path/to/bundle.zip \
  --image-id "$(node verifier-service/scripts/read-image-id.mjs public/imageId-mapping.json)" \
  --output /tmp/receipt-journal.json \
  --quiet
```

`decode-journal` loads the receipt once, verifies that same receipt, decodes its RISC Zero
serde journal in Rust and checks the method version before emitting JSON. The result uses the
host's camelCase fields and UUID/hash byte arrays, plus `imageId` from the verified envelope.
The public journal represents UUIDs and hashes as strings; `verify --expected-journal` compares
the two by value. Fake receipts, failed verification, missing ImageID and unsupported methods
produce no decoded result.

## Output Format

A completed `verify` attempt emits a JSON report to stdout unless `--quiet` is set.
`--output` writes the same report to the requested path, including for rejected receipts.

| Exit | Report status            | Interpretation                                                                                                                                       |
| ---- | ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0    | `success`                | The proof verifies, the ImageIDs match and a given expected journal agrees with the receipt's journal.                                               |
| 1    | Depends on failure point | Invalid arguments, missing or unreadable input, parse or I/O error. A failure writing the output file can follow a report already printed to stdout. |
| 2    | `dev_mode`               | A development receipt was detected and rejected as production evidence.                                                                              |
| 3    | `failed`                 | Metadata, ImageID or proof verification failed, the expected journal differs, or the journal cannot be decoded. Read `errors`.                       |

The report carries `verifier_version`, RFC 3339 `verified_at`, `duration_ms`,
`expected_image_id`, `receipt_image_id` (null if absent or not a string), and the basenames
`bundle_path` and `receipt_path`. Inspect `status` together with the exit code:

- `success` requires `dev_mode_receipt: false` and omits `errors`.
- `dev_mode` requires `dev_mode_receipt: true`. A fake receipt whose `image_id` string names
  another ImageID yields `failed`; a missing or non-string `image_id` alone does not fail it.
- `failed` includes one or more nonempty error strings. The report omits `errors` when empty.

Rust checks the serialized reports against the deterministic examples in
[`testdata/`](./testdata/). The TypeScript verification package admits those same files
through the wire parser and exit/status protocol.

## Application Integration

The API selects a trusted bundle by `(sessionId, finalizationId)`. Local verification
invokes `invokeVerifierService` from `@stark-ballot/node-adapters/verifier-service-client`.
Pass `bundlePath`, `expectedImageId`, `expectedJournal` and `reportPath`. The adapter validates the
journal, sends it to the verifier on stdin, drains stdout and reads
the report from that file with a 1 MiB limit. It validates the full wire shape, exit/status
pair, expected ImageID and bundle basename against the invocation. A missing, malformed or
mismatched report fails closed. The file keeps both basenames. The adapter's `report`
and the API's `data.verifierResult.report` omit them.

For target AWS verification the API resolves the trusted S3 locator and expected ImageID and
queues the work. The verification worker reads the succeeded finalization for that work, admits the
bundle, runs the verifier with that finalization's journal, uploads the artifacts and persists the
terminal result. `pnpm terraform:build-lambda:target-runtime`
places the production `verifier-service` at the worker ZIP root. Terraform sets
`VERIFIER_SERVICE_BIN` to `/var/task/verifier-service` and reads package coordinates and checksum from
`lambda_artifacts["verification_worker"]`. Raw receipts can be inspected directly through
the standalone CLI. See the [application flow](../public-book/src/zkvm/verifier-service.md)
for request admission and retries.

## Fixture Tests and Rejection Diagnostics

Install the production host and matching r0vm from the [canonical x86_64 build](../zkvm/README.md#canonical-x86_64-build).
From the repository root:

- `make -C verifier-service verify-fixture` runs the host on a private, per-run copy of
  `zkvm/test-data/test-fixture-valid.json` with `RISC0_DEV_MODE` unset. The production release verifier
  checks `ballot-receipt.json` against the ImageID in the committed mapping.
- `make -C verifier-service test-tamper` runs that fixture check, flips a bit in
  the Composite seal and requires `verify` to exit with 3.
- `pnpm rust:verify` checks formatting, runs Clippy and tests both Rust workspaces. Use `pnpm rust:verify native` with host Rust only.

| Diagnostic                                | Action                                                                                                                                                                |
| ----------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `missing expected image ID`               | Pass the release mapping's value using `--image-id` or the second positional argument.                                                                                |
| `bundle not found`                        | Check that the selected file or directory exists. Relative paths resolve from the caller's working directory.                                                         |
| `receipt file not found in bundle`        | Check the directory filenames or ZIP entry names against the discovery rules above. Use a file path to disambiguate several fixtures.                                 |
| `receipt metadata missing image_id field` | Inspect the top level of the receipt JSON. Non-dev receipts need the host's `image_id` field.                                                                         |
| ImageID mismatch                          | Compare the release mapping's method, guest ELF SHA-256 and ImageID with the canonical build. Check the envelope's `image_id` and the expected ID in the report.      |
| `dev_mode_receipt: true`                  | Use the development host's `*-output.json` for field diagnostics. For production evidence regenerate the fixture with the production host and `RISC0_DEV_MODE` unset. |
| Unsupported method during decode          | Compare the receipt's method to the release source's current Rust contract. A verified receipt must also decode under that contract to produce host JSON.             |
| Tamper generator rejects receipt format   | The generator expects a real Composite receipt. The `test-tamper` target regenerates a compatible fixture before modifying it.                                        |

## License

Apache-2.0
