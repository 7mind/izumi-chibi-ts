import { DIKey } from '../distage/index.js';

/** Ends the application from the inside. The launcher provides it as a component. */
export interface ShutdownInitiator {
  /**
   * Asks the application to stop: the launcher stops waiting, stops the services and releases
   * everything, as it does when its signal is aborted. With a cause other than `undefined` the
   * launch fails with it. Only the first call counts; the call does not wait.
   *
   * The function does not use `this`: it can be passed on as a callback.
   */
  readonly initiate: (cause?: unknown) => void;
}

/** The key of the {@link ShutdownInitiator}. */
export const ShutdownInitiator: DIKey<ShutdownInitiator> = DIKey.token<ShutdownInitiator>('ShutdownInitiator');

/** The request to end one launch, as the launcher sees it. */
export interface Shutdown {
  /** What the application gets. */
  readonly initiator: ShutdownInitiator;
  /** Tells whether the end was asked for. */
  initiated(): boolean;
  /**
   * Calls the function once when the end is asked for; never when it was asked for already.
   * Returns the function that withdraws the request.
   */
  onInitiated(listener: () => void): () => void;
}

/**
 * The shutdown of one launch. Its state belongs to that launch and to nothing else. `onCause`
 * receives the cause of the first call when it has one, at the moment of the call: whenever that
 * is, the cause is a failure of the launch from then on.
 */
export function newShutdown(onCause: (cause: unknown) => void): Shutdown {
  let requested = false;
  const listeners = new Set<() => void>();
  return {
    initiator: Object.freeze({
      initiate: (cause?: unknown): void => {
        if (requested) {
          return;
        }
        requested = true;
        if (cause !== undefined) {
          onCause(cause);
        }
        const waiting = [...listeners];
        listeners.clear();
        waiting.forEach(listener => listener());
      },
    }),
    initiated: () => requested,
    onInitiated: listener => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
