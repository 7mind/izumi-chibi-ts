import type { EntrypointArgs, RawFlag, RawValue, RoleAppArgs, RoleArgs } from './args.js';
import { LONG_PREFIX, OPTIONS_END, ROLE_PREFIX, SHORT_PREFIX, VALUE_SEPARATOR } from './syntax.js';

/** Reports roles that are named more than once on a command line. */
export class DuplicatedRolesError extends Error {
  constructor(
    /** The names in question, sorted. */
    readonly roles: readonly string[],
  ) {
    super(`duplicated roles: ${roles.join(', ')}`);
    this.name = 'DuplicatedRolesError';
  }
}

/**
 * The outcome of {@link parse}. The arguments are parsed in either case: a command line that is
 * refused comes with them and with the reason.
 */
export type ParseResult =
  /** Every role is named once. */
  | { readonly ok: true; readonly args: RoleAppArgs }
  /** Some role is named more than once. */
  | { readonly ok: false; readonly args: RoleAppArgs; readonly error: DuplicatedRolesError };

/** Describes the format of a command line, for messages about a malformed one. */
export const EXAMPLE: string = [
  'General commandline format:',
  '',
  '  [OPTION...] [ROLE...]',
  '',
  '    OPTION is one of the following:',
  '',
  '      --flag-name',
  '      --value-name=value',
  '      -flag',
  '      -shortname value',
  '',
  '    ROLE is :role-name [OPTION...] [--] [<role-argument>...]',
  '',
  'Example:',
  '',
  '  -with-flag --option=value :my-role',
  '  -with-flag --option=value :my-role --role-config=myconfig.json :other-role',
  '  -with-flag --option=value :first-role --role-config=myconfig.json -- --role-option=value role args here \\',
  '    :convert -- input.txt output.jpg',
  '',
  "Try ':help' to get application specific help",
].join('\n');

/**
 * Splits a command line (without the program name) into the arguments of the application and of
 * each role. The only failure is a {@link DuplicatedRolesError}.
 */
export function parse(args: readonly string[]): ParseResult {
  const { primary, modalities } = splitModalities(args);
  const parsed: RoleAppArgs = {
    globalParameters: parseSubArgs(primary),
    roles: modalities.map((modality): RoleArgs => ({ role: modality.id, roleParameters: parseSubArgs(modality.args) })),
  };
  const duplicated = duplicatedRoles(parsed.roles);
  if (duplicated.length > 0) {
    return { ok: false, args: parsed, error: new DuplicatedRolesError(duplicated) };
  }
  return { ok: true, args: parsed };
}

/** The names that more than one role has, sorted. */
function duplicatedRoles(roles: readonly RoleArgs[]): string[] {
  const seen = new Set<string>();
  const repeated = new Set<string>();
  for (const { role } of roles) {
    if (seen.has(role)) {
      repeated.add(role);
    }
    seen.add(role);
  }
  return [...repeated].sort();
}

/** The section of one role: its name and the arguments up to the next role. */
interface Modality {
  readonly id: string;
  readonly args: string[];
}

/** Recognises the argument that starts a role and returns the name of the role. */
function roleId(arg: string): string | undefined {
  if (arg.startsWith(ROLE_PREFIX) && arg.length > ROLE_PREFIX.length) {
    return arg.slice(ROLE_PREFIX.length);
  }
  return undefined;
}

/** Cuts the command line at the arguments that start a role. */
function splitModalities(args: readonly string[]): { readonly primary: string[]; readonly modalities: Modality[] } {
  const primary: string[] = [];
  const modalities: Modality[] = [];
  let section = primary;
  for (const arg of args) {
    const id = roleId(arg);
    if (id === undefined) {
      section.push(arg);
    } else {
      section = [];
      modalities.push({ id, args: section });
    }
  }
  return { primary, modalities };
}

type Classified =
  | { readonly kind: 'free'; readonly value: string }
  | { readonly kind: 'flag'; readonly name: string }
  | { readonly kind: 'value'; readonly name: string; readonly value: string }
  | { readonly kind: 'separator' };

/** Tells what one argument is by its shape alone. */
function classify(arg: string): Classified {
  if (arg === OPTIONS_END) {
    return { kind: 'separator' };
  }
  if (arg.startsWith(LONG_PREFIX)) {
    const body = arg.slice(LONG_PREFIX.length);
    const separator = body.indexOf(VALUE_SEPARATOR);
    if (separator < 0) {
      return { kind: 'flag', name: body };
    }
    return { kind: 'value', name: body.slice(0, separator), value: body.slice(separator + VALUE_SEPARATOR.length) };
  }
  if (arg.startsWith(SHORT_PREFIX)) {
    return { kind: 'flag', name: arg.slice(SHORT_PREFIX.length) };
  }
  return { kind: 'free', value: arg };
}

/** Parses the arguments of the application or of one role. */
function parseSubArgs(raw: readonly string[]): EntrypointArgs {
  const flags: RawFlag[] = [];
  const values: RawValue[] = [];
  const freeArgs: string[] = [];
  // a flag that the next argument may turn into a value
  let open: RawFlag | undefined;
  let optionsEnded = false;
  const closeFlag = (): void => {
    if (open !== undefined) {
      flags.push(open);
      open = undefined;
    }
  };
  for (const arg of raw) {
    if (optionsEnded) {
      freeArgs.push(arg);
      continue;
    }
    const classified = classify(arg);
    switch (classified.kind) {
      case 'free':
        if (open === undefined) {
          freeArgs.push(classified.value);
        } else {
          values.push({ name: open.name, value: classified.value });
          open = undefined;
        }
        break;
      case 'value':
        closeFlag();
        values.push({ name: classified.name, value: classified.value });
        break;
      case 'flag':
        closeFlag();
        open = { name: classified.name };
        break;
      case 'separator':
        closeFlag();
        optionsEnded = true;
        break;
      default: {
        const unhandled: never = classified;
        throw new Error(`cli: internal error: an argument was classified as ${JSON.stringify(unhandled)}`);
      }
    }
  }
  closeFlag();
  return { raw, flags, values, freeArgs };
}
