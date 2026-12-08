import { isPromiseLike, mapMaybeAsync } from './async.js';
import { DistageError, describeCause, thrownIs } from './errors.js';

/** What a provider hands over: a value and, when it holds something, the way to give it back. */
export interface Acquired<out T> {
  readonly value: T;
  /** Releases what was acquired. Undefined when there is nothing to release. */
  readonly release: (() => unknown) | undefined;
}

/** A failure after an acquisition together with the failures of the releases that it set off: the failure first. */
class FailureWithReleases extends AggregateError {
  constructor(failure: unknown, releases: readonly unknown[]) {
    super([failure, ...releases], `${describeCause(failure)}; releasing what had been acquired failed as well: ${releases.map(describeCause).join('; ')}`);
  }
}

/** The error of a failure after an acquisition, when releasing what had been acquired failed as well. */
function withReleaseFailures(error: unknown, failures: readonly unknown[]): unknown {
  if (failures.length === 0) {
    return error;
  }
  // a failure that already carries failed releases gets the further ones beside them, not around them
  return thrownIs(error, FailureWithReleases)
    ? new FailureWithReleases(error.errors[0], [...error.errors.slice(1), ...failures])
    : new FailureWithReleases(error, failures);
}

/**
 * Thrown when something failed after an acquisition and the release of what had been acquired is
 * asynchronous and still running. `cause` is the original failure. Whoever can wait calls
 * {@link outcome}; whoever cannot reports the cause and says that a release was not awaited.
 */
export class PendingRelease extends DistageError {
  constructor(
    cause: unknown,
    /** Settles when every release has run, with the errors of those that failed. It never rejects. */
    readonly failures: Promise<readonly unknown[]>,
  ) {
    super(`distage: ${describeCause(cause)} (the release of what had been acquired is still running)`, { cause });
  }

  /** The same failure with one more release, which runs after the ones that are pending. */
  andThen(release: () => unknown): PendingRelease {
    return new PendingRelease(this.cause, this.failures.then(async failures => {
      try {
        await release();
        return failures;
      } catch (error) {
        return [...failures, error];
      }
    }));
  }

  /** Waits for the releases and gives the error to report: the cause, with the failures of the releases if there are any. */
  async outcome(): Promise<unknown> {
    return withReleaseFailures(this.cause, await this.failures);
  }
}

/**
 * Runs the release of what was acquired before something failed, and throws the failure: as it
 * is when the release succeeded, together with the error of the release when that failed too, and
 * as a {@link PendingRelease} when the release is asynchronous.
 */
export function releaseAndRethrow(release: (() => unknown) | undefined, error: unknown): never {
  if (release === undefined) {
    throw error;
  }
  if (thrownIs(error, PendingRelease)) {
    // an inner release is still running: this one waits for it
    throw error.andThen(release);
  }
  let released: unknown;
  try {
    released = release();
  } catch (releaseError) {
    throw withReleaseFailures(error, [releaseError]);
  }
  if (isPromiseLike(released)) {
    throw new PendingRelease(error, Promise.resolve(released).then(() => [], (releaseError: unknown) => [releaseError]));
  }
  throw error;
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
    /**
     * Acquires the value. The caller owns the result and calls its `release` exactly once. This is
     * what the executors call; {@link use} is the safe way to use a lifecycle directly. A failure
     * after a partial acquisition can arrive as a {@link PendingRelease}.
     */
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
   * whatever the function does. If the function and the release both fail, an `AggregateError`
   * with both is thrown.
   */
  async use<R>(fn: (value: T) => R): Promise<Awaited<R>> {
    try {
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
    } catch (error) {
      throw thrownIs(error, PendingRelease) ? await error.outcome() : error;
    }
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
        return isPromiseLike(inner) ? Promise.resolve(inner).then(combine, error => releaseAndRethrow(outer.release, error)) : combine(inner);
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
      return isPromiseLike(released) ? Promise.resolve(released).then(finish, error => { note(error); finish(); }) : finish();
    };
    let released: unknown;
    try {
      released = first();
    } catch (error) {
      note(error);
      return runSecond();
    }
    return isPromiseLike(released) ? Promise.resolve(released).then(runSecond, error => { note(error); return runSecond(); }) : runSecond();
  };
}
