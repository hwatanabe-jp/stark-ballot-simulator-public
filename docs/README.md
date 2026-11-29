# Documentation

## Review Path

1. Read the [system overview](../public-book/src/overview.md), then the
   [four verification stages](../public-book/src/verification/four-stage-model.md) and the
   [conditions for displaying “Verified”](../public-book/src/verification/gating-logic.md).
2. Trace a verdict through the [verification contract](./verification/README.md).
   Check which invariants Lean proves and which assumptions it makes in the
   [formal claims](./formal/README.md#scope-and-claim-boundaries).
3. Follow a request in the [AWS runtime diagram](../public-book/src/aws/index.md)
   and a release in the [deployment diagram](../public-book/src/aws/terraform.md).
4. Try the [local browser mock](../README.md#local-quick-start) or run a
   [voting scenario from the CLI](./guides/cli.md).

## Find a Contract by Task

- **Check public evidence.** The [Public Specs](../public-book/src/SUMMARY.md) define the protocol.
  Use the [bundle boundary](../public-book/src/verification/public-boundary.md),
  [ZIP contents](../public-book/src/verification/bundle-structure.md) and
  [local audit procedure](../public-book/src/reproducibility/audit-bundle.md) to inspect a download.
- **Find an implementation owner.** Use the [context map](./architecture/context-map.md) for
  package and runtime boundaries and the [architecture guide](./architecture/README.md) to edit or export the diagrams.
- **Review the API or browser.** The [API contract](./ui/api-contract.md) owns request admission and
  evidence delivery. The [design spec](./ui/design-spec-transparent-trust.md) owns controls and
  accessibility, and the [knowledge panel](./ui/knowledge-panel.md) owns session evidence visibility.
  The portal publishes a [TechDocs overview](../techdocs/docs/index.md) and a [generated OpenAPI reference](../openapi/stark-ballot-api.openapi.json).
- **Build a proof or verify a receipt.** Start with the [proof specification map](./zkvm/README.md)
  or go directly to [RISC Zero setup](./guides/risc0-setup.md), the [host and guest build](../zkvm/README.md)
  or the [standalone verifier](../verifier-service/README.md#cli-usage).
- **Review formal evidence.** Find the models, consumers and [audited artifacts](./formal/README.md#stable-artifacts-and-audit)
  or [run the Lean workspace](../formal/README.md).
- **Choose a local check.** The [tooling contract](../scripts/README.md) routes to task helpers.
  The [test harness](../scripts/tests/README.md) owns the completion matrix and fixture placement.
- **Diagnose a deployment.** Use the [Terraform guide](./infrastructure/terraform.md) for state, secrets and drift.
  The [runbook index](./runbooks/README.md) and the [observability chapter](../public-book/src/aws/observability.md) cover runtime alarms,
  [logging](./runbooks/logging.md) and [security incidents](./runbooks/security.md).
- **Review project direction and provenance.** See the [roadmap](./roadmap.md), [third-party notices](../THIRD_PARTY_NOTICES.md)
  and [dependency license metadata](./licenses/). The [published snapshot notes](https://github.com/hwatanabe-jp/stark-ballot-simulator-public/blob/main/docs/PUBLIC_REPOSITORY.md)
  record the source revision and the documentation included in that release.
