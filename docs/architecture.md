# Architecture

```
ModuleDef ──► bindings ──► CompiledModule ──► solver ──► Plan ──► executor ──► Locator
 (the DSL)    (values)     (keys, axes and    (integers)  (steps)  (sync or     (components,
                            bindings as                             async)       releases)
                            integers)
```

Every arrow is a function of its input. Nothing is cached and there is no state outside the
values that are passed along: no registry of keys, no table of classes, no singleton.

## Layout

| Directory | Content | May import |
| --- | --- | --- |
| `src/distage/solver` | The activation semantics on integers: `problem.ts` (the input, validated and indexed), `solve.ts` (the selection rule `resolve`, the walk from the roots, weak references), `verify.ts` (the exact verifier), `heap.ts` | nothing |
| `src/distage/model` | The values of the public API: keys, axes and activations, bindings, providers and functoids, lifecycles, the description of constructors, errors, origins | `model`; the types `ModuleDef` and `Subcontext`, which a binding and a key mention |
| `src/distage/dsl` | `ModuleDef` and the steps of the DSL | `model` |
| `src/distage/planner` | `compile.ts` translates a module into a problem and the answer back into a `Plan` or into issues; `plan.ts`; `verification.ts` | `model`, `dsl` (types), `solver` |
| `src/distage/runtime` | `execute.ts` (the two drivers), `locator.ts`, `subcontext.ts` | `model`, `planner` (types) |
| `src/distage/injector.ts`, `index.ts` | The entry points | everything above |
| `src/cli` | The command-line parser of the role launcher; knows nothing of dependency injection | nothing |
| `src/roles` | Roles and their launcher | the entry points of `distage` and `cli` |

Nothing needs more than ES2022, with two exceptions in `src/roles`: `runMain` (`main.ts`) reaches
the process, its signals, its streams and a timer through `globalThis`, and `RoleApp.run` makes an
`AbortController` when it is given no signal. `tsconfig.build.json` compiles all sources without
the types of Node or of the DOM.

A module is copied by every step of the DSL, so a chain of n definitions costs n²/2 copies of a
reference: 5,000 definitions in one chain take about a second, 20,000 about twenty. Modules of
that size are better built from parts with `append`.

## The solver

`resolve(problem, key, activation)` is the one place that applies the selection rule to a key.
`solve` walks from the roots and calls it for every key it reaches; `verify` calls it with partial
activations and splits on the axis that a decision depends on. Both keep their own stacks, so the
depth of a dependency chain is not bounded by the call stack.

The verifier works on *cubes*: partial activations that stand for all their completions. For each
key it keeps the cubes under which the key is known to be reached and drops a cube that a more
general one covers. Exclusions are applied where a cube becomes complete enough to tell. A second
pass looks for cycles inside the strongly connected components of the graph of possible
dependencies, and a third decides which weak references are ever members.

## Planning

`CompiledModule` (after `planner.go` of Gore) gives every key of every scope an integer. Scope 0
is the module; each binding of a subcontext opens a scope for the module of the subcontext, whose
keys fall back to the same key of the enclosing scope. Sets, parent locators and local
dependencies are flags of keys. The answer of the solver is translated back into a `Plan`: steps
of four kinds (`make`, `set`, `import`, `local`), ordered so that every step follows its
dependencies and otherwise in the order of definition; the plan of a subcontext is nested in its
step.

Issues are translated with the path from a root to the key at fault and with the definitions
involved; a definition carries the position of the DSL call that made it.

## Execution

`execute.ts` has one description of what a step does (`runStepSync`, `runStepAsync` share the
lookup of arguments, the recording of releases and the making of subcontexts) and two drivers:

- the synchronous driver runs the steps in the order of the plan and treats a promise as a failure;
- the asynchronous driver starts every step whose dependencies are complete, in the order of the
  plan, and so runs independent steps at once. The elements of a set are made at once as well.

A provider hands over an `Acquired`: the value and, if there is something to release, the release.
The release is recorded with the position of its step before anything else can fail. Releases run
in the reverse order of those positions, so the order does not depend on which asynchronous step
finished first. After a failure the asynchronous driver starts nothing new, waits for what is
running, releases everything and reports all failures.

## Tests

| Directory | Subject |
| --- | --- |
| `tests/solver` | The solver alone: the upstream corpora, the tests that Gore transcribed from upstream, properties on random models, the verifier against planning under every activation |
| `tests/core` | The public API: the corpora again, through `ModuleDef` and `Injector.plan`; keys; modules; planning; both drivers with a failure injected at every provider call; subcontexts; verification; decorators |
| `tests/types` | Type-level tests: compiled by `npm run lint`, never run |
| `tests/cli`, `tests/roles` | The parser against the recorded answers of the upstream parser; the launcher |
| `tests/docs` | The examples compile against the built package and print what is recorded; the documents show them character for character |
| `tests/fixtures` | Programs that are compiled by `tsc` and run by `node`, where the test runner's own transform would not do (standard decorators) |
| `tests/support` | The conformance model and its protocol, the oracle of verification, a seeded random generator |

`npm run mutants` applies a fixed list of deliberate defects to the sources, one at a time, and
checks that the tests notice each of them (`tools/mutants.ts`).

## Tools

| Command | |
| --- | --- |
| `npm run check` | type check, tests, build |
| `npm run record` | records a conformance corpus from the Scala implementation (needs `scala-cli`: `nix develop .#record`) |
| `npm run docs:embed` | copies the examples and their recorded output into the documents |
| `npm run mutants` | the mutation check |
