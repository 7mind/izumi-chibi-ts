import type { Activation } from './axis.js';
import type { Binding } from './binding.js';
import type { DIKey } from './key.js';
import { formatOrigin, type Origin } from './origin.js';

/** The base of every error that the library throws on its own account. */
export class DistageError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = new.target.name;
  }
}

/** Says what a value is, for a message about an argument that is not what was expected. */
export function describeArgument(value: unknown): string {
  if (value === null || value === undefined) {
    return String(value);
  }
  if (typeof value === 'string') {
    return JSON.stringify(value);
  }
  if (typeof value === 'object') {
    return Array.isArray(value) ? 'a list' : 'an object';
  }
  return `a ${typeof value}`;
}

export interface DefinitionProblem {
  readonly message: string;
  /** Where the faulty definition was written, when that is known. */
  readonly origin: Origin | undefined;
}

/** Mistakes in definitions: they are found without planning anything. */
export class DefinitionError extends DistageError {
  constructor(readonly problems: readonly DefinitionProblem[]) {
    super(
      problems.length === 1
        ? `distage: ${DefinitionError.describe(problems[0] as DefinitionProblem)}`
        : `distage: ${problems.length} mistakes in definitions:\n${problems.map(problem => `  - ${DefinitionError.describe(problem)}`).join('\n')}`,
    );
  }

  private static describe(problem: DefinitionProblem): string {
    return problem.origin === undefined ? problem.message : `${problem.message} (at ${formatOrigin(problem.origin)})`;
  }
}

export type PlanningIssueKind =
  /** a key that the roots need has no binding under the activation */
  | 'missing-binding'
  /** several bindings of a key remain and none is more specific than all the others */
  | 'conflicting-bindings'
  /** a set element or a modification is tagged with an axis that the activation leaves open */
  | 'unset-axis'
  /** a modification applies and the key has no binding to modify */
  | 'modification-without-binding'
  /** the keys depend on each other in a circle */
  | 'dependency-cycle';

/** One defect of a module under an activation. */
export interface PlanningIssue {
  readonly kind: PlanningIssueKind;
  /** The key at fault; for a cycle, a key of the cycle. */
  readonly key: DIKey<unknown>;
  /** The keys from a root to the key at fault, both included. */
  readonly path: readonly DIKey<unknown>[];
  /**
   * The definitions involved: for a missing binding those that ask for the key, for a conflict the
   * candidates, for an unset axis the element or modification, for a cycle the bindings that form it.
   */
  readonly bindings: readonly Binding[];
  /** For an unset axis, its name. */
  readonly axis: string | undefined;
  /** For a cycle, its keys in order: each depends on the next, the last on the first. */
  readonly cycle: readonly DIKey<unknown>[];
}

const ISSUE_TITLES: Record<PlanningIssueKind, string> = {
  'missing-binding': 'missing binding',
  'conflicting-bindings': 'conflicting bindings',
  'unset-axis': 'unset axis',
  'modification-without-binding': 'modification without a binding',
  'dependency-cycle': 'dependency cycle',
};

const BINDING_ROLES: Record<PlanningIssueKind, string> = {
  'missing-binding': 'required by',
  'conflicting-bindings': 'candidate',
  'unset-axis': 'definition',
  'modification-without-binding': 'modification',
  'dependency-cycle': 'through',
};

/** Renders an issue over several lines, without a final newline. */
export function describeIssue(issue: PlanningIssue, indent: string): string {
  const lines: string[] = [];
  switch (issue.kind) {
    case 'unset-axis':
      lines.push(`${ISSUE_TITLES[issue.kind]}: ${issue.key} depends on the axis ${issue.axis}, which has no choice`);
      break;
    case 'dependency-cycle':
      lines.push(`${ISSUE_TITLES[issue.kind]}: ${[...issue.cycle, issue.cycle[0]].join(' -> ')}`);
      break;
    default:
      lines.push(`${ISSUE_TITLES[issue.kind]}: ${issue.key}`);
  }
  if (issue.path.length > 1) {
    lines.push(`${indent}path: ${issue.path.join(' -> ')}`);
  }
  for (const binding of issue.bindings) {
    lines.push(`${indent}${BINDING_ROLES[issue.kind]}: ${binding}`);
  }
  return lines.join('\n');
}

