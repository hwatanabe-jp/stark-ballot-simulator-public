# Scripts Directory

`scripts/package.json` is the private `@stark-ballot/repository-tools`
workspace. It owns repository-script runtime dependencies plus local lint,
type-check, and Vitest tasks; root commands remain the complete orchestration
gates. The workspace uses ESM; resolve entrypoint-relative paths through
`import.meta.url`, not CommonJS `__dirname` or `require.main`.

## Workspace Tooling Contract

Keep JavaScript toolchain authority centralized: root `engines.node` bounds
the supported Node major, `.nvmrc` selects it, and only root `packageManager`
pins the exact pnpm release and integrity hash. Developers and CI use the shared
Corepack installer. It checks the pinned npm tarball's SHA-512 before installing
the verified file with lifecycle scripts disabled. CI resolves pnpm through
Corepack and caches only the pnpm store; install and `pnpm ignored-builds`
still run on cache hits. `pnpm-workspace.yaml` owns global-virtual-store
behavior and fail-closed command-time dependency verification. Stale installs
require explicit `pnpm install`, never implicit repair.

The workspace configuration rejects cycles and owns exact named catalogs for
repeated dependency families. Catalog-owned dependencies cannot use direct
manifest versions. Every dependency declaration needs an evidenced production
or test/tool consumer. `pnpm outdated --recursive --include-github-actions` is the explicit report-only
package and exact-SHA Actions audit; its findings never authorize updates.

`tooling/workspace/workspace-metadata.ts` derives package names, roots,
dependencies, and exports from manifests; its reviewed runtime/test map holds
only facts manifests cannot express. Every workspace exposes local lint,
type-check, and test tasks; root commands remain the complete gates.

TypeScript and Vitest ownership is explicit by workspace/repository scope;
only web tests use jsdom/browser setup. Keep root Vite/Vitest config native
ESM, with explicit `.ts` relative imports under the two scoped no-emit
tsconfigs that permit them. Local Vite forwards browser warnings/errors and
unhandled errors to the terminal, not routine logs.

API-contract and public-export policy/transformation code stays in each task's
`lib/` directory, with thin stable CLI/filesystem/process entrypoints. Production
packages must not import repository-tool policy or test support.

The [Oxfmt configuration](../oxfmt.config.ts) covers TS/TSX, JS/JSX, JSON and Markdown
(including `AGENTS.md`) for `pnpm format` and `pnpm format:check`. It excludes the generated book,
vendored book scripts and Lean's `.lake/`. It sorts manifest fields, dependencies and Tailwind
classes using the web CSS theme, and preserves import evaluation order. Compiler and lint checks
diagnose unused imports. Oxfmt handles JS, TS and JSON natively and bundles Prettier for Markdown.

[format-source.ts](./formatting/format-source.ts) applies that configuration to generated JSON
and Markdown and throws on formatter errors **before the caller writes any output**. Public export,
OpenAPI, contract capture, formal evidence and golden vectors use it. Workspace metadata uses
Oxfmt's stdin interface. Check API/CLI agreement, sorting and error handling with:

```bash
pnpm exec vitest run scripts/formatting/format-source.test.ts
```

## Task Guides

- [Build and cleanup](./build/README.md) covers Rust builds, Lambda packaging and the outputs
  removed by `pnpm clean`.
- [Documentation helpers](./docs/README.md) cover book builds, link checks, bundle audits and
  license artifacts. [Formal checks](../docs/formal/README.md) own model and vector evidence.
