/**
 * What the launcher itself uses of an abort signal. It is also what {@link LaunchSignal} is where
 * a program is compiled without a global `AbortSignal` type.
 */
export interface AbortSignalLike {
  /** Tells whether the launch was asked to end. */
  readonly aborted: boolean;
  /** Why the launch was asked to end; undefined while it was not. */
  readonly reason: unknown;
  addEventListener(type: 'abort', listener: () => void, options?: { readonly once?: boolean }): void;
  removeEventListener(type: 'abort', listener: () => void): void;
}

/**
 * The signal that is aborted when a launch is asked to end. In a program that is compiled with
 * the types of Node or with the DOM library this is the global `AbortSignal`: a role declares
 * `start(args: EntrypointArgs, signal: AbortSignal)` and passes the signal on to `fetch` and the
 * like. Where there is no such type it is {@link AbortSignalLike}.
 *
 * The package itself is compiled without either library, hence the indirection.
 */
export type LaunchSignal = typeof globalThis extends { AbortSignal: { prototype: infer S } } ? S : AbortSignalLike;

/** What the launcher uses of an `AbortController`. */
export interface AbortControllerLike {
  readonly signal: LaunchSignal;
  abort(reason?: unknown): void;
}

/**
 * A new `AbortController` of the environment, or undefined where there is none. `AbortController`
 * is not part of ECMAScript; every current runtime has it as a global.
 */
export function newAbortController(): AbortControllerLike | undefined {
  const AbortController = (globalThis as { readonly AbortController?: new () => AbortControllerLike }).AbortController;
  return AbortController === undefined ? undefined : new AbortController();
}
