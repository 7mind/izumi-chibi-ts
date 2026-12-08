import { Axis, AxisPoint, AxisSpace, normalisePoints } from '../model/axis.js';
import { Binding, type BindingKind, type SubcontextDefinition } from '../model/binding.js';
import { DefinitionError, describeArgument } from '../model/errors.js';
import { Functoid } from '../model/functoid.js';
import { type AnyKey, DIKey, type KeyLike, type TypeOf, type TypesOf } from '../model/key.js';
import type { Lifecycle } from '../model/lifecycle.js';
import { Marker } from '../model/marker.js';
import { captureOrigin } from '../model/origin.js';
import { type Provider, functionProvider, referenceProvider } from '../model/provider.js';

/** `entry` is the function of the DSL that the user called: the mistake is where it was called. */
function fail(message: string, entry: Function): never {
  throw new DefinitionError([{ message, origin: captureOrigin(entry) }]);
}

function singleKey(key: AnyKey, word: string, entry: Function): DIKey<unknown> {
  const out = DIKey.from(key);
  if (out.kind !== 'single') {
    fail(`${word}(${out}): expected the key of a single component; a set is built with many(...), a subcontext with makeSubcontext(...)`, entry);
  }
  return out;
}

function pointsOf(args: readonly unknown[], what: string): readonly AxisPoint[] {
  const [first, second] = args;
  if (args.length === 2 && !(first instanceof AxisPoint)) {
    if (!(first instanceof Axis) || typeof second !== 'string') {
      throw new DefinitionError([{ message: `${what}: expected an axis and one of its choices, or points such as Repo.is('prod')`, origin: undefined }]);
    }
    return [first.is(second)];
  }
  return normalisePoints(args as readonly AxisPoint[], what);
}

/** What the steps of the DSL collect before a binding is made. */
interface Draft {
  readonly module: ModuleDef;
  readonly key: DIKey<unknown>;
  readonly tags: readonly AxisPoint[];
  readonly markers: ReadonlyMap<Marker<unknown>, unknown>;
}

const NO_MARKERS: ReadonlyMap<Marker<unknown>, unknown> = new Map();

function tagged(draft: Draft, args: readonly unknown[]): Draft {
  return { ...draft, tags: normalisePoints([...draft.tags, ...pointsOf(args, `tags of ${draft.key}`)], `tags of ${draft.key}`) };
}

/** `entry` is the function of the DSL that the user called: the binding was written where it was called. */
function bind(draft: Draft, kind: BindingKind, provider: Provider | undefined, weak: DIKey<unknown> | undefined, subcontext: SubcontextDefinition | undefined, entry: Function): ModuleDef {
  return new ModuleDef([...draft.module.bindings, new Binding(kind, draft.key, draft.tags, provider, weak, subcontext, captureOrigin(entry), draft.markers)]);
}

/** The ways to make a component of type T that are common to single components and set elements. */
abstract class FromDsl<T> {
  /** @internal */
  constructor(protected readonly draft: Draft) {}

  protected abstract add(provider: Provider, entry: Function): ModuleDef;

  /** A value that exists already. */
  value(value: T): ModuleDef {
    return this.add(Functoid.constant(value).provider, this.value);
  }

  /** A class whose constructor is described with `@Reflected` or `ApplyReflection`, or takes no parameters. */
  type<C extends new (...args: never[]) => T>(impl: C): ModuleDef;
  /** A class with the keys of its constructor parameters. */
  type<C extends new (...args: never[]) => T, const Deps extends readonly AnyKey[]>(impl: C & (new (...args: TypesOf<Deps>) => T), deps: Deps): ModuleDef;
  type(impl: new (...args: never[]) => T, deps?: readonly AnyKey[]): ModuleDef {
    return this.add((deps === undefined ? Functoid.fromConstructor(impl) : Functoid.fromConstructor(impl as new () => T, deps as [])).provider, this.type);
  }

  /** A function of the components of the keys. It may return a promise; the module then needs `produceAsync`. */
  func<const Deps extends readonly AnyKey[]>(deps: Deps, fn: (...args: TypesOf<Deps>) => T | PromiseLike<T>): ModuleDef {
    return this.add(Functoid.fromFunction(deps, fn).provider, this.func);
  }

  functoid(functoid: Functoid<T>): ModuleDef {
    if (!(functoid instanceof Functoid)) {
      fail(`${this.draft.key}: functoid(...) expects a Functoid`, this.functoid);
    }
    return this.add(functoid.provider, this.functoid);
  }

