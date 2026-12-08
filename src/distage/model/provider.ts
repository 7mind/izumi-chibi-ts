import { isPromiseLike, mapMaybeAsync } from './async.js';
import { DefinitionError } from './errors.js';
import type { DIKey } from './key.js';
import { type Acquired, type Lifecycle, releaseAndRethrow } from './lifecycle.js';

/** How a component is made: the keys it needs and the call that makes it. */
export interface Provider {
  readonly dependencies: readonly DIKey<unknown>[];
  /** What the provider is, for messages: "class Postgres(Config)", "function connect(Config)", "value". */
  readonly description: string;
  /** Makes the component from the values of the dependencies, in their order. */
  readonly acquire: (args: readonly unknown[]) => Acquired<unknown> | PromiseLike<Acquired<unknown>>;
}

function plain(value: unknown): Acquired<unknown> {
  return { value, release: undefined };
}

function provider(dependencies: readonly DIKey<unknown>[], description: string, acquire: Provider['acquire']): Provider {
  return Object.freeze({ dependencies: Object.freeze([...dependencies]), description, acquire });
}

function describeFunction(kind: string, fn: Function): string {
  return fn.name === '' ? kind : `${kind} ${fn.name}`;
}

function withDependencies(what: string, dependencies: readonly DIKey<unknown>[]): string {
  return dependencies.length === 0 ? what : `${what}(${dependencies.join(', ')})`;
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
  return provider([], 'value', () => acquired);
}

export function functionProvider(dependencies: readonly DIKey<unknown>[], fn: (...args: never) => unknown): Provider {
  const what = describeFunction('function', fn);
  checkArity(what, fn, dependencies);
  const call = fn as (...args: readonly unknown[]) => unknown;
  return provider(dependencies, withDependencies(what, dependencies), args => mapMaybeAsync(call(...args), plain));
}

export function classProvider(cls: new (...args: never) => unknown, dependencies: readonly DIKey<unknown>[]): Provider {
  const what = describeFunction('class', cls);
  checkArity(what, cls, dependencies);
  const construct = cls as new (...args: readonly unknown[]) => unknown;
  return provider(dependencies, withDependencies(what, dependencies), args => plain(new construct(...args)));
}

export function resourceProvider(
  dependencies: readonly DIKey<unknown>[],
  acquire: (...args: never) => unknown,
  release: (value: never) => unknown,
): Provider {
  const what = describeFunction('resource', acquire);
  checkArity(what, acquire, dependencies);
  if (typeof release !== 'function') {
    throw new DefinitionError([{ message: `${what}: the release must be a function`, origin: undefined }]);
  }
  const call = acquire as (...args: readonly unknown[]) => unknown;
  const free = release as (value: unknown) => unknown;
  return provider(dependencies, withDependencies(what, dependencies), args => mapMaybeAsync(call(...args), value => ({ value, release: () => free(value) })));
}

export function lifecycleProvider(dependencies: readonly DIKey<unknown>[], fn: (...args: never) => Lifecycle<unknown> | PromiseLike<Lifecycle<unknown>>): Provider {
  const what = describeFunction('lifecycle', fn);
  checkArity(what, fn, dependencies);
  const call = fn as (...args: readonly unknown[]) => Lifecycle<unknown> | PromiseLike<Lifecycle<unknown>>;
  return provider(dependencies, withDependencies(what, dependencies), args => mapMaybeAsync(call(...args), lifecycle => lifecycle.acquire()));
}

/** The component of another key. */
export function referenceProvider(target: DIKey<unknown>, what: string): Provider {
  return provider([target], `${what} ${target}`, args => plain(args[0]));
}

/**
 * The provider whose result is passed through a function; the release is that of the original,
 * and it runs at once when the function fails: nobody else would ever run it.
 */
export function mappedProvider(original: Provider, fn: (value: never) => unknown): Provider {
  const call = fn as (value: unknown) => unknown;
  return provider(original.dependencies, original.description, args =>
    mapMaybeAsync(original.acquire(args), acquired => {
      const mapped = (value: unknown): Acquired<unknown> => ({ value, release: acquired.release });
      let result: unknown;
      try {
        result = call(acquired.value);
      } catch (error) {
        return releaseAndRethrow(acquired.release, error);
      }
      // what can be awaited is awaited as `await` does it, whatever its own `then` returns
      return isPromiseLike(result) ? Promise.resolve(result).then(mapped, error => releaseAndRethrow(acquired.release, error)) : mapped(result);
    }));
}
