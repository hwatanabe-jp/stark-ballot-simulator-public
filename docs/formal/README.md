# Formal Model

This directory contains the stable outputs from the Lean 4 formalization
workspace under `formal/`. Lean is installed through `elan`; `lake` is provided
by the selected Lean toolchain rather than by a separate system package. The
workspace pins `leanprover/lean4:v4.36.0` in `formal/lean-toolchain` for
reproducible builds.

## Scope and Claim Boundaries

The formal layer covers a small fail-closed model for verification summaries, a
mathematical `Nat` model for zkVM journal count fields,
implementation-correspondence models for canonical input commitment preimage
encoding and individual bitmap status leaves and Merkle proofs, and an abstract
guest state machine over presented vote records.

The count model makes the slot partition explicit:

```text
validVotes <= seenIndicesCount <= treeSize
missingSlots = treeSize - seenIndicesCount
invalidPresentedSlots = seenIndicesCount - validVotes
excludedSlots = missingSlots + invalidPresentedSlots
```

The abstract guest fold preserves duplicate-free seen indices, keeps every seen
index in range, and maintains `validVotes <= seenIndices.length`. Those
invariants imply that the seen-index count cannot exceed `treeSize`; with the
count definitions above, `excludedSlots = 0` over `processVotes` forces all seen
slots to be counted and the seen slot count to match `treeSize`.

The bounded-counter theorem takes two explicit input premises:
`treeSize <= 1,000,000` and presented vote count `<= 1,000,000`. From those
premises it proves that the modeled seen, valid, rejected, and per-candidate
tally counts remain in the Rust `u32` domain. In particular, each candidate
tally bucket being `<= 1,000,000` is a proved consequence of the tree-size
bound, not a third input precondition. The Rust checked validation-and-tally
path independently validates the input ceilings, uses checked counter
increments, and rejects a candidate bucket above the same ceiling.

| Category      | Current claim                                                                                                                                                                                                                                                                                                                  |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Proved        | Fail-closed summary invariants, journal count partition facts, canonical input-order facts, individual bitmap leaf count/address/preimage binding, ordered odd-node promotion and generated-proof reconstruction, abstract guest tally/order invariants, and guest count plus tally-bucket bounds under explicit input limits. |
| Vector-tested | TypeScript summary/display behavior, TypeScript and Rust input commitment encoding, TypeScript and Rust bitmap nonce/preimage/leaf/root/audit-path bytes, TypeScript check-definition metadata, and Rust guest-model correspondence cases.                                                                                     |
| Assumed       | SHA-256 collision resistance, RISC Zero receipt soundness, compiler/runtime correctness, and correctness of implementation surfaces outside the vector-tested contracts.                                                                                                                                                       |
| Not claimed   | Full formal verification of the voting system, full Rust zkVM guest correctness, serialization boundaries, AWS runtime verification, React rendering correctness as a whole, or production election security.                                                                                                                  |

`BitmapMerkle.lean` models one status leaf per slot. It proves leaf count and
indexed selection, kind/index binding of the five-byte address, and binding of
all leaf-preimage fields under the explicit `u32` index bounds. Adjacent pairing
and odd-node promotion preserve the complete leaf list in order. A nonempty
forest reduces to a single tree, generated proofs select the requested slot
and reconstruct its root, and out-of-range requests return no proof. These
structural proof theorems hold for any node-hash function; they do not establish
soundness against adversarial proofs or cryptographic hiding.

The selected opening is unchanged when other slot values change while the
selected value and nonce derivation stay fixed. This locality result concerns
the opening, not sibling hashes or the full response. HMAC-SHA256 security,
fresh secret 32-byte seeds and SHA-256 collision resistance remain assumptions.
The emitter evaluates fixed-key HMAC and SHA-256 to produce independent byte
vectors; evaluation is not a cryptographic security proof. Empty bitmaps have
no modeled root or proof. The guest requires a positive tree size.

## Models and Vector Consumers

Generated vectors in `generated-vectors/` connect the formal models to targeted
TypeScript and Rust coverage:

- The summary vectors compare Lean with the direct TypeScript summary on selected
  inputs containing at least one known check. An optional `failed` or `not_run` row
  blocks full verification even if another row has the same ID. With all other
  checks successful, unconfigured `recorded_sth_third_party` rows of `not_run`
  and `pending` yield `verified_with_limitations` in either order. A failed
  `stark_receipt_verify` on that input yields `proof_verification_failed`.
  Configuring STH sources makes the third-party check required. Public resource
  admission requires unique check IDs in canonical order. On direct inputs that
  repeat a required check, the two can choose different blocking verdicts: for
  `stark_receipt_verify` as `pending` and `failed`, Lean reports proof failure
  and TypeScript `in_progress`; for `counted_tally_consistent` as `not_run` and
  `failed`, Lean reports a published tally mismatch and TypeScript a counted
  integrity failure. Neither reports full verification.
- The TypeScript summary returns `null` for empty and all-unknown check sets,
  and the shared presentation policy withholds the verified label for both.
  Demonstration evidence also blocks full verification in TypeScript. The Lean
  summary models check IDs, statuses and STH configuration. Display vectors
  exercise the shared presentation policy separately.
- The check-definition vector is emitted by Lean from the summary-model metadata
  and compared with `VERIFICATION_CHECK_DEFINITIONS` in TypeScript. For the
  modeled fields, the Lean artifact guards the ID, category, role, default
  criticality, and `recorded_sth_third_party` promotion rule.
