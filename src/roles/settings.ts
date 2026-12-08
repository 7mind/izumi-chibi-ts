import { DistageError } from '../distage/index.js';
import { type LaunchSignal, newAbortController } from './signal.js';

/** How one launch runs. Nothing of it is read from the process. */
export interface RunOptions {
  /**
   * Aborted to ask the launch to end: the services are stopped and everything is released. The
   * roles receive this signal. Without it nothing but the application itself ends a launch that
   * has services.
   */
  readonly signal?: LaunchSignal;
  /** Receives what the roles print, as it is to be written. Without it that is discarded. */
  readonly output?: (text: string) => void;
  /** Tells that the output is shown where ANSI colours work; `:help` then highlights names. */
  readonly colors?: boolean;
  /**
   * Receives the log of the launcher, a line with its end per call. Without it the log is
   * discarded. What it throws, or the rejection of a promise it returns, is a failure of the
   * launch that is reported at its end and changes nothing else.
   */
  readonly log?: (text: string) => void;
  /** Tells the time of a log record. Without it the time is that of the system. */
  readonly clock?: () => Date;
  /**
   * Stops the services as soon as all of them have started, without waiting for a request to
   * end. It is for tests of the startup and the shutdown.
   */
  readonly exitImmediately?: boolean;
}

/** The options of a launch with what their absence means. */
export interface RunSettings {
  readonly signal: LaunchSignal;
  readonly output: (text: string) => void;
  readonly colors: boolean;
  readonly log: (text: string) => void;
  readonly clock: () => Date;
  readonly exitImmediately: boolean;
}

const DISCARD = (): void => undefined;
const SYSTEM_CLOCK = (): Date => new Date();

function isSignal(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const { aborted, addEventListener, removeEventListener } = value as { readonly [K in 'aborted' | 'addEventListener' | 'removeEventListener']?: unknown };
  return typeof aborted === 'boolean' && typeof addEventListener === 'function' && typeof removeEventListener === 'function';
}

/**
 * The mistakes in what `run` was called with, each as a sentence. The compiler finds them in a
 * program with types; this is for one without, where a wrong option would otherwise fail in the
 * middle of a launch and look like the failure of a role.
 */
function callProblems(commandLine: unknown, options: unknown): string[] {
  const problems: string[] = [];
  if (!(Array.isArray(commandLine) && commandLine.every(argument => typeof argument === 'string'))) {
    problems.push('the command line is a list of arguments, without the name of the program');
  }
  if (options === undefined) {
    return problems;
  }
  if (typeof options !== 'object' || options === null) {
    return [...problems, 'the options are an object such as { signal, output, log }'];
  }
  const { signal, output, colors, log, clock, exitImmediately } = options as { readonly [K in keyof RunOptions]?: unknown };
  if (signal !== undefined && !isSignal(signal)) {
    problems.push('`signal` is not an AbortSignal');
  }
  for (const [name, value] of [['output', output], ['log', log], ['clock', clock]] as const) {
    if (value !== undefined && typeof value !== 'function') {
      problems.push(`\`${name}\` is not a function`);
    }
  }
  for (const [name, value] of [['colors', colors], ['exitImmediately', exitImmediately]] as const) {
    if (value !== undefined && typeof value !== 'boolean') {
      problems.push(`\`${name}\` is not a boolean`);
    }
  }
  return problems;
}

/**
 * What a launch runs with: the options of `run`, each with what its absence means. Throws a
 * `DistageError` when `run` was not called as it is declared, and when it was given no signal in
 * an environment that has no `AbortController` to make one of: the roles of a launch are given a
 * signal in any case, and it is one that nobody aborts then.
 */
export function runSettings(commandLine: readonly string[], options: RunOptions | undefined): RunSettings {
  const problems = callProblems(commandLine, options);
  if (problems.length > 0) {
    throw new DistageError(`roles: run was not called as it is declared: ${problems.join('; ')}`);
  }
  let signal = options?.signal;
  if (signal === undefined) {
    const controller = newAbortController();
    if (controller === undefined) {
      throw new DistageError('roles: run was given no signal, and this environment has no AbortController to make one that is never aborted: pass `signal` in the options of run');
    }
    signal = controller.signal;
  }
  return {
    signal,
    output: options?.output ?? DISCARD,
    colors: options?.colors === true,
    log: options?.log ?? DISCARD,
    clock: options?.clock ?? SYSTEM_CLOCK,
    exitImmediately: options?.exitImmediately === true,
  };
}
