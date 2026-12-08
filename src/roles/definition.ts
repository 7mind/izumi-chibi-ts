import { type EntrypointArgs, ParserDef, type RoleArgs } from '../cli/index.js';
import { Activation, ModuleDef } from '../distage/index.js';

/** What an application says about itself to the launcher. */
export interface RoleAppDefinition {
  /** The name of the application, for the log and the help. */
  readonly name?: string;
  /** The version of the application, for the log and the help. */
  readonly version?: string;
  /** The components and the roles of the application. */
  readonly module: ModuleDef;
  /**
   * The choices on the axes that the command line leaves open. A choice given with `-u` replaces
   * the default on its axis.
   */
  readonly defaultActivation?: Activation;
  /**
   * Roles that every launch runs, after those of the command line. A role that the command line
   * names as well is launched once, with the arguments from there.
   */
  readonly requiredRoles?: readonly RoleArgs[];
  /**
   * Further options of the application itself. They precede the first role on the command line,
   * and components read them from the parsed command line, `RoleAppArgs`.
   */
  readonly options?: ParserDef;
}

function isNamed(value: unknown, withValue: boolean): boolean {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const { name, value: text } = value as { readonly name?: unknown; readonly value?: unknown };
  return typeof name === 'string' && (!withValue || typeof text === 'string');
}

function isEntrypointArgs(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const { raw, flags, values, freeArgs } = value as { readonly [K in keyof EntrypointArgs]?: unknown };
  const texts = (list: unknown): boolean => Array.isArray(list) && list.every(text => typeof text === 'string');
  return texts(raw) && texts(freeArgs) && Array.isArray(flags) && flags.every(flag => isNamed(flag, false)) && Array.isArray(values) && values.every(given => isNamed(given, true));
}

function isRoleArgs(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const { role, roleParameters } = value as { readonly role?: unknown; readonly roleParameters?: unknown };
  return typeof role === 'string' && isEntrypointArgs(roleParameters);
}

/** A copy of arguments that nothing can change. */
export function frozenArgs(args: EntrypointArgs): EntrypointArgs {
  return Object.freeze({
    raw: Object.freeze([...args.raw]),
    flags: Object.freeze(args.flags.map(({ name }) => Object.freeze({ name }))),
    values: Object.freeze(args.values.map(({ name, value }) => Object.freeze({ name, value }))),
    freeArgs: Object.freeze([...args.freeArgs]),
  });
}

/**
 * A copy of the arguments of a role that nothing can change: neither whoever gave the original,
 * nor a role that receives the copy in launch after launch.
 */
export function frozenRoleArgs({ role, roleParameters }: RoleArgs): RoleArgs {
  return Object.freeze({ role, roleParameters: frozenArgs(roleParameters) });
}

/**
 * The mistakes in the shape of a definition, each as a sentence. The compiler finds them in a
 * program with types; this is for one without.
 */
export function definitionProblems(definition: RoleAppDefinition): string[] {
  const problems: string[] = [];
  const { name, version, module, defaultActivation, requiredRoles, options } = definition as { readonly [K in keyof RoleAppDefinition]?: unknown };
  if (!(module instanceof ModuleDef)) {
    problems.push('a role application needs a module: `module` is not a ModuleDef');
  }
  if (name !== undefined && typeof name !== 'string') {
    problems.push('the name of a role application is a string');
  }
  if (version !== undefined && typeof version !== 'string') {
    problems.push('the version of a role application is a string');
  }
  if (defaultActivation !== undefined && !(defaultActivation instanceof Activation)) {
    problems.push('`defaultActivation` is not an Activation');
  }
  if (options !== undefined && !(options instanceof ParserDef)) {
    problems.push('`options` is not a ParserDef');
  }
  if (requiredRoles !== undefined && !(Array.isArray(requiredRoles) && requiredRoles.every(isRoleArgs))) {
    problems.push('`requiredRoles` is not a list of roles with their arguments, such as { role: "api", roleParameters: EMPTY_ARGS }: the arguments have the lists raw, flags, values and freeArgs');
  }
  return problems;
}
