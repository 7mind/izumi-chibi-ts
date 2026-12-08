# Design decisions

Version 0.1.0 replaces the implementation of 0.0.7 after a review that reproduced 34 defects.
Most of them came from four choices of the old design: a key was its printed name, the rule that
selects a binding was written in three places and was not the rule of distage, a module was a
mutable list, and the code that executes a plan existed twice. The decisions below are the answers
to those, and the choices that had to be made on the way. The owner of the project approved the
scope on 8 December 2026; the detailed choices are the implementer's and are open to revision.

## Keys

**1. A key is the class or token itself, an optional name and a kind.** Nothing is derived from
`Function.name` or `Symbol.description` except messages. In 0.0.7 two classes of one name were one
key, as were two symbols of one description, and the name `''` was no name.

**2. A token is made with `DIKey.token<T>(description)`.** It carries its type, so `locator.get`
and the dependency lists are typed for interfaces as for classes. Symbols are no longer keys:
a symbol cannot carry a type.

**3. Keys are values without a registry.** Equal keys are equal by `equals`, not by `===`; maps of
keys are `KeyMap`s. Interning keys in a module-level table would have made them comparable by
identity at the price of global mutable state.

**4. Sets and subcontexts are kinds of keys**, `DIKey.set(K)` and `DIKey.subcontext(K)`, and a
kind is bound by its own word of the DSL. `make(DIKey.set(K))` is refused where it is written.

## Definitions

**5. A module is an immutable value.** Every step returns a new module. A module can be shared
between an application and its tests without one changing the other.

**6. A binding is identified by itself.** Including one module twice, directly or through two
modules that both include it, includes its definitions once. Two calls of the DSL with equal
arguments are two definitions, and two definitions of one key conflict.

**7. `overriddenBy` replaces by key.** Where the overriding module makes a key, all definitions of
that key in the original go, with all their tagged alternatives; elements of sets and modifications
accumulate. In 0.0.7 an untagged override lost against a tagged original, and set elements were
dropped.

**8. Dependencies are stated, and the compiler checks them.** `@Reflected(...)`,
`ApplyReflection(...)` and the list at the binding are typed against the constructor; `func`,
`resource`, `lifecycle` and `modify(...).by` against their functions. There is no reflection
metadata and no build plugin. A class that takes parameters and has no description is refused: in
0.0.7 it was constructed with `undefined`. A subclass does not inherit the description of its
parent, because its constructor may differ; it states its own. The check counts the parameters
that the engine reports (`Function.length`), which stops at the first parameter with a default
value and leaves out a rest parameter: constructors like `(options = {}, repository: Repository)`
and `(...stages: Stage[])` look as if they took nothing. Describe such a class; nothing at run
time can see its parameters.

**9. Mistakes are reported as early as they can be known.** What one call shows throws a
`DefinitionError` at that call. What needs the whole module (two axes of one name with different
choices) is reported by `validate`, `plan`, `verify` and `run`. What needs an activation is a
`PlanningError`.

**10. A definition knows where it was written.** The position comes from a stack trace that is cut
above the DSL function the user called (`Error.captureStackTrace`), so it does not depend on file
names or on how the library is bundled. Engines without that function, and programs that replace
the formatting of stack traces by something that is not text, give no position. The file is
named as the engine names it: a `file:` URL for an ES module of Node.

## Planning

**11. One solver, on integers.** `src/distage/solver` is a port of Gore's solver. The public layer
translates a module into a problem and the answer back; the selection rule exists once and is the
one that the conformance corpora test.

**12. The rule is that of Scala distage**, including what looks strict: a default conflicts with
a tagged alternative while the axis is open. The differences from upstream are those of Gore and
are listed in [activation-semantics.md](activation-semantics.md).

**13. An unbound key is a planning error.** Upstream plans an import and fails when the plan is
executed. A parent locator is the one way to supply a key from outside, and planning asks it.

**14. Errors list everything.** A `PlanningError` has every issue that the walk from the roots
finds, each with its path and the definitions involved, not the first one only.

**15. Weak references follow the upstream rule.** The `makeWeak()` of 0.0.7 marked an element
whose constructor errors were swallowed; that was neither a weak reference nor safe. A weak
reference is now what it is upstream, a reference to a key that does not cause the key to be made,
and the rule was recorded from the upstream implementation.

**16. A weak reference that never becomes a member is not an unused binding.** Not to become a
member is its purpose.