export function describeIssues(issues: readonly PlanningIssue[]): string {
  return issues.map((issue, i) => `  ${i + 1}. ${describeIssue(issue, '     ')}`).join('\n');
}

/** The roots cannot be planned under the activation. Lists every defect found. */
export class PlanningError extends DistageError {
  constructor(
    readonly activation: Activation,
    readonly roots: readonly DIKey<unknown>[],
    readonly issues: readonly PlanningIssue[],
  ) {
    super(`distage: cannot plan [${roots.join(', ')}] under ${activation}: ${issues.length} ${issues.length === 1 ? 'issue' : 'issues'}\n${describeIssues(issues)}`);
  }
}

export interface ProvisioningFailure {
  /** The key whose component could not be made. */
  readonly key: DIKey<unknown>;
  /** The binding whose provider failed; undefined when no provider was called. */
  readonly binding: Binding | undefined;
  readonly cause: unknown;
}

export interface ReleaseFailure {
  /** The key whose component could not be released. */
  readonly key: DIKey<unknown>;
  readonly cause: unknown;
}

/**
 * `value instanceof type` for a value that was thrown. A value that refuses the question, such as
 * a proxy that was revoked, is no instance: the question must not keep a release from running.
 */
export function thrownIs<T>(value: unknown, type: abstract new (...args: never) => T): value is T {
  try {
    return value instanceof type;
  } catch {
    return false;
  }
}

/** What is said of a thrown value that refuses every question, such as a proxy that was revoked. */
export const INDESCRIBABLE = 'a value that cannot be described';

/** Says what a thrown value is. It never throws, whatever the value: it is used while errors are made. */
export function describeCause(cause: unknown): string {
  try {
    return cause instanceof Error ? `${cause.name}: ${cause.message}` : String(cause);
  } catch {
    // an object without a usable conversion to a string, such as one without a prototype
    try {
      return Object.prototype.toString.call(cause);
    } catch {
      return INDESCRIBABLE;
    }
  }
}

/**
 * Executing a plan failed. Everything that had been acquired was released before this error was
 * thrown, and `cleanup` lists the releases that failed in turn. There is one exception: when the
 * synchronous executor meets a provider that returns a promise, it releases only when that promise
 * has settled, which is after this error was thrown; the message of the failure says so. `cause`
 * is the cause of the first failure.
 */
export class ProvisioningError extends DistageError {
  constructor(
    readonly failures: readonly ProvisioningFailure[],
    readonly cleanup: readonly ReleaseFailure[],
  ) {
    super(
      [
        `distage: cannot produce ${failures.map(failure => failure.key).join(', ')}:`,
        ...failures.map(failure => `  - ${failure.key}${failure.binding === undefined ? '' : ` <- ${failure.binding}`}: ${describeCause(failure.cause)}`),
        ...cleanup.map(failure => `  - while releasing ${failure.key}: ${describeCause(failure.cause)}`),
      ].join('\n'),
      { cause: failures[0]?.cause },
    );
  }
}

/** Releasing failed. Every release ran; `failures` lists the ones that failed. */
export class ReleaseError extends DistageError {
  constructor(
    readonly failures: readonly ReleaseFailure[],
    options?: ErrorOptions,
  ) {
    super(`distage: ${failures.length} of the releases failed:\n${failures.map(failure => `  - ${failure.key}: ${describeCause(failure.cause)}`).join('\n')}`, options);
  }
}

/** A locator was asked for a key it does not have, or was used after it was closed. */
export class LocatorError extends DistageError {}
