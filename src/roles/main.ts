import { DistageError } from '../distage/index.js';
import type { RoleApp } from './launcher.js';
import { newAbortController } from './signal.js';

/** The signals of a process that ask a role application to end. */
export const HOST_SIGNALS = Object.freeze(['SIGINT', 'SIGTERM'] as const);

/** A signal of a process that asks a role application to end. */
export type HostSignal = (typeof HOST_SIGNALS)[number];

/**
 * For how long after the first signal another one counts as the same request, in milliseconds.
 * One request often arrives as several signals: a terminal sends Ctrl-C to every process of the
 * foreground group, and a parent such as npm passes it on once more.
 */
export const SIGNAL_REPETITION_MS = 500;

const MILLISECONDS_PER_SECOND = 1000;

/** What {@link runMain} uses of the standard output and of the standard error of a process. */
export interface HostStream {
  /** Writes the text; calls `done` when the text has left the process, or cannot leave it any more. */
  write(text: string, done?: () => void): unknown;
  /** Tells that the stream is a terminal. */
  readonly isTTY?: boolean;
}

/**
 * What {@link runMain} uses of the `process` object of Node. The package is compiled without the
 * types of Node, so it says here what it needs; the `process` of Node, Bun and Deno fits.
 */
export interface HostProcess {
  /** The command line: the runtime, the program, and then the arguments of the application. */
  readonly argv: readonly string[];
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly stdout: HostStream;
  readonly stderr: HostStream;
  on(signal: HostSignal, listener: () => void): unknown;
  off(signal: HostSignal, listener: () => void): unknown;
  /** Ends the process with the status. */
  exit(status: number): unknown;
  /** For how long the process has run, in seconds, on a clock that only goes forward. */
  uptime(): number;
}

/** How many elements of `argv` precede the arguments of the application: the runtime and the program. */
const ARGV_PREFIX = 2;

const EXIT_SUCCESS = 0;
const EXIT_FAILURE = 1;

/** The status of a process that a signal ended, as shells have it: 128 plus the number of the signal. */
const EXIT_BY_SIGNAL: Readonly<Record<HostSignal, number>> = Object.freeze({ SIGINT: 130, SIGTERM: 143 });

/** The name by which the reason of an abort is recognised, as in the errors of `fetch`. */
const ABORT_ERROR_NAME = 'AbortError';

/** The value of `TERM` that names a terminal without colours. */
const DUMB_TERMINAL = 'dumb';

/** Ends the line of the error that is printed when a launch failed. */
const LINE_END = '\n';

/** The longest delay that a timer takes, in milliseconds: a little under 25 days. */
const LONGEST_TIMER_DELAY_MS = 2 ** 31 - 1;

/** What {@link runMain} uses of the timers of the environment. */
interface HostTimers {
  readonly setInterval?: (callback: () => void, delay: number) => unknown;
  readonly clearInterval?: (timer: unknown) => void;
}

/**
 * Keeps the process alive until the returned function is called. A process of Node ends when
 * nothing is left that could wake it up, and neither a promise that waits nor a listener for a
 * signal counts as such; a timer does. Without this, a launch whose services hold nothing of the
 * kind would end while it waits for the request to end.
 */
function keepAlive(): () => void {
  const { setInterval, clearInterval } = globalThis as HostTimers;
  if (setInterval === undefined || clearInterval === undefined) {
    throw new DistageError('roles: runMain needs setInterval and clearInterval to keep the process alive while the launch runs, and this environment has none');
  }
  const timer = setInterval(() => undefined, LONGEST_TIMER_DELAY_MS);
  return () => clearInterval(timer);
}

function hostProcess(): HostProcess {
  const host = (globalThis as { readonly process?: HostProcess }).process;
  if (host === undefined) {
    throw new DistageError('roles: runMain needs the process object of Node, and this environment has none: launch the application with run, which takes the command line, the signal and the output as arguments');
  }
  return host;
}

