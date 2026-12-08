# From 0.0.7 to 0.1.0

The implementation was replaced. The shape of a program stays: modules built with
`make(...).from()...`, an injector, a locator. This page lists what to change. The reasons are in
[design-decisions.md](design-decisions.md).

## The three changes that every program meets

**Modules are values.** A step of the DSL returns a new module and does not change the one it was
called on. Code that built a module in statements must keep the results:

```ts
// 0.0.7                                  // 0.1.0
const m = new ModuleDef();                let m = new ModuleDef();
m.make(A).from().type(A);                 m = m.make(A).from().type(A);
m.make(B).from().type(B);                 m = m.make(B).from().type(B);
```

Chains (`new ModuleDef().make(A)....make(B)...`) work as before.

**Locators are closed by their owner.** `produce` returns a locator; call `locator.close()` or
`closeSync()` when done, or use `injector.run` / `runAsync`, which close for you. Resources are
released only this way.

**`produce` is synchronous for real.** A provider that returns a promise makes `produce` fail;
use `produceAsync` or `runAsync`. The same holds for the function of `run`.

## Keys

| 0.0.7 | 0.1.0 |
| --- | --- |
| `DIKey.named(Type, 'id')` | `DIKey.of(Type).named('id')` |
| `DIKey.namedSet(Type, 'id')` | `DIKey.set(Type).named('id')` |
| `const T = Symbol('T')`, `DIKey.token(T)`, `make(T as any)` | `const T = DIKey.token<Iface>('T')`, `make(T)`; the key is typed |
| `DIKey.namedToken`, `DIKey.setToken`, `DIKey.namedSetToken` | `T.named('id')`, `DIKey.set(T)`, `DIKey.set(T).named('id')` |
| `key.toMapKey()`, `key.getCallable()` | removed; use `key.equals(other)`, `key.identity` |
| `TypeTag`, `Callable`, `PrimitiveType` | removed; `ClassLike`, `AnyKey`, `KeyLike<T>`, `TypeOf<K>` |

A key can be given as a class wherever a key is expected, including `locator.get(Service)`.

## Modules

| 0.0.7 | 0.1.0 |
| --- | --- |
| `.from().factory(fn)` | `.from().func([deps], fn)`; the keys are stated and checked |
| `.withDeps([...]).from().type(Impl)` | `.from().type(Impl, [...])` |
| `.from().type(Impl)` for a class with an undescribed constructor | describe it: `@Reflected(...)`, `ApplyReflection(Impl, ...)` or `.from().type(Impl, [...])`; it used to receive `undefined` |
| a subclass that relied on the `@Reflected` of its parent | describe the subclass as well |
| `.from().alias(Type, 'id')` | `.from().alias(DIKey.of(Type).named('id'))` |
| `.from().assistedFactory([...])` | bind the factory as a function: `.make(WidgetFactory).from().func([Dep], dep => (size: number) => new Widget(size, dep))` with `const WidgetFactory = DIKey.token<(size: number) => Widget>('WidgetFactory')` |
| `many(T).makeWeak().from()...` (an element whose failure was swallowed) | removed. `many(T).from().weak(key)` is the weak reference of distage: the component of `key`, if something else needs it |
| `module.getBindings()`, `module.size()`, `module.addBinding(b)` | `module.bindings`, `module.bindings.length`, `new ModuleDef([...bindings])` |
| `a.overriddenBy(b)` kept the tagged alternatives of `a` and lost its set elements | replaces every alternative of a key that `b` makes; keeps set elements and modifications |
| `BindingBuilder`, `SetBindingBuilder`, `Bindings`, `BindingKind`, the binding interfaces | `MakeDsl`, `ManyDsl` (types only), one `Binding` class |

New: `.from().resource(deps, acquire, release)`, `.from().lifecycle(deps, fn)`,
`many(T).from().ref(key)`, `many(T).declare()`, `modify(K).by(deps, fn)`,
`makeSubcontext(K).localDependency(...).from().module(m)`, `module.validate()`, `module.axes()`.

## Axes

| 0.0.7 | 0.1.0 |
| --- | --- |
| `Axis.of('repo', ['prod', 'dummy'])` | the same; the axis is typed by its choices, so `tagged(Repo, 'staging')` does not compile |
| `AxisPoint.of(Repo, 'prod')` | the same, or `Repo.is('prod')` |
| `Activation.empty()` | `Activation.empty` |
| `activation.getChoice(axis)`, `getPoints()`, `withPoint(p)`, `merge(other)`, `hasAxis(axis)` | `choiceOf(axis)`, `points`, `with(p)`, `with(...other.points)`, `choiceOf(axis) !== undefined` |
| `BindingTags` | removed; `binding.tags` is a list of points |

