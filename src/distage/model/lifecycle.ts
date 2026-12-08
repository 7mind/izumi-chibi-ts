import { isPromiseLike, mapMaybeAsync } from './async.js';

/** What a provider hands over: a value and, when it holds something, the way to give it back. */
export interface Acquired<out T> {
  readonly value: T;
  /** Releases what was acquired. Undefined when there is nothing to release. */
  readonly release: (() => unknown) | undefined;
}

/** Runs a release and then rethrows the error that made it necessary; a failing release does not hide it. */
export function releaseAndRethrow(release: (() => unknown) | undefined, error: unknown): never | PromiseLike<never> {
  const rethrow = (): never => {
    throw error;
  };
  if (release === undefined) {
    return rethrow();
  }
  let released: unknown;
  try {
    released = release();
  } catch {
    return rethrow();
  }
  return isPromiseLike(released) ? released.then(rethrow, rethrow) : rethrow();
}

/**
 * A value together with the way to release it:
 *
 *     Lifecycle.make(() => connect(dsn), connection => connection.close())
 *
 * Both functions may return promises; such a lifecycle can be used with `produceAsync` only.
 */
export class Lifecycle<out T> {
  private constructor(
    /** Acquires the value. The caller owns the result and calls its `release` exactly once. */
    readonly acquire: () => Acquired<T> | PromiseLike<Acquired<T>>,
  ) {
    Object.freeze(this);
  }

  static make<T>(acquire: () => T | PromiseLike<T>, release: (value: T) => unknown): Lifecycle<T> {
    return new Lifecycle(() => mapMaybeAsync(acquire(), value => ({ value, release: () => release(value) })));
  }

  /** A value that needs no release. */
  static pure<T>(value: T): Lifecycle<T> {
    return new Lifecycle(() => ({ value, release: undefined }));
  }

  /**
   * Acquires the value, passes it to the function, waits for the result and releases the value,
   * whatever the function does. If the function and the release both fail, the error of the
   * function is thrown.
   */
  async use<R>(fn: (value: T) => R): Promise<Awaited<R>> {
    const acquired = await this.acquire();
    let result: Awaited<R>;
    try {
      result = await fn(acquired.value);
    } catch (error) {
      return releaseAndRethrow(acquired.release, error);
    }
    if (acquired.release !== undefined) {
      await acquired.release();
    }
    return result;
  }

  /** The lifecycle of a derived value. Releasing it releases the original. */
  map<U>(fn: (value: T) => U): Lifecycle<U> {
    return new Lifecycle(() =>
      mapMaybeAsync(this.acquire(), acquired => {
        try {
          return { value: fn(acquired.value), release: acquired.release };
        } catch (error) {
          return releaseAndRethrow(acquired.release, error);
        }
      }));
  }

  /**
   * The lifecycle of a value that needs this one to be acquired. The inner value is released
   * first, then this one; both releases run even if the first fails.
   */
  flatMap<U>(fn: (value: T) => Lifecycle<U>): Lifecycle<U> {
    return new Lifecycle(() =>
      mapMaybeAsync(this.acquire(), outer => {
        const combine = (inner: Acquired<U>): Acquired<U> => ({
          value: inner.value,
          release: inner.release === undefined ? outer.release : outer.release === undefined ? inner.release : releaseBoth(inner.release, outer.release),
        });
        let inner: Acquired<U> | PromiseLike<Acquired<U>>;
        try {
          inner = fn(outer.value).acquire();
        } catch (error) {
          return releaseAndRethrow(outer.release, error);
        }
        return isPromiseLike(inner) ? inner.then(combine, error => releaseAndRethrow(outer.release, error)) : combine(inner);
      }));
  }
}

/** A release that runs two releases in order, whatever the first does, and fails if either failed. */
function releaseBoth(first: () => unknown, second: () => unknown): () => unknown {
  return () => {
    const errors: unknown[] = [];
    const finish = (): void => {
      if (errors.length === 1) {
        throw errors[0];
      }
      if (errors.length > 1) {
        throw new AggregateError(errors, 'both releases of a composed lifecycle failed');
      }
    };
    const note = (error: unknown): void => {
      errors.push(error);
    };
    const runSecond = (): unknown => {
      let released: unknown;
      try {
        released = second();
      } catch (error) {
        note(error);
        return finish();
      }
      return isPromiseLike(released) ? released.then(finish, error => { note(error); finish(); }) : finish();
    };
    let released: unknown;
    try {
      released = first();
    } catch (error) {
      note(error);
      return runSecond();
    }
    return isPromiseLike(released) ? released.then(runSecond, error => { note(error); return runSecond(); }) : runSecond();
  };
}