  /** A component that is released when its locator is closed, in the reverse order of construction. */
  resource<const Deps extends readonly AnyKey[], R extends T>(deps: Deps, acquire: (...args: TypesOf<Deps>) => R | PromiseLike<R>, release: (value: R) => unknown): ModuleDef {
    return this.add(Functoid.resource(deps, acquire, release as (value: Awaited<R | PromiseLike<R>>) => unknown).provider, this.resource);
  }

  /** A component that comes as a {@link Lifecycle}. */
  lifecycle<const Deps extends readonly AnyKey[]>(deps: Deps, fn: (...args: TypesOf<Deps>) => Lifecycle<T> | PromiseLike<Lifecycle<T>>): ModuleDef {
    return this.add(Functoid.lifecycle(deps, fn).provider, this.lifecycle);
  }
}

export class MakeFrom<T> extends FromDsl<T> {
  protected add(provider: Provider, entry: Function): ModuleDef {
    return bind(this.draft, 'make', provider, undefined, undefined, entry);
  }

  /** The component of another key: both keys then give the same instance. */
  alias(target: KeyLike<T>): ModuleDef {
    return this.add(referenceProvider(singleKey(target, 'alias', this.alias), 'alias of'), this.alias);
  }
}

export class MakeDsl<T> {
  /** @internal */
  constructor(private readonly draft: Draft) {}

  /** Binds the key with this name instead. */
  named(name: string): MakeDsl<T> {
    return new MakeDsl({ ...this.draft, key: this.draft.key.named(name) });
  }

  /** The binding applies only under these choices. */
  tagged<C extends string>(axis: Axis<C>, choice: NoInfer<C>): MakeDsl<T>;
  tagged(...points: AxisPoint[]): MakeDsl<T>;
  tagged(...args: readonly unknown[]): MakeDsl<T> {
    return new MakeDsl(tagged(this.draft, args));
  }

  /** Annotates the binding. Planning ignores markers; see {@link Marker}. */
  marked<M>(marker: Marker<M>, value: M): MakeDsl<T> {
    if (!(marker instanceof Marker)) {
      fail(`${this.draft.key}: marked(...) expects a Marker`, this.marked);
    }
    return new MakeDsl({ ...this.draft, markers: new Map([...this.draft.markers, [marker, value]]) });
  }

  from(): MakeFrom<T> {
    return new MakeFrom(this.draft);
  }
}

export class ManyFrom<T> extends FromDsl<T> {
  protected add(provider: Provider, entry: Function): ModuleDef {
    return bind(this.draft, 'element', provider, undefined, undefined, entry);
  }

  /** The component of another key as an element: the set then needs that key. */
  ref(target: KeyLike<T>): ModuleDef {
    return this.add(referenceProvider(singleKey(target, 'ref', this.ref), 'reference to'), this.ref);
  }

  /**
   * The component of another key as an element, if something other than this set needs that key.
   * A weak reference never causes the component to be made.
   */
  weak(target: KeyLike<T>): ModuleDef {
    return bind(this.draft, 'element', undefined, singleKey(target, 'weak', this.weak), undefined, this.weak);
  }
}

export class ManyDsl<T> {
  /** @internal */
  constructor(private readonly draft: Draft) {}

  /** Adds to the set with this name instead. */
  named(name: string): ManyDsl<T> {
    return new ManyDsl({ ...this.draft, key: this.draft.key.named(name) });
  }

  /** The element is a member only under these choices. */
  tagged<C extends string>(axis: Axis<C>, choice: NoInfer<C>): ManyDsl<T>;
  tagged(...points: AxisPoint[]): ManyDsl<T>;
  tagged(...args: readonly unknown[]): ManyDsl<T> {
    return new ManyDsl(tagged(this.draft, args));
  }

  from(): ManyFrom<T> {
    return new ManyFrom(this.draft);
  }

  /** Declares the set, so that it exists also when no element is a member. */
  declare(): ModuleDef {
    if (this.draft.tags.length > 0) {
      fail(`${this.draft.key}: a declared set cannot be tagged; tag its elements`, this.declare);
    }
    return bind(this.draft, 'set', undefined, undefined, undefined, this.declare);
  }
}

export class ModifyDsl<T> {
  /** @internal */
  constructor(private readonly draft: Draft) {}

