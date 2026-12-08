/**
 * Runs an application that has several entrypoints, called roles, and lets every launch choose
 * which of them to run. It is the counterpart of the role launcher of distage-framework, after
 * package `roles` of github.com/7mind/gore.
 *
 * A role is a component that is started from the command line. There are two kinds: a
 * {@link RoleTask} does its work and ends, a {@link RoleService} keeps running until the
 * application is stopped. Roles are declared in the modules of the application, next to the
 * components they use:
 *
 * ```ts
 * const migrate = makeTask(new ModuleDef(), Migrate, { id: 'migrate' }).from().type(Migrate);
 * const api = makeService(new ModuleDef(), Api, { id: 'api', doc: 'serve the API' }).from().type(Api);
 * const app = new RoleApp({ name: 'shop', module: components.append(migrate, api, bundledRoles) });
 * ```
 *
 * One call launches whatever the command line asks for:
 *
 * ```ts
 * await runMain(app); // shop -u repo:dummy :migrate :api --listen=:8080
 * ```
 *
 * The roles named on the command line are the roots of one plan, so the components that several
 * roles use exist once, and what no selected role needs is not constructed. Tasks run first, in
 * the order of the command line; then the services are started. When the process receives SIGINT
 * or SIGTERM, the services are stopped in the reverse order and everything that was acquired is
 * released.
 *
 * The command line has the syntax of the entry point `cli`. The options of the launcher are
 * `-u axis:choice` (repeatable), which selects a choice on an axis of the application, `-ll` for
 * the log level and `-lf` for the log format. Options that nobody declares, neither the launcher,
 * the application nor a role, are errors.
 *
 * {@link RoleApp.check} verifies in a test, without starting anything, that every role can be
 * assembled under every activation.
 *
 * `docs/roles.md` says what a launch does, step by step.
 *
 * @packageDocumentation
 */
export { RoleApp } from './launcher.js';
export type { CheckConfig } from './launcher.js';
export type { RoleAppDefinition } from './definition.js';
export type { RunOptions } from './settings.js';
export { makeService, makeTask, roleMarker } from './role.js';
export type { RoleDeclaration, RoleDescriptor, RoleKind, RoleService, RoleTask, StopService } from './role.js';
export { ActivationInfo, AppInfo, RoleBinding, RolesInfo } from './info.js';
export { ParserSchema, RoleAppArgs } from './components.js';
export { ShutdownInitiator } from './shutdown.js';
export { Output } from './output.js';
export { LOG_FORMATS, LOG_LEVELS, Logger, createLogger, formatJson, formatText } from './logger.js';
export type { LogFields, LogFormat, LogLevel, LogRecord, LoggerSettings } from './logger.js';
export { CommandLineError, LaunchError } from './errors.js';
export type { LaunchFailure, LaunchPhase } from './errors.js';
export { ALL_ROLES_ROLE, ALL_TASKS_ROLE, HELP_ROLE, bundledRoles } from './bundled.js';
export { HOST_SIGNALS, SIGNAL_REPETITION_MS, runMain } from './main.js';
export type { HostProcess, HostSignal, HostStream } from './main.js';
export type { AbortSignalLike, LaunchSignal } from './signal.js';
