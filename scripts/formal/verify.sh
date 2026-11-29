#!/usr/bin/env bash
set -euo pipefail

(
  cd formal
  lake check-build
  lake build
  lake exe emitFormalReport --check
)
pnpm exec tsx scripts/formal/check-formal-vectors.ts
pnpm exec tsx scripts/formal/audit-formal.ts --check
pnpm exec tsx scripts/formal/run-explicit-vitest-tests.ts \
  packages/verification/src/verification/formal-summary-vectors.test.ts \
  packages/verification/src/verification/formal-check-definitions.test.ts \
  packages/verification/src/verification/verification-presentation-policy.test.ts \
  packages/zkvm-contract/src/zkvm/formal-vector-envelope.test.ts \
  packages/zkvm-contract/src/zkvm/formal-input-commitment-vectors.test.ts \
  packages/verification/src/merkle/formal-bitmap-merkle-vectors.test.ts \
  scripts/formal/formal-report.test.ts
pnpm exec oxfmt --check "docs/formal/formal-report.json" "docs/formal/formal-audit.json" docs/formal/generated-vectors/*.json
