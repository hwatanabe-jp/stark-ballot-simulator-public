# zkVM Design and Evidence

| Question                                                                        | Where to read                                                                                                                                        |
| ------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| Which votes does the guest count, and what does its verified journal establish? | [Guest program and journal](../../public-book/src/zkvm/guest-program.md)                                                                             |
| How does a verifier identify the guest?                                         | [ImageID and the release mapping](../../public-book/src/zkvm/image-id.md)                                                                            |
| Which input fields and ballot slots can an auditor check?                       | [Input commitment](../../public-book/src/protocol/input-commitment.md) and [per-slot bitmap proofs](../../public-book/src/protocol/bitmap-merkle.md) |
| When may the application display Verified?                                      | [Verification contract](../verification/README.md)                                                                                                   |
| How do I build the host, run a fixture or inspect a receipt?                    | [Prover workspace](../../zkvm/README.md), [CLI modes](../guides/cli.md#modes) and [verifier commands](../../verifier-service/README.md#cli-usage)    |

The [formal model](../formal/README.md) describes the scope of the machine-checked laws.
The [Public Specs bibliography](../../public-book/src/appendix/references.md) identifies the research and specifications behind the design.