  /** Modifies the key with this name instead. */
  named(name: string): ModifyDsl<T> {
    return new ModifyDsl({ ...this.draft, key: this.draft.key.named(name) });
  }

  /** The modification applies only under these choices. */
  tagged<C extends string>(axis: Axis<C>, choice: NoInfer<C>): ModifyDsl<T>;
  tagged(...points: AxisPoint[]): ModifyDsl<T>;
  tagged(...args: readonly unknown[]): ModifyDsl<T> {
    return new ModifyDsl(tagged(this.draft, args));
  }

  /**
   * The function receives the component as it is so far and the components of the keys, and
   * returns the component to use. Modifications of one key apply in the order of their definition.
   */
  by<const Deps extends readonly AnyKey[]>(deps: Deps, fn: (current: T, ...args: TypesOf<Deps>) => T | PromiseLike<T>): ModuleDef {
    const keys = [this.draft.key, ...deps.map(dep => DIKey.from(dep))];
    return bind(this.draft, 'modify', functionProvider(keys, fn), undefined, undefined, this.by);
  }
}

export class SubcontextFrom {
  /** @internal */
  constructor(
    private readonly draft: Draft,
    private readonly result: DIKey<unknown>,
    private readonly locals: readonly DIKey<unknown>[],
  ) {}

  /** The module of the subcontext. What it does not bind is taken from the module that binds the subcontext. */
  module(module: ModuleDef): ModuleDef {
    if (!(module instanceof ModuleDef)) {
      fail(`${this.draft.key}: module(...) expects a ModuleDef`, this.module);
    }
    // the binding would win under the activations that select it, and the value given to a run would be ignored
    const bound = this.locals.find(local => module.bindings.some(binding => binding.kind === 'make' && binding.key.equals(local)));
    if (bound !== undefined) {
      fail(`${this.draft.key}: the local dependency ${bound} is also bound by the module of the subcontext: a key is either given with every run or made by the module`, this.module);
    }
    return bind(this.draft, 'make', undefined, undefined, { module, locals: this.locals, result: this.result }, this.module);
  }
}

export class SubcontextDsl<T> {
  declare private readonly result: T;

  /** @internal */
  constructor(
    private readonly draft: Draft,
    private readonly resultKey: DIKey<unknown>,
    private readonly locals: readonly DIKey<unknown>[],
  ) {}

  /** The subcontext is bound only under these choices. */
  tagged<C extends string>(axis: Axis<C>, choice: NoInfer<C>): SubcontextDsl<T>;
  tagged(...points: AxisPoint[]): SubcontextDsl<T>;
  tagged(...args: readonly unknown[]): SubcontextDsl<T> {
    return new SubcontextDsl(tagged(this.draft, args), this.resultKey, this.locals);
  }

  /** Keys whose components the caller supplies with every run, such as the request being handled. */
  localDependency(...keys: AnyKey[]): SubcontextDsl<T> {
    return new SubcontextDsl(this.draft, this.resultKey, [...this.locals, ...keys.map(key => singleKey(key, 'localDependency', this.localDependency))]);
  }

  from(): SubcontextFrom {
    return new SubcontextFrom(this.draft, this.resultKey, this.locals);
  }
}

/**
 * A set of definitions. A module is an immutable value: every step of the DSL returns a new
 * module and leaves its receiver as it was.
 *
 *     const app = new ModuleDef()
 *       .make(Config).from().value(new Config('prod'))
 *       .make(Repository).tagged(Repo, 'prod').from().type(Postgres)
 *       .many(Plugin).from().type(Metrics);
 */
export class ModuleDef {
  /** The bindings in the order of their definition, each once. */
  readonly bindings: readonly Binding[];

  /** An empty module, or the module of some bindings of other modules. */
  constructor(bindings?: readonly Binding[]) {
    if (bindings !== undefined && !(Array.isArray(bindings) && bindings.every(binding => binding instanceof Binding))) {
      fail('a module is made of bindings: pass the bindings of other modules, or nothing', ModuleDef);
    }
    this.bindings = Object.freeze(bindings === undefined ? [] : [...new Set(bindings)]);
    Object.freeze(this);
  }

  /** Defines the component of a key. Tagged definitions of one key are alternatives. */
  make<K extends AnyKey>(key: K): MakeDsl<TypeOf<K>> {
    return new MakeDsl({ module: this, key: singleKey(key, 'make', this.make), tags: [], markers: NO_MARKERS });
  }