- The input commitment vectors include canonical vote order and the exact
  pre-hash byte sequence. The model is a byte-layout model, not a SHA-256
  security proof. Its well-formedness assumptions encode vote count, vote
  index, `treeSize`, and `totalExpected` as `u32`, and each Merkle path length as
  `u16`. Its permutation-invariance theorem covers the hashed vote encoding
  fields; generated vector `id` labels are not part of the modeled pre-hash
  bytes.
- The bitmap vectors cover 0, 1, 3, 7, 8, 9, 31, 32, 33, 63, 64, 65, 255,
  256, 257, 511, 512, 513 and 1025 slots. Each nonempty case has included and
  seen commitments, varied deterministic test seeds, leaf count, nonce,
  exact leaf preimage, leaf hash, root and sibling path. TypeScript and Rust
  compare all of these with their implementations; the 64-slot case requires
  64 leaves and six siblings. Both readers require the probe indices and
  expected slot values, and the empty case has an empty `commitments` array.
- The guest model captures duplicate-index rejection, invalid presented slots,
  candidate-indexed tally increments, commitment reservation before
  inclusion-proof rejection, and retained rejection classifications. Its
  vectors are consumed through the Rust guest's checked inspection surface,
  which shares the validation and fold logic used by `guest_main`.

`formal/Scripts/EmitTestVectors.lean` is the sole producer of all six vectors'
contents. `pnpm formal:generate` applies Oxfmt to the emitted JSON before it
becomes committed evidence. `scripts/formal/check-formal-vectors.ts` invokes
the Lean emitter with a temporary output directory, formats its JSON through
the shared `scripts/formatting/format-source.ts` helper, and compares those
bytes with the committed files. Each file is an unnumbered exact-current envelope with the
exact keys `envelopeType`, `kind`, `modeledBounds`, `payload`, and
`canonicalSha256`. `envelopeType` is the current-contract discriminator, while
`kind` binds the file path to its one admitted payload shape. The fingerprint is
SHA-256 over the recursively key-sorted, whitespace-free JSON body after
removing `canonicalSha256`. Unknown, missing, generation-number, wrong-kind,
and fingerprint-drifted envelopes fail closed; there is no compatibility
reader for a retired vector shape.

Every envelope repeats the modeled integer and work bounds so a vector cannot
silently outlive the runtime contract it exercises. The current metadata binds
input commitment format `10`, `u16` maximum `65,535`, `u32` maximum
`4,294,967,295`, guest method `15`, tree/expected/vote and total-path ceilings
of `1,000,000`, per-record path ceiling `65,535`, serialized-input ceiling
`67,108,864` bytes, tally width `5`, and tally-bucket ceiling `1,000,000`.
`@stark-ballot/zkvm-contract/zkvm/formal-vectors` admits imported JSON from
`unknown` and asserts those values against the TypeScript contract constants.
The Rust correspondence tests use the exact serde envelope admission in
`zkvm/contract-core/src/formal_vector_test_support.rs` and assert the same
metadata against the Rust constants before consuming a payload.

Lean remains an independent model and deterministic evidence producer. The
emitter does not generate TypeScript or Rust runtime implementations; each
runtime retains its own constants and behavior, and the correspondence tests
compare them through the admitted envelopes.

## Stable Artifacts and Audit

The stable public outputs are `formal-report.json`, `formal-audit.json`, and the
summary, display, input commitment, bitmap, check-definition, and guest-model
files under `generated-vectors/`.

`formal-report.json` omits volatile fields such as `generatedAt` and
`repoCommit`, lists theorem claims and assumptions, records the current envelope
discriminator, and owns the exhaustive generated-vector path-to-kind registry.
It is checked by a targeted Vitest schema test. `formal-audit.json` records
theorem statement hashes, byte-for-byte generated-vector hashes, checked
`#print axioms` dependency summaries, the proof-hygiene scan summary, and the
native-decision allowlist.

The theorem dependencies are checked under Lean `v4.36.0`. The admitted core
axioms are `propext`, `Quot.sound`, and `Classical.choice`. The audit admits
no use of `native_decide` in Lean sources and no theorem dependencies on
its generated axioms. There are no `sorry` terms or hand-written
project-specific axioms in the formal sources.

Generated artifacts must not contain private proof inputs or runtime witness
artifacts such as `input.json`, `verification.json`, `included-bitmap.json`, or
`seen-bitmap.json`.

## Commands and CI

The formal workspace marks its library, vector emitter, and report emitter as
Lake default targets. From the repository root:

- `pnpm formal:generate` regenerates `formal-report.json`, emits and formats the
  correspondence vectors, then writes `formal-audit.json` against those files.
- `pnpm formal:verify` checks the Lean build, report freshness, vector
  freshness, audit freshness, explicit TypeScript consumers, and formatting of
  the stable outputs.

Dedicated formal CI runs `pnpm formal:verify` when the Lean workspace, stable
formal artifacts, or implementation files guarded by formal vectors change.
The generated public repository snapshot has the same path-filtered formal
gate, and the public snapshot release path builds Lean and runs
`pnpm formal:verify` before export. Vector-consuming TypeScript tests also run
in the core test gate; the Rust input-commitment, bitmap, and guest-model vector
consumers run in the zkVM Rust test gate.
