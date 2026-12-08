# Upstream references

The Scala implementation is the authority for planning semantics. This port did not start from the
Scala sources alone: it follows [Gore](https://github.com/7mind/gore), the Go port, whose authors
read them and recorded the answers of the released artifact. This file says what comes from where.

| Project | Revision | Used for |
| --- | --- | --- |
| [7mind/izumi](https://github.com/7mind/izumi), tag `v1.2.25` | `054d536d` | the released artifacts `io.7mind.izumi:distage-core_2.13:1.2.25` and `fundamentals-platform_2.13:1.2.25`: the oracles of the corpora |
| 7mind/izumi, branch `develop` | `27fc6cf7` (2026-11-23) | reading of sources and tests |
| [7mind/gore](https://github.com/7mind/gore) | `742f5dd` (2026-12-07) | the solver, the verifier, the planner, the command-line parser and the role launcher were ported from it; its corpora are replayed here |
| [PlayQ/dics](https://github.com/PlayQ/dics) | `1968461f` | the hand-written C# port: precedent for the shape of the module DSL, for asynchronous production beside the synchronous one, and for planning against a parent locator |

Gore's `docs/upstream-reference.md` lists the Scala sources that its authors read for each part.
Gore is under the MIT licence (copyright Septimal Mind), izumi under the BSD 2-Clause licence, this
repository under the MIT licence.

## What was ported from Gore

| Here | From |
| --- | --- |
| `src/distage/solver/{problem,solve,verify}.ts` | `internal/solver/{problem,solve,verify}.go` |
| `src/distage/planner/compile.ts` | `planner.go` |
| `tests/solver/*.test.ts`, `tests/support/{conformance,oracle}.ts` | `internal/solver/*_test.go`, `internal/conformance/{model,protocol}.go` |
| `tests/conformance/corpus/distage-1.2.25.txt.gz`, `verifier-repro.*` | `internal/conformance/corpus`, `internal/conformance/oracle` (unchanged) |
| `tests/conformance/oracle/oracle.scala` | `internal/conformance/oracle/oracle.scala`, with the lines `REF` and `WEAK` added |
| `src/cli`, `tests/cli`, `tests/conformance/corpus/cli-upstream-1.2.25.txt.gz` | `cli/`, `internal/conformance/clicorpus` |
| `src/roles`, `tests/roles` | `roles/` |

The tests that Gore transcribed from upstream `AxisTest` and `PlanVerifierTest` name the upstream
test in their titles or comments, here as there.

## What was read in izumi for this port

Weak references in sets are not part of Gore. Their rule was read in

- `distage/distage-core/src/main/scala/izumi/distage/planning/solver/{GraphQueries,PlanSolver,SemigraphSolver}.scala`,
- `distage/distage-core-api/src/main/scala/izumi/distage/model/definition/dsl/{ModuleDefDSL,AbstractBindingDefDSL}.scala`,
- the tests `distage/distage-core/src/test/scala/izumi/distage/gc/{GcCases,GcBasicTests}.scala` and
  `.../injector/PlanVerifierTest.scala` ("Verifier handles weak sets"),
- the manual, `doc/microsite/src/main/tut/distage/advanced-features.md`, section "Weak Sets",

and then recorded from the released artifact: `tests/conformance/corpus/distage-1.2.25-references.txt.gz`.
The tests in `tests/solver` and `tests/core` that come from those sources say so.

## What is this port's own

Keys by identity and tokens, the typed module DSL, the description of constructors with
decorators, the asynchronous executor that runs independent steps at once, and lifecycles as
values have no counterpart in Gore; the last two have one in upstream and in DICS, which were not
ported line by line.