- [Source analysis](./source-analysis/README.md) owns Oxc parsing and compiler-project discovery.
- `dev/` owns the static Hono server. `frontend/` checks the browser import boundary and built
  artifacts. Select the build profile using the [root guide](../README.md#local-checks).

### STARK Proof Generation

Install the canonical production host and verifier. The CLI uses Hono to run one
production scenario or all six for a single choice.

```bash
pnpm build:zkvm
pnpm test:cli -- --user-choice A --real-zkvm --zkvm-mode prod --scenario S3
pnpm test:cli -- --user-choice A --real-zkvm --zkvm-mode prod --all-scenarios
```

See the [CLI options](../docs/guides/cli.md#options) and [run evidence and failures](../docs/guides/cli.md#run-evidence-and-failures).

### Testing

[Test placement](./tests/README.md#test-placement) covers adjacent Vitest tests, owner-local
fixtures and executable harnesses. The [completion matrix](./tests/README.md#completion-gates-by-change-area)
selects the gates. `pnpm test:vitest:e2e` runs the separate zkVM suite and requires a
dev-mode host build. DynamoDB Local and formal checks also have separate entry points.

Workspace lint, type-check and test tasks run from the package directory or via pnpm filters.
Recursive tasks are independent of dependency packages' same-name tasks. Lint and Vitest use
one workspace process at a time, type checks at most two. Root lint invokes `oxlint .` once,
and root `pnpm test:run` parallelizes test files. Inspect the workspace graph with
`pnpm --recursive run --dry-run --json type-check`.

`pnpm type-system:verify` checks TypeScript and checked JavaScript. The source checkout also checks
source ownership and workspace derivations. The public snapshot uses its exported compiler configuration.

For repeated local checks, `pnpm --include-workspace-root pipeline local-types --full` caches
the entire root `type-system:verify` task. The key covers tracked and untracked non-ignored files
across the repository, the lockfile, runtime and declared `NODE_OPTIONS`, `NODE_PATH` and `CI`
values. Keep whole-tree inputs because workspace exports point directly at source. The pipeline
runs a frozen install before execution or restoration. Append `--no-cache` to bypass the cache
or `--dry-run --json` to inspect selection. Completion and CI use the direct gate.
The cache is local. Run publication and pnpm-managed Cargo integration are disabled.

### Dependency Maintenance

`pnpm peers check` reads peer compatibility from the lockfile. To update only Actions,
use `pnpm update --latest --include-github-actions '*/*'` and synchronize generated workflow
templates. Installs and dependency changes prune unused exact-version trust exceptions via
`trustPolicyExcludePrune`. The no-downgrade rule, release-age window and explicit build-script
allowlist still apply.

For a local CycloneDX inventory of all JavaScript workspaces including the root, run:

```bash
pnpm --recursive --include-workspace-root sbom --sbom-format cyclonedx --sbom-type application --lockfile-only --out .tmp/sbom/javascript.cdx.json
```

Generate it from the checkout under review. The ignored report covers lockfile dependencies,
including development and optional packages. Rust crates and deployment bundle contents have
separate inventories.

`pnpm ignored-builds` can report `Cannot identify as no node_modules found` when the module
manifest omits an empty `ignoredBuilds` field. Preserve the generated manifest and CI review.
`strictDepBuilds` and `allowBuilds` still govern installation.
[pnpm reporting code](https://github.com/pnpm/pnpm/blob/v12.3.4/pnpm/crates/cli/src/cli_args/ignored_builds.rs#L26-L67)

### API contract and developer-portal inputs

- `pnpm api-contract:baseline:compare` compares fresh route metadata, schema fingerprints,
  mounting and representative responses with `scripts/api-contract/baselines/reviewed-public-contract.json`.
  Classify and review intentional wire changes before replacing the baseline. A metadata-only
  classification binds the unchanged baseline and exact current contract hash. To capture a candidate
  run `pnpm exec tsx scripts/api-contract/public-contract-baseline.ts capture --source-ref <ref> --out <path>`.
- `pnpm api-contract:openapi:check` validates the OpenAPI 3.1 projection of the inventory and
  schema metadata and compares regenerated bytes with `openapi/stark-ballot-api.openapi.json`.
  Routes, refinements and transforms without an honest projection fail the check. Generate with
  `pnpm exec tsx scripts/api-contract/openapi-reference.ts generate`.
- `pnpm api-contract:gateway:check` checks `infra/terraform/app/gateway-contract.json` in CI and App Plan.
  The reviewed Gateway baseline binds the Hono baseline, generated artifact, Terraform transport,
  public API Lambda handler and validation smoke probe. Regenerate with
  `pnpm exec tsx scripts/api-contract/gateway-contract.ts generate` and review changes.
  The bounded draft-4 projector rejects unreviewed schema features, records Hono-only string
  constraints and omits account and integration ARN data.
- `pnpm catalog:check` validates Backstage entities, their complete graph and API definition,
  and restricts MkDocs to `techdocs/docs/`. The [API contract](../docs/ui/api-contract.md)
  owns runtime admission.

### Security

```bash
pnpm public-safety:scan          # Scan tracked files
./scripts/security/scan-public-safety.sh --staged # Scan staged files, used by pre-commit hook
```

### License Metadata

```bash
pnpm licenses:check              # Verify tracked metadata matches current lockfiles
pnpm licenses:regen              # Regenerate sanitized docs/licenses metadata
```

### Terraform

Use the [backend rendering procedure](../docs/infrastructure/terraform.md#backend-rendering)
for per-invocation target and state selectors and optional bucket/KMS checks. Bootstrap and
Foundation use the administrator's exact-commit checkout and private saved plans. App uses
its pipeline. Administrators inspect drift with a [local plan](../docs/infrastructure/terraform.md#local-drift).