## Execution

**17. Two entry points, one meaning of a step.** `produce` is synchronous and refuses a provider
that returns a promise: storing the promise as the component, as 0.0.7 did, hands every consumer
a promise where it expects a value. `produceAsync` awaits. Both use the same code for arguments,
releases and subcontexts.

What is awaited is what a function returns (`func`, `resource`, `lifecycle`, `modify`, a mapped
functoid): a promise, and like `await`, anything with a `then` method. A component that is bound
with `value`, constructed by `type` or referred to is never awaited, whatever it is, so both
executors give the same component for it.

When `produce` meets a promise, the provider that returned it is still running and may be using
what was acquired before it. Nothing of that production is released under it: the call fails at
once, and when the promise settles, what it acquired and everything before it is released in the
usual order. The limits of this are plain. The failures of those late releases cannot be reported
and cannot be waited for, because the call has returned; a promise that never settles keeps what
was acquired. And the rule covers the production that met the promise: when that production is a
run of a subcontext inside another synchronous production or `run`, the locators around it are
released by their own callers as usual, at once. A program gets here only by using a synchronous
entry point where it needs the asynchronous one, and it fails the first time that code runs.

**18. `produceAsync` runs independent steps at once**, as 0.0.7 did, and the elements of a set as
well. After a failure it starts nothing new, waits for what is running, and only then releases and
reports: a provider that is still running must not have its dependencies released under it.

**19. A resource is a kind of binding.** `resource(deps, acquire, release)` and `lifecycle(...)`
register the release with the locator. In 0.0.7 `Lifecycle` existed beside the injector and
nothing connected them.

**20. Releases run in the reverse order of the plan**, one after the other, all of them, whatever
some of them do. The order of the plan is a property of the module; the order in which
asynchronous steps happened to finish is not.

**21. `close()` is asynchronous and `closeSync()` exists.** Releases are often asynchronous even
when construction is not. `closeSync` reports an asynchronous release as a failure instead of
leaving it unobserved silently, and refuses to run while a `close()` is in progress. The same
holds inside `produce`: a release that a failure sets off and that turns out to be asynchronous
is listed among the failed releases as not awaited.

**21a. A failure never hides another.** When a lifecycle fails after it acquired something
(`map`, `flatMap`, a mapped functoid, `use`), what it acquired is released; if that release fails
too, the errors are reported together in one `AggregateError`, the failure first. A caller of
`Lifecycle.acquire()` itself can receive a `PendingRelease` instead: the failure, with a release
that is asynchronous and still running, to be awaited with `outcome()`.

**22. `run` is synchronous and `runAsync` asynchronous**, like `produce` and `produceAsync`.
`run` refuses a function that returns a promise: it cannot wait for it, and a result that is a
promise would outlive the components. The rule of decision 17 holds here too: the call fails at
once, and the components are released when that promise has settled, not under the function that
is still running. `Subcontext.run` does the same.

**23. A locator is closed by its owner, and refuses to give components afterwards.** The
convenience methods of 0.0.7 that returned a component and dropped the locator are gone: they made
releasing impossible.

**24. Sets are `Set<T>` in the order of definition.** A reference and the key it refers to share
one instance; a set therefore holds it once.

## Subcontexts

**25. A subcontext is a scope of the plan**, not a second injector. Its module is planned and
verified with the module that binds it, so a missing dependency of a request handler is found
when the application is planned, not when the first request arrives. The `Subcontext` class of
0.0.7, a locator over a second injector, is `Injector.inherit(locator)` now.

**26. Local dependencies are given to a copy**: `sub.provide(Request, request).run(...)`. A
subcontext object can be shared between concurrent requests.

## Verification

**27. Verification is exact and says what it examined.** It reports a defect exactly when some
permitted complete activation fails to plan, with such an activation. A budget bounds the search;
exhausting it is reported and is not a success.

**28. Unused bindings fail verification unless allowed.** A binding that no activation selects is
dead configuration; upstream fails on it too. `allowUnused` turns it into information.

## Compatibility

**29. No compatibility layer.** The words of the DSL and the names of the main types stay; what
changed is in [migration.md](migration.md). Shims for the removed convenience methods would have
kept the defects they caused.

**30. ESM, ES2022, no runtime dependencies, no Node APIs in the core.** The role launcher is the
one part that needs Node and has its own entry point.