**The selection rule changed** to that of distage. The visible difference: an untagged binding
beside a tagged one no longer wins while the axis has no choice; planning reports a conflict.
Give the axis a choice in the activation. `injector.verify` checks all activations at once.

## Injector and locator

| 0.0.7 | 0.1.0 |
| --- | --- |
| `produce(module, roots, { activation, parentLocator })` | `produce(module, roots, { activation })`; a parent is `Injector.inherit(parent)` |
| `produceFromPlan(plan, parent)`, `produceFromPlanAsync` | `produce(plan)`, `produceAsync(plan)` |
| `produceByType(module, T)`, `produceOne`, `produceByTypeAndId` and their async forms | `injector.run(module, [T], t => ...)` / `runAsync`, or `produce` and `locator.get(T)`; the old forms dropped the locator, so nothing could be released |
| `autoRoots` | removed; state the roots |
| `locator.getByType(T)`, `getByTypeAndId(T, 'id')` | `locator.get(T)`, `locator.get(DIKey.of(T).named('id'))` |
| `locator.getSet(T)`, `getNamedSet(T, 'id')` | `locator.get(DIKey.set(T))`, `locator.get(DIKey.set(T).named('id'))` |
| `locator.get(key)` threw for a component that is `undefined` | returns it; `has(key)` tells an absent key |
| `locator.keys()` gave placeholder objects | gives the keys |
| `new Subcontext(...)`, `createSubcontext(...)` | `Injector.inherit(parentLocator).produce(module, roots)`; for per-request graphs, `makeSubcontext` |
| `Planner`, `Producer`, `LocatorImpl` | not exported; `Injector`, `Plan`, `Locator` |

## Errors

| 0.0.7 | 0.1.0 |
| --- | --- |
| `MissingDependencyError`, `CircularDependencyError`, `ConflictingBindingsError` | one `PlanningError` with `issues`; an issue has a `kind` (`missing-binding`, `dependency-cycle`, `conflicting-bindings`, `unset-axis`, `modification-without-binding`), the path from a root and the definitions involved. It lists every issue, not the first |
| a provider's own error escaped from `produce` | a `ProvisioningError` with `failures` (key, binding, cause) and `cause` |
| `AggregateLifecycleError` | `ReleaseError` with `failures` |
| plain `Error` for mistakes in definitions | `DefinitionError`, thrown where the definition is written |

All of them extend `DistageError`.

## Functoid, lifecycle, decorators

| 0.0.7 | 0.1.0 |
| --- | --- |
| `Functoid.fromFunction(types, fn)` | the same, with keys or classes; checked against `fn` |
| `Functoid.fromConstructor(C)`, `Functoid.constant(v)`, `functoid.map(f)` | the same; `fromConstructor(C, [deps])` is new |
| `Functoid.fromFunctionUnsafe`, `withTypes`, `withParams`, `withDependencies`, `getParameters`, `getDependencies`, `execute`, `getFunction`, `isAsyncFunctoid` | removed; `functoid.dependencies` |
| `Lifecycle.make(acquire, release)`, `Lifecycle.pure(v)`, `map`, `flatMap`, `use` | the same. `map` and `flatMap` now release what they acquired, also when the mapping fails; when a release fails as well, both errors are thrown in one `AggregateError` |
| `new LifecycleManager()` | removed: bind the lifecycle with `.from().lifecycle(...)` and the locator releases it |
| `@Reflected(A, B)`, `ApplyReflection(C, A, B)`, `@Id('name')` | the same; `@Reflected` also takes named keys, tokens and `DIKey.set(...)`, and works as a standard decorator |
| `getConstructorTypes`, `getParameterId`, `getAllParameterIds`, `ID_METADATA_KEY`, `PARAM_IDS_METADATA_KEY` | removed |

## Tests of 0.0.7 that pinned what is now different

- "a default binding is selected when no activation is given, beside a tagged one": now a conflict.
- "weak set elements that fail to construct are skipped": the feature is removed.
- The assertions on elapsed time of parallel construction: replaced by assertions on the order of
  events.

## Tooling

TypeScript 5.4 or later, Node 22 or later. `experimentalDecorators` is no longer needed unless
`@Id` is used. The package has an entry point per part: `@izumi-framework/izumi-chibi-ts` (the
core), `.../cli` and `.../roles`.
