import type { ArgDef } from './schema.js';

/** An option without a value. */
export interface RawFlag {
  /** What followed the dashes: both `-v` and `--v` give the name `v`. */
  readonly name: string;
}

/** An option with a value. */
export interface RawValue {
  /** What followed the dashes: both `--port=80` and `-port 80` give the name `port`. */
  readonly name: string;
  /** What followed the first `=`, or the argument after the option. */
  readonly value: string;
}

/** The arguments of the application or of one role. */
export interface EntrypointArgs {
  /** The arguments as they were given. */
  readonly raw: readonly string[];
  /** The options without a value, in order; a flag given twice is listed twice. */
  readonly flags: readonly RawFlag[];
  /** The options with a value, in order. */
  readonly values: readonly RawValue[];
  /** The arguments that are not options. */
  readonly freeArgs: readonly string[];
}

/** The arguments of one role. */
export interface RoleArgs {
  /** The name of the role, without the colon. */
  readonly role: string;
  /** What followed the name of the role, up to the next role. */
  readonly roleParameters: EntrypointArgs;
}

/**
 * A parsed command line: the arguments of the application and those of each role, in the order of
 * the command line.
 */
export interface RoleAppArgs {
  /** What preceded the first role. */
  readonly globalParameters: EntrypointArgs;
  readonly roles: readonly RoleArgs[];
}

/** The arguments of an application or of a role that was given none. */
export const EMPTY_ARGS: EntrypointArgs = Object.freeze({
  raw: Object.freeze([]),
  flags: Object.freeze([]),
  values: Object.freeze([]),
  freeArgs: Object.freeze([]),
});

/** The first value of the option, or undefined when it was given none. */
export function findValue(args: EntrypointArgs, parameter: ArgDef): RawValue | undefined {
  return args.values.find(value => parameter.matches(value.name));
}

/** Every value of the option, in order. */
export function findValues(args: EntrypointArgs, parameter: ArgDef): readonly RawValue[] {
  return args.values.filter(value => parameter.matches(value.name));
}

/** Tells whether the option was given as a flag. */
export function hasFlag(args: EntrypointArgs, parameter: ArgDef): boolean {
  return args.flags.some(flag => parameter.matches(flag.name));
}
