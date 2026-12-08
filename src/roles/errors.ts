import { DistageError } from '../distage/index.js';

/** Separates what follows a problem in a message: the roles there are, the format of a command line. */
const PARAGRAPH_BREAK = '\n\n';

/** How far the lines of a numbered list are indented, and how far the lines that continue an entry. */
const LIST_INDENT = '  ';
const CONTINUATION_INDENT = '     ';

/** What is said of a thrown value that refuses every question, such as a proxy that was revoked. */
const INDESCRIBABLE = 'a value that cannot be described';

/**
 * Describes a value that was thrown, or that a promise was rejected with. It never throws itself,
 * whatever the value: it is used while the failures of a launch are collected.
 */
export function describeCause(cause: unknown): string {
  try {
    // the message of an error of this library is a sentence of its own; the name of its class adds nothing
    return cause instanceof DistageError ? cause.message : String(cause);
  } catch {
    // an object without a usable conversion to a string, such as one without a prototype
    try {
      return Object.prototype.toString.call(cause);
    } catch {
      return INDESCRIBABLE;
    }
  }
}

/** Numbers the entries of a list; the lines that continue an entry are aligned under its text. */
function numbered(entries: readonly string[]): string {
  return entries.map((entry, i) => `${LIST_INDENT}${i + 1}. ${entry.replaceAll('\n', `\n${CONTINUATION_INDENT}`)}`).join('\n');
}

/**
 * A command line that the launcher refuses. Nothing was planned or constructed. The error lists
 * every reason, not the first one only, followed by what helps to correct the command line.
 */
export class CommandLineError extends DistageError {
  /** Every reason for which the command line is refused, in the order in which the launcher looks: roles that are named twice, the arguments before the first role, the log, the choices of `-u`, the roles that are named, the arguments of each role. */
  readonly problems: readonly string[];
  /** What helps to correct the command line: the roles of the application, the format of a command line. */
  readonly hints: readonly string[];

  constructor(problems: readonly string[], hints: readonly string[]) {
    if (problems.length === 0) {
      throw new DistageError('roles: internal error: a command line was refused without a reason');
    }
    const reasons = problems.length === 1 ? (problems[0] as string) : `the command line has ${problems.length} problems:\n${numbered(problems)}`;
    super([reasons, ...hints].join(PARAGRAPH_BREAK));
    this.problems = Object.freeze([...problems]);
    this.hints = Object.freeze([...hints]);
  }
}

/** The part of a launch in which something failed. */
export type LaunchPhase =
  /** the launch was asked to end before its tasks were done */
  | 'interrupt'
  /** `start` of a task */
  | 'task'
  /** `start` of a service */
  | 'start'
  /** the function that stops a service */
  | 'stop'
  /** the releases of the components */
  | 'release'
  /** a component asked for the end of the application and gave a cause */
  | 'shutdown'
  /** the log of the launch could not be written */
  | 'log';

/** One thing that failed in a launch. */
export type LaunchFailure =
  /**
   * The signal of the launch was aborted before the task `role` was started, or, without a role,
   * before the components were constructed. `cause` is the reason of the signal.
   */
  | { readonly phase: 'interrupt'; readonly role: string | undefined; readonly cause: unknown }
  /** `start` of the task or of the service `role`, or the function that stops the service, threw or was rejected with `cause`. */
  | { readonly phase: 'task' | 'start' | 'stop'; readonly role: string; readonly cause: unknown }
  /**
   * `release`: closing the locator failed; `cause` is the `ReleaseError` of the core, which lists
   * the releases. `shutdown`: `cause` is what a component gave to `ShutdownInitiator.initiate`.
   * `log`: `cause` is what the function that receives the log, the clock or the logger of the
   * application threw; only the first such failure of a launch is listed.
   */
  | { readonly phase: 'release' | 'shutdown' | 'log'; readonly role: undefined; readonly cause: unknown };

function describeFailure(failure: LaunchFailure): string {
  const cause = describeCause(failure.cause);
  switch (failure.phase) {
    case 'interrupt':
      return failure.role === undefined ? `interrupted before the components were constructed: ${cause}` : `interrupted before the task :${failure.role}: ${cause}`;
    case 'task':
      return `the task :${failure.role} failed: ${cause}`;
    case 'start':
      return `the service :${failure.role} failed to start: ${cause}`;
    case 'stop':
      return `the service :${failure.role} failed to stop: ${cause}`;
    case 'release':
      // a ReleaseError says by itself what it is
      return cause;
    case 'shutdown':
      return `shutdown initiated by the application: ${cause}`;
    case 'log':
      return `the log of the launch could not be written: ${cause}`;
  }
}

/**
 * What failed in a launch after its command line was accepted and its components were
 * constructed: a task, the start or the stop of a service, a release, a request to end that came
 * too early or with a cause, or the log. Everything that was started before the failure has been
 * stopped and released when this error is thrown. One launch has one error; `failures` lists
 * everything that failed, in the order in which it happened, and `cause` is the cause of the first
 * failure.
 *
 * Planning and provisioning errors are not wrapped: they are the `PlanningError` and the
 * `ProvisioningError` of the core.
 */
export class LaunchError extends DistageError {
  readonly failures: readonly LaunchFailure[];

  constructor(failures: readonly LaunchFailure[]) {
    const [first] = failures;
    if (first === undefined) {
      throw new DistageError('roles: internal error: a launch failed without a failure');
    }
    const lines = failures.map(describeFailure);
    super(lines.length === 1 ? (lines[0] as string) : `${lines.length} failures:\n${numbered(lines)}`, { cause: first.cause });
    this.failures = Object.freeze([...failures]);
  }
}
