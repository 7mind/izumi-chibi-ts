import { ArgDef, type EntrypointArgs, ParserDef, type UsageError } from '../cli/index.js';
import { type Axis, DefinitionError, type DefinitionProblem } from '../distage/index.js';
import type { RoleAppDefinition } from './definition.js';
import { type DeclaredRoles, type RoleBinding, RolesInfo, declaredRoles, roleList } from './info.js';
import { LOG_FORMATS, LOG_LEVELS } from './logger.js';
import { roleSchema } from './role.js';

/** The option of the launcher that sets the level of the log. */
export const LOG_LEVEL_OPTION = new ArgDef('log-level-root', 'll', 'root log level', true, `{${LOG_LEVELS.join('|')}}`);

/** The option of the launcher that sets the format of the log. */
export const LOG_FORMAT_OPTION = new ArgDef('log-format', 'lf', 'log format', true, `{${LOG_FORMATS.join('|')}}`);

/** The option of the launcher that selects a choice on an axis of the application; it may be given several times. */
export const USE_OPTION = new ArgDef('use', 'u', 'activate a choice on functionality axis', true, '<axis>:<choice>');

/** The options of the launcher in the order in which the help lists them. */
const LAUNCHER_OPTIONS: readonly ArgDef[] = Object.freeze([LOG_LEVEL_OPTION, LOG_FORMAT_OPTION, USE_OPTION]);

/** What an application declares, read from its definition: the same for every launch and every check. */
export interface Declared {
  readonly roles: DeclaredRoles;
  /** The options of the launcher followed by those of the application. */
  readonly options: ParserDef;
  /** The axes of the application. */
  readonly axes: readonly Axis[];
}

/** What a check of arguments found, each finding with the part of the command line it is about. */
export function usageProblems(error: UsageError | undefined, where: string): string[] {
  return error === undefined ? [] : error.problems.map(problem => `${where}: ${problem}`);
}

/** What the arguments of a role have that the role does not declare. */
export function roleUsageProblems(role: RoleBinding, args: EntrypointArgs, where: string): string[] {
  const schema = roleSchema(role.descriptor);
  return usageProblems(schema.parser.check(args, schema.freeArgsAllowed), where);
}

/** The options of the launcher followed by those of the application, declared anew: a name that both have is a mistake of the result. */
function allOptions(application: ParserDef | undefined): ParserDef {
  const all = new ParserDef();
  for (const option of [...LAUNCHER_OPTIONS, ...(application === undefined ? [] : application.enumerate())]) {
    if (option.takesValue) {
      all.arg(option.long, option.short, option.doc, option.valueDoc);
    } else {
      all.flag(option.long, option.short, option.doc);
    }
  }
  return all;
}

/**
 * Reads what an application declares. Throws a `DefinitionError` that lists every mistake in the
 * declarations: axes of one name that disagree, in the module or between it and the default
 * activation, roles that are declared wrongly or share a name or a component, options that are
 * declared wrongly, and required roles that the application does not have or that are given
 * arguments which they do not take.
 */
export function readDeclared(definition: RoleAppDefinition): Declared {
  const { module } = definition;
  const problems: DefinitionProblem[] = [];
  try {
    module.validate();
  } catch (error) {
    if (!(error instanceof DefinitionError)) {
      throw error;
    }
    problems.push(...error.problems);
  }
  const roles = declaredRoles(module);
  problems.push(...roles.problems);

  const options = allOptions(definition.options);
  const mistakes = options.error();
  if (mistakes !== undefined) {
    problems.push(...mistakes.problems.map(problem => ({ message: `the options of the application are declared wrongly: ${problem}`, origin: undefined })));
  }

  // the default activation declares axes as the definitions of the module do, and must agree with them
  const axes: Axis[] = [...module.axes()];
  for (const { axis } of definition.defaultActivation?.points ?? []) {
    const declaredAxis = axes.find(candidate => candidate.name === axis.name);
    if (declaredAxis === undefined) {
      axes.push(axis);
    } else if (declaredAxis.choices.length !== axis.choices.length || !axis.choices.every(choice => declaredAxis.choices.includes(choice))) {
      problems.push({ message: `the axis ${axis.name} is declared with the choices [${declaredAxis.choices.join(', ')}] and with [${axis.choices.join(', ')}], by the default activation`, origin: undefined });
    }
  }

  const available = new RolesInfo(roles.available, []);
  for (const required of definition.requiredRoles ?? []) {
    const role = available.find(required.role);
    const mistakesOfRole = role === undefined
      ? [`the required role :${required.role} is not a role of the application\n\n${roleList(roles.available)}`]
      : roleUsageProblems(role, required.roleParameters, `the arguments of the required role :${role.id}`);
    problems.push(...mistakesOfRole.map(message => ({ message, origin: undefined })));
  }
  if (problems.length > 0) {
    throw new DefinitionError(problems);
  }
  return { roles, options, axes };
}
