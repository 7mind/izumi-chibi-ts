import type { ParserSchema as CliParserSchema, RoleAppArgs as CliRoleAppArgs } from '../cli/index.js';
import { DIKey } from '../distage/index.js';

/**
 * The parsed command line of a launch: the options of the application in `globalParameters`, and
 * the roles of the launch with their arguments, the required ones after those that were named.
 * It is `RoleAppArgs` of the command-line parser; the name is also its key.
 */
export type RoleAppArgs = CliRoleAppArgs;

/** The key of the parsed command line of a launch. */
export const RoleAppArgs: DIKey<RoleAppArgs> = DIKey.token<RoleAppArgs>('RoleAppArgs');

/**
 * The description of the command line of the application, which `:help` prints: the options of
 * the launcher and of the application, and every role with its options. It is `ParserSchema` of
 * the command-line parser; the name is also its key.
 */
export type ParserSchema = CliParserSchema;

/** The key of the description of the command line. */
export const ParserSchema: DIKey<ParserSchema> = DIKey.token<ParserSchema>('ParserSchema');
