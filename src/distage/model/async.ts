/** Reports whether a value can be awaited. */
export function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return value !== null && (typeof value === 'object' || typeof value === 'function') && typeof (value as { then?: unknown }).then === 'function';
}

/**
 * Applies a function to a value now, or when it arrives. What can be awaited is awaited as `await`
 * does it, whatever its own `then` returns.
 */
export function mapMaybeAsync<A, B>(value: A | PromiseLike<A>, fn: (value: A) => B | PromiseLike<B>): B | PromiseLike<B> {
  return isPromiseLike(value) ? Promise.resolve(value).then(fn) : fn(value);
}
