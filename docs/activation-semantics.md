# Which binding is selected

This is the specification of planning: what `Injector.plan` decides for a module, a set of roots
and an activation. `src/distage/solver` implements it on integers and nothing else does;
`Injector.verify` uses the same function for the same decision.

The rule is that of Scala distage 1.2.25. It was read from the upstream solver by the authors of
the Go port, [Gore](https://github.com/7mind/gore), written down in its
`docs/activation-semantics.md`, and is replayed here against recorded answers of the upstream
implementation ([Conformance](#conformance)). Where this port differs from upstream on purpose,
the section [Differences](#differences-from-scala-distage) says so.

## Terms

- An **axis** has a name and a list of choices. A **point** is one choice of one axis.
- An **activation** has at most one point per axis. An axis without a point is *open*. An
  activation is *complete* for a module when no axis that the module uses is open.
- A **binding** has a key, a kind (`make`, `modify`, an element of a set, a declaration of a set)
  and **tags**: points, at most one per axis.
- Under an activation the tags of a binding are **contradicted** when one of them is on an axis
  that the activation sets to another choice; **satisfied** when every one of them is a point of
  the activation; and **undetermined** otherwise, that is, not contradicted with at least one tag
  on an open axis.

## Keys that are not sets

Only keys that are reached from the roots through selected bindings are resolved. For such a key:

1. The `make` bindings whose tags are contradicted are dropped.
2. **None is left.** The key is unbound. If a parent locator has it, it is imported; in a
   subcontext, the question goes to the enclosing module; otherwise this is the issue
   `missing-binding`.
3. **One is left.** It is selected, also when its tags are undetermined.
4. **Several are left.** One of them is selected if its tags are satisfied and strictly include
   the tags of every other remaining binding. Otherwise this is the issue `conflicting-bindings`.

Consequences that are easy to get wrong:

- An untagged binding is a default: it loses to a tagged one exactly where the tags of that one
  are satisfied. While the axis is open, the two conflict. (Version 0.0.7 selected the default
  there.)
- Specificity is inclusion of tag sets, not their size. `{repo:prod}` and `{mode:test}` conflict
  under `repo:prod, mode:test`; `{repo:prod, mode:test}` wins against `{repo:prod}`.
- Two bindings with equal tags always conflict where they both remain.
- Completing a partial activation never replaces a selected binding by another binding of the
  same module. The one change a completion can bring is that a binding which was the single
  candidate with an undetermined tag disappears. Its key is then unbound: missing, or imported
  from a parent locator, or, in a subcontext, taken from the enclosing module, which may reach
  keys that were not reached before. A plan marks such steps (`step.undetermined`, and
  "the only candidate" in its printed form), so a plan made under a partial activation says where
  it depends on the axes that are still open.

The **modifications** of a key apply to the selected binding in the order of their definition.
A modification applies when its tags are satisfied and is ignored when they are contradicted. An
undetermined modification is the issue `unset-axis`. A modification that applies to a key without
a selected binding is the issue `modification-without-binding`. The component a modification
receives is not a dependency of it; its other parameters are.

## Sets

A key is a set when the module declares it (`many(K).declare()`) or has an element for it.
A set is never unbound and never in conflict.

- An element whose tags are satisfied is a **member**; one whose tags are contradicted is not.
  An undetermined element is the issue `unset-axis`.
- A set whose elements are all contradicted is the empty set.
- The members keep the order of their definition.
- An element made by a provider needs the dependencies of that provider. A reference
  (`.from().ref(key)`) needs its key and is the component of that key.

### Weak references

A weak reference (`.from().weak(key)`) is the component of its key if that component exists
anyway. Precisely, where its tags are satisfied it is a member if and only if

- the key is reached from the roots by something other than weak references: a root, a dependency
  of a selected binding, a member that is not a weak reference; and
- a binding of the module is selected for the key. A key that is imported from a parent locator,
  or missing, makes no member.

A weak reference never causes its key to be reached, so it cannot make planning fail for that key:
a missing or conflicting key that only weak references mention is not an issue. A set is made
after the keys of its weak members; a circle that this closes is a `dependency-cycle` like any
other. An undetermined weak reference is an `unset-axis` issue like any other element.

In the module of a subcontext, a weak reference to a key that the subcontext takes from the
enclosing module is not a member: the rule looks at the bindings of its own module.

## Order and cycles

The keys of a plan are ordered so that every key comes after what it needs. Among the keys that
could come next, the one whose selected binding is defined first in the module is taken; what
comes from outside precedes everything. The order is a function of the module, the roots and the
activation.

A circle among the dependencies of the selected bindings is the issue `dependency-cycle`. There
are no proxies.

## Subcontexts

The module of a subcontext is a scope of the same problem. A key of that scope which nothing binds
there falls back to the same key of the enclosing scope; the local dependencies and the key of the
subcontext itself are available without a binding. The binding of a subcontext needs, in the
enclosing scope, what its runs take from it. Planning and verification therefore cover the runs of
a subcontext with the same rule and the same activation.

A component of a subcontext may depend on the subcontext itself, for example to start further runs.
Two subcontexts whose components depend on each other's subcontext are a `dependency-cycle`: each
is needed to make the other. A key cannot be both a local dependency of a subcontext and bound by
its module; that is refused where the subcontext is defined.

## Verification

`Injector.verify` answers, without enumerating activations, the question that enumerating them
would answer: *under which complete activations does planning fail?*

- It reports an issue exactly when planning fails with that issue under some complete activation
  that is not excluded, and gives such an activation. One issue is reported once, however many
  activations show it.
- An excluded combination is a set of points; an activation that has all of them is not examined.
- It lists the bindings that are never selected although their key is reached and some permitted
  activation satisfies their tags. Weak references are not listed: not to become a member is what
  a weak reference is for. Neither are the bindings that an issue names. A module that serves
  several subcontexts is examined once per subcontext; a binding of it is unused when none of them
  selects it, and a defect of it is one issue.
- It needs at least one root.
- The search has a budget. A search that exhausts it says so and is not a success.

`tests/solver/verify.test.ts` compares the verdict with planning under every complete activation
on 44,000 random problems of eleven shapes, with cycles, sets, modifications, weak references,
fallbacks and exclusions that only forbid a region together.

## Differences from Scala distage

| | Upstream | Here |
| --- | --- | --- |
| A key that nothing binds | becomes an import; executing the plan fails later | `missing-binding` at planning time, unless a parent locator has the key |
| A set element or modification on an open axis | fails planning for the whole module | fails planning only when its key is reached |
| Dependency cycles | resolved with proxies or by-name parameters | an issue |
| The choices of an axis | inferred from the tags that occur in the module | declared with the axis |
| The order of modifications | not specified | the order of definition |
| Verification | `PlanVerifier` is approximate: it passes modules with a hole between two axes and reports a used default as shadowed when the other choice is mentioned nowhere | exact |
| A binding that is never selected | fails verification (`ShadowedActivation`) | listed as unused; `allowUnused` accepts it |

## Conformance

`tests/conformance/corpus` holds answers of `io.7mind.izumi:distage-core_2.13:1.2.25`:

| Corpus | Models | Questions | Same answer | Differ by the second row above | Other differences |
| --- | --- | --- | --- | --- | --- |
| `distage-1.2.25.txt.gz` (recorded by Gore) | 4,000 | 56,459 | 52,885 | 3,574 | 0 |
| `distage-1.2.25-references.txt.gz` (recorded here, sets with references and weak references) | 3,000 | 51,535 | 46,343 | 5,192 | 0 |

A question is a module with an activation, partial ones included; an answer is the selected binding
of every key, the applied modifications, the members of every set and the unbound keys.
Both corpora are replayed twice: against the solver (`tests/solver/corpus.test.ts`) and through the
public API, where every model becomes a `ModuleDef` (`tests/core/corpus-public.test.ts`). Upstream
plans an import where this port reports a missing binding; the replay treats the two as the same
answer.

Not covered by the corpora: subcontexts, cycles, modules larger than ten keys or four axes.
