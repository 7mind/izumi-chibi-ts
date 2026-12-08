import { type AnyKey, DIKey, type TypesOf } from './key.js';
import type { Lifecycle } from './lifecycle.js';
import { type Provider, classProvider, functionProvider, lifecycleProvider, mappedProvider, resourceProvider, valueProvider } from './provider.js';
import { constructorDependencies } from './reflection.js';

declare const functoidBrand: unique symbol;

function keysOf(deps: readonly AnyKey[]): readonly DIKey<unknown>[] {
  return Object.freeze(deps.map(dep => DIKey.from(dep)));
}

/**
 * A function together with the keys of its parameters: what a binding runs to make a component.
 * The compiler checks the keys against the parameters.
 *
 *     Functoid.fromFunction([Config, Logger], (config, logger) => new Service(config, logger))
 */
export class Functoid<out T> {
  declare readonly [functoidBrand]: T;

  private constructor(readonly provider: Provider) {
    Object.freeze(this);
  }

  /** The keys of the parameters, in order. */
  get dependencies(): readonly DIKey<unknown>[] {
    return this.provider.dependencies;
  }

  /** A function of the components of the keys. It may return a promise; the functoid is then for `produceAsync`. */
  static fromFunction<const Deps extends readonly AnyKey[], R>(deps: Deps, fn: (...args: TypesOf<Deps>) => R): Functoid<Awaited<R>> {
    return new Functoid(functionProvider(keysOf(deps), fn));
  }

  /** The constructor of a class whose parameters are described with `@Reflected` or `ApplyReflection`. */
  static fromConstructor<C extends new (...args: never[]) => unknown>(cls: C): Functoid<InstanceType<C>>;
  /** The constructor of a class with the keys of its parameters. */
  static fromConstructor<C extends new (...args: never[]) => unknown, const Deps extends readonly AnyKey[]>(
    cls: C & (new (...args: TypesOf<Deps>) => unknown),
    deps: Deps,
  ): Functoid<InstanceType<C>>;
  static fromConstructor(cls: new (...args: never[]) => unknown, deps?: readonly AnyKey[]): Functoid<unknown> {
    return new Functoid(classProvider(cls, deps === undefined ? constructorDependencies(cls) : keysOf(deps)));
  }

  /** A value that exists already. */
  static constant<T>(value: T): Functoid<T> {
    return new Functoid(valueProvider(value));
  }

  /** A component that is released when its locator is closed. */
  static resource<const Deps extends readonly AnyKey[], R>(
    deps: Deps,
    acquire: (...args: TypesOf<Deps>) => R,
    release: (value: Awaited<R>) => unknown,
  ): Functoid<Awaited<R>> {
    return new Functoid(resourceProvider(keysOf(deps), acquire, release));
  }

  /** A component that comes as a {@link Lifecycle}. */
  static lifecycle<const Deps extends readonly AnyKey[], R>(
    deps: Deps,
    fn: (...args: TypesOf<Deps>) => Lifecycle<R> | PromiseLike<Lifecycle<R>>,
  ): Functoid<R> {
    return new Functoid(lifecycleProvider(keysOf(deps), fn));
  }

  /** The functoid whose result is passed through a function. */
  map<U>(fn: (value: T) => U): Functoid<Awaited<U>> {
    return new Functoid(mappedProvider(this.provider, fn));
  }
}