  /** Adds an element to the set of a key: `locator.get(DIKey.set(key))`. */
  many<K extends AnyKey>(key: K): ManyDsl<TypeOf<K>> {
    return new ManyDsl({ module: this, key: DIKey.set(singleKey(key, 'many', this.many)), tags: [], markers: NO_MARKERS });
  }

  /** Changes the component of a key that another definition makes. */
  modify<K extends AnyKey>(key: K): ModifyDsl<TypeOf<K>> {
    return new ModifyDsl({ module: this, key: singleKey(key, 'modify', this.modify), tags: [], markers: NO_MARKERS });
  }

  /**
   * Defines a subcontext: a part of the graph that is produced, used and released many times, for
   * example once per request. It is bound to `DIKey.subcontext(result)`.
   *
   *     .makeSubcontext(Handler).localDependency(Request).from().module(requestModule)
   */
  makeSubcontext<K extends AnyKey>(result: K): SubcontextDsl<TypeOf<K>> {
    const key = singleKey(result, 'makeSubcontext', this.makeSubcontext);
    return new SubcontextDsl({ module: this, key: DIKey.subcontext(key), tags: [], markers: NO_MARKERS }, key, []);
  }

  /** The module with the definitions of the others added. A definition that is there already stays once. */
  append(...others: ModuleDef[]): ModuleDef {
    others.forEach(other => requireModule(other, 'append expects modules', this.append));
    return new ModuleDef([...this.bindings, ...others.flatMap(other => other.bindings)]);
  }

  /**
   * The module in which the definitions of `over` replace those of this one. Replacement is by
   * key: when `over` makes a key, or declares it as a set, every `make` and every declaration of
   * that key here is dropped, with all its tagged alternatives. Set elements and modifications
   * are not replaced: those of `over` are added.
   */
  overriddenBy(over: ModuleDef): ModuleDef {
    requireModule(over, 'overriddenBy expects a module', this.overriddenBy);
    const replacing = (binding: Binding): boolean => binding.kind === 'make' || binding.kind === 'set';
    const overriding = new Set(over.bindings);
    const replaced = over.bindings.filter(replacing).map(binding => binding.key);
    // a definition that `over` has too stays where it is, so that overriding twice changes nothing
    const kept = this.bindings.filter(binding => overriding.has(binding) || !replacing(binding) || !replaced.some(key => key.equals(binding.key)));
    return new ModuleDef([...kept, ...over.bindings]);
  }

  /** The axes that the definitions are tagged with, those of subcontexts included. */
  axes(): readonly Axis[] {
    return this.axisSpace().axes;
  }

  /** @internal */
  axisSpace(): AxisSpace {
    const space = new AxisSpace();
    const visit = (module: ModuleDef): void => {
      for (const binding of module.bindings) {
        space.add(binding.tags, binding.origin);
        if (binding.subcontext !== undefined) {
          visit(binding.subcontext.module);
        }
      }
    };
    visit(this);
    return space;
  }

  /**
   * Throws a {@link DefinitionError} that lists the mistakes that only the whole module shows.
   * `plan`, `verify` and `run` check the same; mistakes in single definitions throw where they
   * are written.
   */
  validate(): void {
    const { problems } = this.axisSpace();
    if (problems.length > 0) {
      throw new DefinitionError(problems);
    }
  }

  toString(): string {
    return this.bindings.length === 0 ? 'ModuleDef()' : `ModuleDef(\n${this.bindings.map(binding => `  ${binding}`).join('\n')}\n)`;
  }
}

/**
 * Refuses what is not a module: a program without types can pass anything. A definition that was
 * not finished is the usual mistake and is named as such. `entry` is the function that the user
 * called.
 * @internal
 */
export function requireModule(value: unknown, expectation: string, entry: Function): asserts value is ModuleDef {
  if (value instanceof ModuleDef) {
    return;
  }
  const unfinished = [MakeDsl, ManyDsl, ModifyDsl, SubcontextDsl, FromDsl, SubcontextFrom].some(step => value instanceof step);
  fail(
    unfinished
      ? `${expectation}, got a definition that is not finished: make(...), many(...), modify(...) and makeSubcontext(...) are modules only after from().value(...), by(...) and the like`
      : `${expectation}, got ${describeArgument(value)}`,
    entry,
  );
}
