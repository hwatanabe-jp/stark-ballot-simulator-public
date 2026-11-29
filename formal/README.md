# STARK Ballot Formalization

This Lean 4 workspace builds the models and emitters used by the simulator.
Start with the [formal evidence guide](../docs/formal/README.md) for the claims,
trust assumptions, guest model and generated artifacts consumed by TypeScript and Rust.

## Workspace

[Lake](./lakefile.lean) builds three default targets:

| Target              | Source                                                   | Role                                                                                      |
| ------------------- | -------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `StarkBallotFormal` | [Library modules](./StarkBallotFormal/)                  | Models of journal counts, verification summaries, commitments, bitmaps and guest tallying |
| `emitFormalReport`  | [EmitFormalReport.lean](./Scripts/EmitFormalReport.lean) | Emits the report with theorem claims, assumptions and the vector path-to-kind registry    |
| `emitTestVectors`   | [EmitTestVectors.lean](./Scripts/EmitTestVectors.lean)   | Emits the correspondence cases for implementation tests                                   |

## Toolchain

Install `elan` so the `lean` and `lake` commands select the version in
[lean-toolchain](./lean-toolchain) when run inside `formal/`. On Ubuntu,
install Git and curl first. The installer and environment setup for a POSIX shell are:

```bash
curl https://elan.lean-lang.org/elan-init.sh -sSf | sh
source "$HOME/.elan/env"
```

For the repository commands below, also complete the [Node and pnpm setup](../README.md#install).

## First Commands

From the repository root, check the committed evidence:

```bash
pnpm formal:verify
```

The [verification script](../scripts/formal/verify.sh) checks and builds the Lake targets,
compares the report, emitted vectors and axiom audit with the committed outputs,
runs the targeted TypeScript tests and checks JSON formatting. A stale output fails the gate.

After editing a model or emitter, regenerate and review the evidence before checking it:

```bash
pnpm formal:generate
pnpm formal:verify
```

Generation runs the report emitter and the vector emitter, formats the vectors,
then writes the audit against the retained files. The [audited artifact guide](../docs/formal/README.md#stable-artifacts-and-audit)
explains how to read the resulting evidence.
