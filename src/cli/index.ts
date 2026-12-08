/**
 * Parses the command line of an application that has several entrypoints, called roles. It is a
 * port of the parser of the distage role launcher and gives the same results.
 *
 * # Syntax
 *
 * ```text
 * [OPTION...] [ROLE...]
 *
 * OPTION is one of
 *   --flag-name
 *   --value-name=value
 *   -flag
 *   -name value
 *
 * ROLE is :role-name [OPTION...] [--] [<role-argument>...]
 * ```
 *
 * For example:
 *
 * ```text
 * app -u repo:dummy --log-format=json :api --listen=:8080 :convert -- input.txt output.jpg
 * ```
 *
 * What precedes the first role belongs to the application; every role has options and free
 * arguments of its own. A role may be named once.
 *
 * # Rules
 *
 * The rules are few, and they are applied without knowing which options exist:
 *
 * - An argument that starts with a colon and is longer than the colon starts a role, wherever it
 *   stands, also after `--` and after a flag: a value that starts with a colon is written as
 *   `--name=:value`.
 * - `--name=value` is a value: the first `=` ends the name. `--name` and `-name` are flags, and a
 *   single dash never splits: `-a=b` is the flag `a=b`.
 * - A flag followed by an argument that neither starts with a dash nor starts a role becomes a
 *   value: `-name value`. This holds for `--name value` too, and it means that a flag cannot be
 *   followed directly by a free argument.
 * - `--` ends the options of the application or of a role: what follows, up to the next role, are
 *   free arguments.
 * - Anything else is a free argument.
 *
 * {@link parse} applies these rules and nothing more. Which options an application or a role
 * accepts is declared with a {@link ParserDef}; {@link ParserDef.check} compares parsed arguments
 * with it, and {@link makeDocs} renders the help.
 *
 * The code is a port of package `cli` of github.com/7mind/gore.
 *
 * @packageDocumentation
 */
export {
  EMPTY_ARGS,
  type EntrypointArgs,
  type RawFlag,
  type RawValue,
  type RoleAppArgs,
  type RoleArgs,
  findValue,
  findValues,
  hasFlag,
} from './args.js';
export { makeDocs } from './format.js';
export { DuplicatedRolesError, EXAMPLE, type ParseResult, parse } from './parser.js';
export {
  ArgDef,
  type GlobalArgsSchema,
  ParserDef,
  ParserDefError,
  type ParserSchema,
  type RoleParserSchema,
  UsageError,
} from './schema.js';
