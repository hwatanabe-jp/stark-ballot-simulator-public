# Build Scripts

This directory contains deployment Lambda artifact packagers.

## Canonical Commands

Run these commands from the repository root:

```bash
pnpm build:zkvm
pnpm build:verifier-service
pnpm terraform:build-lambda:target-runtime
pnpm clean
```

The target-runtime command builds `verifier-service` first, then runs `build-target-lambdas.mjs`.
To preview the target frontend on loopback, install the pinned workspace dependencies,
run `pnpm build:ci` to produce `dist/`, then start Hono with `RUNTIME_PROFILE=local-demo pnpm start`.
To issue sessions, supply a locally generated `SESSION_CAPABILITY_SECRET` in the shell or
`.env.local` as described in the [local environment guide](../../README.md#local-environment).

## Build and Packaging Scripts

### build-target-lambdas.mjs

Assembles the five Node.js application Lambda packages:

- public API
- finalization writer
- proof dispatcher
- verification worker, including the prebuilt `verifier-service` binary
- operations-ledger writer

It writes deterministic ZIPs and a checksum manifest under `.tmp/target-lambdas/`.
Plan adds the separately built image-signature-verifier package, publishes all
six ZIPs in versioned S3, checks the returned checksums and passes their exact
keys, versions and hashes to Terraform.

This script is the implementation behind
`pnpm terraform:build-lambda:target-runtime`; use the canonical aggregate
command above unless a pipeline or diagnostic step specifically requires the
direct script.

### build-image-signature-verifier-lambda.mjs

Builds the dedicated cryptographic image-signature-verifier Lambda package. It
bundles the handler, installs the checksum-pinned native verifier assets,
validates their allowlist and native executability, and emits
`image-signature-verifier.zip` plus `manifest.json`.

Plan uses the exported builder to verify the image with the native assets being
packaged and includes that ZIP's manifest and trust-root digests in its inputs.
For standalone packaging diagnostics, invoke the CLI:

```bash
node scripts/build/build-image-signature-verifier-lambda.mjs \
  --platform linux-amd64 \
  --output .tmp/image-signature-verifier-lambda
```

The CLI accepts only `linux-amd64`. It requires network access for the pinned
external assets, the `tar` and `unzip` tools, and matching Linux amd64 so the
native load and version checks can execute. The explicit output path must not
already exist and must not resolve to the filesystem root or current working
directory. Successful output is deterministic and checksum-bound.

### install-image-signature-verifier-assets.mjs

Internal building block used by the image-signature-verifier Lambda builder. It
downloads the asset-manifest-authorized Notation CLI, AWS Signer plugin, ECR
credential helper, licenses, notices, and trust root; verifies their pinned
checksums and exact archive contents; then publishes an installation manifest.

It also has a direct CLI for packaging diagnostics:

```bash
node scripts/build/install-image-signature-verifier-assets.mjs \
  --architecture <amd64|arm64> \
  --output <directory>
```

The selected architecture must match the Linux host for the native checks. As
with the Lambda builder, the explicit output directory must not already exist
and must not be the filesystem root or current working directory.

Repository-owned inputs in these JavaScript scripts are located from the
repository root. Explicit CLI output paths are resolved from the process working
directory; invoke the documented commands from the repository root unless a
pipeline deliberately supplies another working directory.

## Cleanup

For a clean rebuild, run `pnpm clean && pnpm build`. For a fresh local dev server, run `pnpm clean && pnpm dev`.

The root command removes `dist/`, `tsconfig.tsbuildinfo`, `node_modules/.cache/` and `.tmp/playwright/`.
