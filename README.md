# STARK Ballot Simulator

STARK Ballot Simulator is an educational voting demo and a security and cryptography
portfolio project. Cast a vote, follow its commitment onto an append-only bulletin
board, and check the evidence for the tally. Tamper scenarios show which checks
detect an omitted ballot or an altered tally.

- [Live demo](https://stark-ballot-sim.hwatanabe.dev/)
- [Public Specs](https://specs.stark-ballot-sim.hwatanabe.dev/)
- [Public source snapshot](https://github.com/hwatanabe-jp/stark-ballot-simulator-public)

## Development Style

I own the requirements, architecture, security boundaries, test strategy, release
review and the decision about what to publish. Coding agents helped with
implementation, tests, refactoring and documentation.

## Non-Goals

This proof of concept is for demonstration ballots. It does not provide full
ballot secrecy against the operator or the hardening and operational safeguards
required for public elections. The Lean proofs cover selected invariants.
[Formal claims and assumptions](./docs/formal/README.md#scope-and-claim-boundaries)

The UI may display “Verified” only when every required check passes. A valid
tally receipt alone cannot establish that a voter's ballot was recorded and
included. Mock and development receipts provide no production STARK evidence.
[Verdict conditions](./public-book/src/verification/gating-logic.md)

## Recommended Review Path

1. Start a session in the live demo and follow a ballot from voting to verification.
   Use demonstration data and observe the [live-demo testing limits](./SECURITY.md).
2. Follow the [reviewer’s guide](./docs/README.md) for the verification model,
   evidence and AWS diagrams.
3. Reproduce the flow with the [local quick start](#local-quick-start), or
   [inspect a proof bundle](./public-book/src/reproducibility/audit-bundle.md).

Public audit coverage begins with the [method-15 guest and registered ImageID](./public-book/src/reproducibility/audit-bundle.md#公開監査の対象範囲) identified in `public/imageId-mapping.json`. Earlier receipts require the registration in effect when they were issued. This repository does not distribute those registrations.

## Local Quick Start

The browser mock runs locally without AWS, a Rust build or a server-side signing secret.

### Prerequisites

- Node.js 26.x with npm (`engines.node` bounds the supported release line and `.nvmrc` selects it)
- Rust 1.100.1 for native checks (`pnpm rust:verify native`). Full `pnpm rust:verify` also requires the pinned RISC Zero tools in [the setup guide](docs/guides/risc0-setup.md).
- RISC Zero tooling only if you want real zkVM flows
- Lean / `elan` for `pnpm formal:verify` and `pnpm formal:generate`
- `mdbook` / `mdbook-mermaid` only if you want to build the Public Specs

### Install

If you use nvm, select the checked-in Node major first:

```bash
nvm use
```

Install Corepack from its checksum-pinned npm tarball, then use it to resolve
the exact pnpm release and integrity hash from the root `packageManager`:

```bash
bash .github/actions/setup-node-pnpm/install-corepack.sh
corepack enable
corepack install
pnpm install --frozen-lockfile
```

### Local environment

Local commands accept settings from the shell. To start Hono without a file, run
`RUNTIME_PROFILE=local-demo pnpm start`. To keep local settings between runs, copy the
template. Shell values take precedence over the file.

```bash
cp .env.local.example .env.local
```

The template selects `local-demo` for both server and browser. Hono serves the API and any existing `dist/`
and needs a signing secret to issue session capabilities. For manual session requests, run
`openssl rand -hex 32`, uncomment `SESSION_CAPABILITY_SECRET=` in your local file and fill in the
generated value. The browser mock needs no secret. The test harnesses supply their own test value.

- The template sets neither `NODE_ENV` nor a Turnstile test site key, so a local `pnpm build:ci`
  uses production build semantics. For bitmap and bulletin-board proof diagnostics on a manually
  started Hono server, use `NODE_ENV=development LOG_LEVEL=debug pnpm start`.
- The CLI guide covers the [CLI timeouts](./docs/guides/cli.md#environment-resolution) and the
  [local bundle directory](./docs/guides/cli.md#bundle-and-report-downloads). The
  [Terraform guide](./docs/infrastructure/terraform.md#backend-rendering) covers the backend
  renderer's inputs.

### Run the Browser Mock Flow

From the repository root:

```bash
pnpm dev
```

Vite listens on IPv4 loopback (default `http://127.0.0.1:5173`). From a Windows
browser on the WSL host, open `http://localhost:5173`. Start a session,
choose a candidate, and follow the aggregate and result screens to verification.
The browser uses the mock API and is eligible for the local Turnstile bypass. For a browserless
S0 run with the local Hono server, use:

```bash
pnpm test:cli:mock
```

The CLI manages the server for this run. Manual `pnpm start` defaults to port 3000.
See the [CLI guide](./docs/guides/cli.md) for scenarios, evidence and failure diagnosis.

### Runtime Profiles

One server profile selects storage, proof evidence, finalization, artifact
delivery, rate limiting and admission before adapters are created.
`VITE_RUNTIME_PROFILE` selects the corresponding browser behavior.

| Profile                   | Store  | Proof evidence               | Browser API | Intended use                 |
| ------------------------- | ------ | ---------------------------- | ----------- | ---------------------------- |
| `local-demo`              | memory | mock; no STARK proof         | mock        | `pnpm dev`                   |
| `static-mock-e2e`         | file   | mock; no STARK proof         | same-origin | Playwright and mock CLI      |
| `local-proof-development` | memory | fake development receipt     | same-origin | TypeScript/Rust contract run |
| `local-proof-production`  | memory | production RISC Zero receipt | same-origin | local real-proof evidence    |

`target-aws-async` uses DynamoDB, S3 and queues for production-proof execution.
The develop-only `target-aws-async-quiesced` profile keeps existing sessions
accessible, rejects new public sessions and has no browser projection.
Terraform pauses both prover and verification queue consumers during this maintenance.
[Runtime profile definitions](./packages/runtime-config/src/env/runtimeProfile.ts)

## Local Checks

`pnpm test:public` runs Vitest over `apps`, `packages` and `scripts/security`. `pnpm build:ci` checks the import boundary,
builds the target browser profile and scans `dist/`. The local deployment ID defaults to
`local-unaccepted`. The pipeline supplies the ID and validates the target settings.

- **Browser components** — [Storybook and layout tests](./docs/ui/design-spec-transparent-trust.md#component-review-with-storybook).
- **Application and browser tests** — Vitest uses Node or jsdom. For [Playwright](./tests/e2e/README.md), run `pnpm exec playwright install chromium` (use `pnpm exec playwright install --with-deps chromium` for Linux dependencies). See [completion gates by change area](./scripts/tests/README.md#completion-gates-by-change-area).
- **Real proof** — [RISC Zero prerequisites](./docs/guides/risc0-setup.md), [canonical x86_64 build](./zkvm/README.md#canonical-x86_64-build) and [receipt verification and decoding](./verifier-service/README.md#cli-usage).
- **Lean models and vectors** — [workspace and commands](./formal/README.md).

## Documentation

The [documentation index](./docs/README.md) routes to the protocol and
implementation contracts. The [TechDocs overview](./techdocs/docs/index.md),
[catalog](./catalog-info.yaml) and [generated OpenAPI reference](./openapi/stark-ballot-api.openapi.json)
are the developer-portal inputs.

The public repository is a sanitized source snapshot. Its generated
`docs/PUBLIC_REPOSITORY.md` records provenance and the export footprint.
For vulnerability reporting and the scope of authorized testing, see the
[security policy](./SECURITY.md).

## License

The project is licensed under [Apache-2.0](./LICENSE). Attributions and
third-party terms are listed in [NOTICE](./NOTICE) and the
[third-party notices](./THIRD_PARTY_NOTICES.md).
