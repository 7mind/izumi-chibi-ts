# Recorded answers of Scala distage

| File | Content | Origin |
| --- | --- | --- |
| `distage-1.2.25.txt.gz` | 4,000 random modules, each planned under every partial activation of its axes by `io.7mind.izumi:distage-core_2.13:1.2.25`: 56,459 questions and answers | copied unchanged from [7mind/gore](https://github.com/7mind/gore) at `742f5dd`, `internal/conformance/corpus/` (sha256 `182849c1…`) |
| `distage-1.2.25-references.txt.gz` | 3,000 random modules whose sets have elements that are references to other keys, weak and not, planned the same way by the same artifact: 51,535 questions and answers | recorded for this repository on 8 December 2026 with `npm run record` (sha256 `dae109bb…`) |
| `verifier-repro.in`, `verifier-repro.out` | four small modules on which the upstream verifier and the upstream planner disagree | copied unchanged from Gore at `742f5dd`, `internal/conformance/oracle/` |
| `cli-upstream-1.2.25.txt.gz` | 34,425 command lines (every sequence of up to three of 24 arguments, then 20,000 random longer ones) parsed by the command-line parser of `io.7mind.izumi:fundamentals-platform_2.13:1.2.25`, and the help that its formatter renders for 6 schemas; replayed by `tests/cli/corpus.test.ts`, format in `tests/support/cli-corpus.ts` | copied unchanged from the same revision, `internal/conformance/clicorpus/upstream-1.2.25.txt.gz` (sha256 `6282c2c9…`) |
| `../oracle/cli.scala` | the Scala driver that recorded `cli-upstream-1.2.25.txt.gz`: it defines the canonical form of an answer and the 6 help schemas | copied from the same revision, `internal/conformance/clicorpus/cli.scala`, with one added comment line that names the origin; without that line its sha256 is the digest in the header of the corpus |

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
