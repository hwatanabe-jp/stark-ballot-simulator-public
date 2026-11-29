# STARK Ballot Simulator

STARK Ballot Simulator is an educational demo and portfolio application for
end-to-end verifiable voting. Its public catalog describes the source components and API
without exposing deployment accounts, resource coordinates, or internal
runbooks.

## Explore the project

- [Architecture and ownership](architecture.md) identifies the components and their responsibilities.
- [Verification honesty](verification-honesty.md) explains what evidence supports the verdict.
- [Release lanes](release-lanes.md) and [exact-source releases](exact-source-releases.md) explain who can release a change and which source and plan are approved.

## Documentation

- [System overview](https://specs.stark-ballot-sim.hwatanabe.dev/overview.html)
  for the verification stages and their execution responsibilities.
- [Public Specs](https://specs.stark-ballot-sim.hwatanabe.dev/) for the
  normative protocol, verification conditions, public evidence formats, and AWS architecture.
- [Local quick start](https://github.com/hwatanabe-jp/stark-ballot-simulator-public#local-quick-start)
  for the mock development flow.
- [Generated OpenAPI reference](https://github.com/hwatanabe-jp/stark-ballot-simulator-public/blob/main/openapi/stark-ballot-api.openapi.json)
  for the current guest-safe API surface.
- Catalog API entity `api:default/stark-ballot-api` for the portal-rendered API
  reference.

This application is a proof of concept, not a production voting system.