/** Colours are for a terminal that can show them and a user who has not asked to be spared. */
function showsColors(host: HostProcess): boolean {
  const { NO_COLOR: noColor, TERM: terminal } = host.env;
  return host.stdout.isTTY === true && (noColor === undefined || noColor === '') && terminal !== DUMB_TERMINAL;
}

/** What is printed of an error: the message of an error of this library, which is written for whoever launched the program; of anything else, all there is. */
function report(error: unknown): string {
  if (error instanceof DistageError) {
    return error.message;
  }
  return error instanceof Error && error.stack !== undefined ? error.stack : String(error);
}

/** Resolves when what was written to the stream has left the process. */
function flushed(stream: HostStream): Promise<void> {
  return new Promise(resolve => {
    stream.write('', resolve);
  });
}

/** The reason with which the signal of the launch is aborted when the process receives a signal. */
function interruption(signal: HostSignal): Error {
  return Object.assign(new Error(`the process received ${signal}`), { name: ABORT_ERROR_NAME });
}

/**
 * Runs a role application as a program: {@link RoleApp.run} with the command line of the process.
 *
 *     await runMain(app);
 *
 * SIGINT and SIGTERM abort the signal of the launch, so the services are stopped and everything
 * is released. A signal that follows the first within {@link SIGNAL_REPETITION_MS} repeats that
 * request and is ignored; a later one ends the process at once, with the status 130 for SIGINT
 * and 143 for SIGTERM. What the roles print goes to the standard output and the log of the launcher to the
 * standard error. The process stays alive while the launch runs, whatever its roles hold. When
 * the launch is over and what was written has left the process, the process exits with status 0,
 * or with status 1 after the error was printed to the standard error.
 *
 * This function is the only part of the package that uses the process. `host` stands in for it
 * in a test; without it the global `process` is used, and where there is none the promise is
 * rejected with a `DistageError`.
 */
export async function runMain(app: RoleApp, host?: HostProcess): Promise<void> {
  await runIn(app, host ?? hostProcess());
}

async function runIn(app: RoleApp, host: HostProcess): Promise<void> {
  const controller = newAbortController();
  if (controller === undefined) {
    throw new DistageError('roles: runMain needs an AbortController to turn the signals of the process into the end of the launch, and this environment has none');
  }
  // asked for here and not at the first signal: a listener of a signal has nobody to report a failure to
  if (typeof host.uptime !== 'function') {
    throw new DistageError('roles: runMain needs the uptime of the process to tell a repeated signal from a later one, and this process has none');
  }
  const unlisten = (): void => {
    for (const [signal, listener] of listeners) {
      host.off(signal, listener);
    }
  };
  /** The uptime of the process at the first signal, in seconds. */
  let askedAt: number | undefined;
  const listeners = HOST_SIGNALS.map(signal => [signal, (): void => {
    if (askedAt === undefined) {
      askedAt = host.uptime();
      controller.abort(interruption(signal));
      return;
    }
    if ((host.uptime() - askedAt) * MILLISECONDS_PER_SECOND < SIGNAL_REPETITION_MS) {
      // the same request once more: see SIGNAL_REPETITION_MS
      return;
    }
    // A later signal ends the process at once. Its default effect cannot be left to do that:
    // the first process of a container ignores a signal that nobody handles.
    host.exit(EXIT_BY_SIGNAL[signal]);
  }] as const);
  const release = keepAlive();

  let status = EXIT_SUCCESS;
  try {
    for (const [signal, listener] of listeners) {
      host.on(signal, listener);
    }
    await app.run(host.argv.slice(ARGV_PREFIX), {
      signal: controller.signal,
      output: text => {
        host.stdout.write(text);
      },
      log: text => {
        host.stderr.write(text);
      },
      colors: showsColors(host),
    });
  } catch (error) {
    host.stderr.write(`${report(error)}${LINE_END}`);
    status = EXIT_FAILURE;
  } finally {
    unlisten();
    release();
  }
  await flushed(host.stdout);
  await flushed(host.stderr);
  host.exit(status);
}
