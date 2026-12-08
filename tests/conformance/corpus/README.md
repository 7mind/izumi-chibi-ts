# Recorded answers of Scala distage

| File | Content | Origin |
| --- | --- | --- |
| `distage-1.2.25.txt.gz` | 4,000 random modules, each planned under every partial activation of its axes by `io.7mind.izumi:distage-core_2.13:1.2.25`: 56,459 questions and answers | copied unchanged from [7mind/gore](https://github.com/7mind/gore) at `742f5dd`, `internal/conformance/corpus/` (sha256 `182849c1…`) |
| `distage-1.2.25-references.txt.gz` | 3,000 random modules whose sets have elements that are references to other keys, weak and not, planned the same way by the same artifact: 51,535 questions and answers | recorded for this repository on 8 December 2026 with `npm run record` (sha256 `dae109bb…`) |
| `verifier-repro.in`, `verifier-repro.out` | four small modules on which the upstream verifier and the upstream planner disagree | copied unchanged from Gore at `742f5dd`, `internal/conformance/oracle/` |

The first lines of a corpus name the artifact, the seed of the generator and the digest of the
Scala driver that recorded it.

`tests/solver/corpus.test.ts` replays both corpora against the solver without a JVM. The format is
described in `tests/support/conformance.ts`.

## Recording

`../oracle/oracle.scala` is the driver: it builds modules programmatically from the line protocol
and asks the released upstream planner. It comes from Gore (MIT, copyright Septimal Mind); the
lines `REF` and `WEAK` were added here. `tools/record-corpus.ts` generates the models, runs the
driver through `scala-cli` and stores questions and answers:

    nix develop .#record -c npm run record

The generator is seeded, so the same command gives the same questions. Recording needs the
network on first use, to fetch the upstream artifact.
