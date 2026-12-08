import { type ArgDef, EXAMPLE, type EntrypointArgs, type RoleAppArgs, type RoleArgs, findValues, parse } from '../cli/index.js';
import type { AxisPoint } from '../distage/index.js';
import { parseChoices } from './activation.js';
import { HELP_ROLE } from './bundled.js';
import { type Declared, LOG_FORMAT_OPTION, LOG_LEVEL_OPTION, USE_OPTION, roleUsageProblems, usageProblems } from './declared.js';
import { frozenArgs, frozenRoleArgs } from './definition.js';
import { CommandLineError } from './errors.js';
import { type RoleBinding, RolesInfo, roleList } from './info.js';
import { LOG_FORMATS, LOG_LEVELS, type LogFormat, type LogLevel, parseLogFormat, parseLogLevel } from './logger.js';

const DEFAULT_LOG_LEVEL: LogLevel = 'info';
const DEFAULT_LOG_FORMAT: LogFormat = 'text';

/** The advice that follows a problem with options, where the application has the role that prints the help. */
const TRY_HELP = `Try ':${HELP_ROLE.id}' to get application specific help`;

/** The format of a command line as the parser describes it, for an application that has no role that prints the help. */
const FORMAT_WITHOUT_ADVICE = EXAMPLE.endsWith(TRY_HELP) ? EXAMPLE.slice(0, -TRY_HELP.length).trimEnd() : EXAMPLE;

/** A role of a launch with the arguments it is started with. */
export interface LaunchedRole {
  readonly role: RoleBinding;
  readonly args: EntrypointArgs;
}

/** What a command line that the launcher accepts asks for. */
export interface AcceptedCommandLine {
  /** The parsed command line, with the required roles after those that it names. */
  readonly args: RoleAppArgs;
  /** The roles of the launch in the order of `args`. */
  readonly roles: readonly LaunchedRole[];
  readonly logLevel: LogLevel;
  readonly logFormat: LogFormat;
  /** The choices of `-u`, one per axis. */
  readonly choices: readonly AxisPoint[];
}

/** The roles of a launch: those of the command line, then the required roles that it does not name, each once. */
function withRequired(named: readonly RoleArgs[], required: readonly RoleArgs[]): RoleArgs[] {
  const seen = new Set(named.map(role => role.role));
  const out = [...named];
  for (const role of required) {
    if (!seen.has(role.role)) {
      seen.add(role.role);
      out.push(role);
    }
  }
  return out;
}

/** What the command line says about the level or about the format of the log. */
interface LogSetting<T> {
  /** The value that was given, or the default. */
  readonly value: T;
  readonly problems: readonly string[];
}

/**
 * Reads an option of the log, which takes one value: the level or the format. A value that is
 * unknown and values that differ are problems; the same value twice is one value.
 */
function logSetting<T extends string>(args: EntrypointArgs, option: ArgDef, what: string, known: readonly T[], read: (text: string) => T | undefined, fallback: T): LogSetting<T> {
  const problems: string[] = [];
  const given = new Set<T>();
  for (const { value } of findValues(args, option)) {
    const parsed = read(value);
    if (parsed === undefined) {
      problems.push(`unknown log ${what} ${JSON.stringify(value)} (${what}s: ${known.join(', ')})`);
    } else {
      given.add(parsed);
    }
  }
  if (given.size > 1) {
    problems.push(`conflicting log ${what}s, the option ${option} takes one: ${[...given].join(', ')}`);
  }
  const [first] = given;
  return { value: first ?? fallback, problems };
}

/**
 * Compares a command line with what the application declares and says what it asks for.
 *
 * Throws a {@link CommandLineError} that lists everything the launcher does not accept: a role
 * that is named twice or that the application does not have, no role at all, an option that
 * nobody declares, a value for a flag, an option without its value, free arguments where none are
 * taken, an unknown or contradictory level or format of the log, and a choice of `-u` that is
 * malformed, unknown or contradicts another one.
 */
export function acceptCommandLine(commandLine: readonly string[], declared: Declared, required: readonly RoleArgs[]): AcceptedCommandLine {
  const { available } = declared.roles;

  // what precedes the first role
  const parsed = parse(commandLine);
  const duplicated = parsed.ok ? [] : [parsed.error.message];
  // what the components and the roles are given of the command line is read-only, as its type says
  const global = frozenArgs(parsed.args.globalParameters);
  const globalUsage = usageProblems(declared.options.check(global, false), 'the arguments before the first role');
  const level = logSetting(global, LOG_LEVEL_OPTION, 'level', LOG_LEVELS, parseLogLevel, DEFAULT_LOG_LEVEL);
  const format = logSetting(global, LOG_FORMAT_OPTION, 'format', LOG_FORMATS, parseLogFormat, DEFAULT_LOG_FORMAT);
  const choices = parseChoices(findValues(global, USE_OPTION).map(({ value }) => value), declared.axes);

  // the roles
  const args: RoleAppArgs = Object.freeze({ globalParameters: global, roles: Object.freeze(withRequired(parsed.args.roles.map(frozenRoleArgs), required)) });
  const all = new RolesInfo(available, []);
  const roles: LaunchedRole[] = [];
  const unknown: string[] = [];
  const rolesUsage: string[] = [];
  for (const { role: id, roleParameters } of args.roles) {
    const role = all.find(id);
    if (role === undefined) {
      unknown.push(id);
    } else {
      rolesUsage.push(...roleUsageProblems(role, roleParameters, `the arguments of the role :${role.id}`));
      roles.push({ role, args: roleParameters });
    }
  }
  const selection = unknown.length > 0
    ? [`unknown roles: ${[...new Set(unknown)].join(', ')}`]
    : roles.length === 0
      ? ['no roles selected to launch, please select roles with the syntax `:roleName` on the command line']
      : [];

  const problems = [...duplicated, ...globalUsage, ...level.problems, ...format.problems, ...choices.problems, ...selection, ...rolesUsage];
  if (problems.length > 0) {
    const aboutOptions = globalUsage.length + rolesUsage.length > 0;
    throw new CommandLineError(problems, [
      ...(selection.length > 0 ? [roleList(available)] : []),
      ...(duplicated.length > 0 ? [all.find(HELP_ROLE.id) !== undefined ? EXAMPLE : FORMAT_WITHOUT_ADVICE] : []),
      // the format of a command line, when it is shown, ends with this advice already
      ...(aboutOptions && duplicated.length === 0 && all.find(HELP_ROLE.id) !== undefined ? [TRY_HELP] : []),
    ]);
  }
  return { args, roles, logLevel: level.value, logFormat: format.value, choices: choices.points };
}
