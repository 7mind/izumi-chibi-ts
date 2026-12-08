import { mapMaybeAsync } from './async.js';
import { DefinitionError } from './errors.js';
import type { DIKey } from './key.js';
import type { Acquired, Lifecycle } from './lifecycle.js';

/** How a component is made: the keys it needs and the call that makes it. */
export interface Provider {
  readonly dependencies: readonly DIKey<unknown>[];
  /** What the provider is, for messages: "class Postgres", "function connect", "value". */
  readonly description: string;
  /** Makes the component from the values of the dependencies, in their order. */
  readonly acquire: (args: readonly unknown[]) => Acquired<unknown> | PromiseLike<Acquired<unknown>>;
}

function plain(value: unknown): Acquired<unknown> {
  return { value, release: undefined };
}

function describeFunction(kind: string, fn: Function): string {
  return fn.name === '' ? kind : `${kind} ${fn.name}`;
}

function checkArity(what: string, fn: Function, dependencies: readonly DIKey<unknown>[]): void {
  if (typeof fn !== 'function') {
    throw new DefinitionError([{ message: `${what}: expected a function, got ${fn === null ? 'null' : typeof fn}`, origin: undefined }]);
  }
  // fewer declared parameters are legal (rest and default parameters); more would be undefined
  if (fn.length > dependencies.length) {
    throw new DefinitionError([{
      message: `${what} declares ${fn.length} parameters and is given ${dependencies.length} dependencies [${dependencies.join(', ')}]`,
      origin: undefined,
    }]);
  }
}

export function valueProvider(value: unknown): Provider {
  const acquired = plain(value);
  return { dependencies: [], description: 'value', acquire: () => acquired };
}

export function functionProvider(dependencies: readonly DIKey<unknown>[], fn: (...args: never) => unknown): Provider {
  const description = describeFunction('function', fn);
  checkArity(description, fn, dependencies);
  const call = fn as (...args: readonly unknown[]) => unknown;
  return { dependencies, description, acquire: args => mapMaybeAsync(call(...args), plain) };
}

export function classProvider(cls: new (...args: never) => unknown, dependencies: readonly DIKey<unknown>[]): Provider {
  const description = describeFunction('class', cls);
  checkArity(description, cls, dependencies);
  const construct = cls as new (...args: readonly unknown[]) => unknown;
  return { dependencies, description, acquire: args => plain(new construct(...args)) };
}

export function resourceProvider(
  dependencies: readonly DIKey<unknown>[],
  acquire: (...args: never) => unknown,
  release: (value: never) => unknown,
): Provider {
  const description = describeFunction('resource', acquire);
  checkArity(description, acquire, dependencies);
  if (typeof release !== 'function') {
    throw new DefinitionError([{ message: `${description}: the release must be a function`, origin: undefined }]);
  }
  const call = acquire as (...args: readonly unknown[]) => unknown;
  const free = release as (value: unknown) => unknown;
  return {
    dependencies,
    description,
    acquire: args => mapMaybeAsync(call(...args), value => ({ value, release: () => free(value) })),
  };
}

export function lifecycleProvider(dependencies: readonly DIKey<unknown>[], fn: (...args: never) => Lifecycle<unknown> | PromiseLike<Lifecycle<unknown>>): Provider {
  const description = describeFunction('lifecycle', fn);
  checkArity(description, fn, dependencies);
  const call = fn as (...args: readonly unknown[]) => Lifecycle<unknown> | PromiseLike<Lifecycle<unknown>>;
  return { dependencies, description, acquire: args => mapMaybeAsync(call(...args), lifecycle => lifecycle.acquire()) };
}

/** The component of another key. */
export function referenceProvider(target: DIKey<unknown>, what: string): Provider {
  return { dependencies: [target], description: `${what} ${target}`, acquire: args => plain(args[0]) };
}

/** The provider whose result is passed through a function; the release is that of the original. */
export function mappedProvider(provider: Provider, fn: (value: never) => unknown): Provider {
  const call = fn as (value: unknown) => unknown;
  return {
    dependencies: provider.dependencies,
    description: provider.description,
    acquire: args =>
      mapMaybeAsync(provider.acquire(args), acquired =>
        mapMaybeAsync(call(acquired.value), value => ({ value, release: acquired.release }))),
  };
}
