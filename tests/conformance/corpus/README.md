# Recorded answers of Scala distage

| File | Content | Origin |
| --- | --- | --- |
| `distage-1.2.25.txt.gz` | 4,000 random modules, each planned under every partial activation of its axes by `io.7mind.izumi:distage-core_2.13:1.2.25`: 56,459 questions and answers | copied unchanged from [7mind/gore](https://github.com/7mind/gore) at `742f5dd`, `internal/conformance/corpus/` (sha256 `182849c1…`) |
| `verifier-repro.in`, `verifier-repro.out` | four small modules on which the upstream verifier and the upstream planner disagree | copied unchanged from the same revision, `internal/conformance/oracle/` |

The first lines of the corpus name the artifact, the seed of the generator and the digest of the
Scala driver that recorded it. The driver (`oracle.scala`), the generator and the recorder are in
Gore; that repository is MIT-licensed, copyright Septimal Mind.

`tests/solver/corpus.test.ts` replays the corpus against the solver without a JVM. The format is
described in `tests/support/conformance.ts`.
