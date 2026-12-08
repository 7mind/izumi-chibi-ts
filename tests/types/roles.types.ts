/**
 * Type-level tests of the role launcher: this file is compiled by `npm run lint` and never run.
 * Every line under `@ts-expect-error` must be rejected by the compiler; an expectation that is
 * not met is itself a compile error.
 *
 * `npm run lint` compiles with the types of Node, as a program of a user does.
 */
import { EMPTY_ARGS, type EntrypointArgs, ParserDef } from '../../src/cli/index.js';
import { Activation, Axis, DIKey, type Locator, type MakeDsl, type Marker, ModuleDef, type VerificationResult } from '../../src/distage/index.js';
import {
  ActivationInfo,
  type AbortSignalLike,
  AppInfo,
  type HostProcess,
  type LaunchFailure,
  type LaunchSignal,
  Logger,
  Output,
  ParserSchema,
  RoleApp,
  RoleAppArgs,
  type RoleDeclaration,
  type RoleService,
  type RoleTask,
  RolesInfo,
  ShutdownInitiator,
  type StopService,
  bundledRoles,
  createLogger,
  makeService,
  makeTask,
  roleMarker,
  runMain,
} from '../../src/roles/index.js';

const Repo = Axis.of('repo', ['prod', 'dummy']);
const module = new ModuleDef();

class Config {
  constructor(readonly env: string) {}
}

// ---- roles as a program writes them: the signal is the AbortSignal of the environment ----

class Migrate implements RoleTask {
  async start(args: EntrypointArgs, signal: AbortSignal): Promise<void> {
    await fetch(args.freeArgs.join(''), { signal });
    signal.throwIfAborted();
  }
}
class Report implements RoleTask {
  start(): void {}
}
class Api implements RoleService {
  constructor(readonly config: Config) {}
  start(args: EntrypointArgs, signal: AbortSignal): StopService {
    signal.addEventListener('abort', () => args.raw.length);
    return () => undefined;
  }
}
class Consumer implements RoleService {
  async start(_args: EntrypointArgs, signal: AbortSignal): Promise<() => Promise<void>> {
    await fetch('http://localhost', { signal });
    return async () => undefined;
  }
}
class Background implements RoleService {
  start(): void {}
}
/** `start` gives back something that is neither nothing nor a function that stops a service. */
class Counter {
  start(): number {
    return 1;
  }
}
/** `start` wants something that the launcher does not give. */
class Demanding {
  start(_args: EntrypointArgs, _signal: AbortSignal, _more: string): void {}
}

// the signal of a role is the AbortSignal of the environment that compiles the program, both ways
export const asGlobal: AbortSignal = null as unknown as LaunchSignal;
export const asLaunch: LaunchSignal = null as unknown as AbortSignal;
// and the launcher itself uses of it what every such signal has
export const minimal: AbortSignalLike = null as unknown as AbortSignal;
export const inline: RoleTask = {
  async start(_args, signal) {
    // the parameter is typed by the interface: it goes where an AbortSignal goes
    await fetch('http://localhost', { signal });
  },
};

// ---- what must compile ----

export const migrate: ModuleDef = makeTask(module, Migrate, { id: 'migrate', freeArgs: true }).from().type(Migrate);
export const api: ModuleDef = makeService(module, Api, { id: 'api', doc: 'serve the API', notes: 'notes', options: new ParserDef() }).tagged(Repo, 'prod').from().type(Api, [Config]);
export const consumer: ModuleDef = makeService(module, Consumer, { id: 'consumer' }).named('main').from().func([], () => new Consumer());
export const background: ModuleDef = makeService(module, Background, { id: 'background' }).from().value(new Background());
// a task is a service that has nothing to stop
export const taskAsService: ModuleDef = makeService(module, Report, { id: 'report' }).from().type(Report);
// a role behind an interface: the key is a token
const Nightly = DIKey.token<RoleTask>('Nightly');
export const nightly: ModuleDef = makeTask(module, Nightly, { id: 'nightly' }).from().type(Report);
// what the functions return is the definition of the core
export const dsl: MakeDsl<Migrate> = makeTask(module, Migrate, { id: 'migrate' });
export const marker: Marker<RoleDeclaration> = roleMarker;
export const kind: 'task' | 'service' | undefined = migrate.bindings[0]?.marker(roleMarker)?.kind;

export const app: RoleApp = new RoleApp({
  name: 'shop',
  version: '1.0',
  module: migrate.append(api, bundledRoles),
  defaultActivation: Activation.of(Repo.is('dummy')),
  requiredRoles: [{ role: 'api', roleParameters: EMPTY_ARGS }],
  options: new ParserDef(),
});
export const minimalApp: RoleApp = new RoleApp({ module });
export const changed: RoleApp = app.with({ module: app.definition.module.overriddenBy(module), name: 'test' });
export const ran: Promise<void> = app.run(['-u', 'repo:dummy', ':migrate'], {
  signal: new AbortController().signal,
  output: (text: string) => text.length,
  log: () => undefined,
  clock: () => new Date(),
  colors: false,
  exitImmediately: true,
});
export const ranPlainly: Promise<void> = app.run([':migrate']);
export const checked: VerificationResult = app.check({ roles: '* -experimental', excludeActivations: 'repo:dummy world:real', allowUnused: true, budget: 10, provided: [Config] });
export const checkedPlainly: VerificationResult = app.check();
export const main: Promise<void> = runMain(app);
// the process of Node is what runMain asks for
export const host: HostProcess = process;
export const mainOf: Promise<void> = runMain(app, process);

// the components that the launcher provides, by their keys
declare const locator: Locator;
export const args: RoleAppArgs = locator.get(RoleAppArgs);
export const info: RolesInfo = locator.get(RolesInfo);
export const activation: ActivationInfo = locator.get(ActivationInfo);
export const appInfo: AppInfo = locator.get(AppInfo);
export const shutdown: ShutdownInitiator = locator.get(ShutdownInitiator);
export const logger: Logger = locator.get(Logger);
export const output: Output = locator.get(Output);
export const schema: ParserSchema = locator.get(ParserSchema);
export const roleNames: string[] = [...info.available, ...info.required].map(role => `${role.id} ${role.kind} ${role.key} ${role.bundled} ${role.descriptor.doc}`);
logger.info('message', { count: 1, nested: { deep: true } });
logger.log('critical', 'message');
shutdown.initiate();
shutdown.initiate(new Error('why'));
output.line('text');
export const ownLogger: Logger = createLogger({ level: 'debug', clock: () => new Date(), write: record => record.message.length });
export const replaced: ModuleDef = module.make(Logger).from().value(ownLogger).make(Output).from().value({ write() {}, line() {}, colors: false });
export function describe(failure: LaunchFailure): string {
  switch (failure.phase) {
    case 'task':
    case 'start':
    case 'stop': {
      // the failures of a role name the role
      const role: string = failure.role;
      return role;
    }
    case 'interrupt':
      return failure.role ?? 'before the components were constructed';
    case 'release':
    case 'log':
    case 'shutdown': {
      const none: undefined = failure.role;
      return String(none);
    }
  }
}

// ---- what must not compile ----

// @ts-expect-error Config has no method start
makeTask(module, Config, { id: 'config' });
// @ts-expect-error Config has no method start
makeService(module, Config, { id: 'config' });
// @ts-expect-error a component whose start returns the function that stops it is a service, not a task
makeTask(module, Api, { id: 'api' });
// @ts-expect-error the promise of a stop function is not the end of a task either
makeTask(module, Consumer, { id: 'consumer' });
// @ts-expect-error start of a task returns nothing
makeTask(module, Counter, { id: 'counter' });
// @ts-expect-error start of a service returns nothing or the function that stops it
makeService(module, Counter, { id: 'counter' });
// @ts-expect-error the launcher gives start the arguments and the signal, and nothing more
makeTask(module, Demanding, { id: 'demanding' });
// @ts-expect-error a token of another type is not the key of a task
makeTask(module, DIKey.token<string>('text'), { id: 'text' });
// @ts-expect-error the key of a set is not the key of a role
makeService(module, DIKey.set(Api), { id: 'apis' });
// @ts-expect-error a descriptor needs the name of the role
makeTask(module, Migrate, { doc: 'migrate' });
// @ts-expect-error the options of a role are a ParserDef
makeTask(module, Migrate, { id: 'migrate', options: ['--force'] });
// @ts-expect-error the module comes first
makeTask(Migrate, module, { id: 'migrate' });
// @ts-expect-error the definition that makeTask starts is that of a Migrate
makeTask(module, Migrate, { id: 'migrate' }).from().type(Report);
// @ts-expect-error not a choice of the axis
makeTask(module, Migrate, { id: 'migrate' }).tagged(Repo, 'staging');
// @ts-expect-error the constructor of Api takes a Config
makeService(module, Api, { id: 'api' }).from().type(Api, []);
// @ts-expect-error an application needs a module
new RoleApp({ name: 'shop' });
// @ts-expect-error a required role comes with its arguments
new RoleApp({ module, requiredRoles: ['api'] });
// @ts-expect-error the default activation is an Activation, not a point
new RoleApp({ module, defaultActivation: Repo.is('prod') });
// @ts-expect-error the command line is a list of arguments
app.run(':migrate');
// @ts-expect-error the output is a function that receives text
app.run([':migrate'], { output: process.stdout });
// @ts-expect-error the clock gives a Date
app.run([':migrate'], { clock: () => Date.now() });
// @ts-expect-error the exclusions of the check are written as a text; lists of activations are for Injector.verify
app.check({ exclude: [Activation.of(Repo.is('prod'))] });
// @ts-expect-error not a level of the log
logger.log('fatal', 'message');
// @ts-expect-error the fields of a record are given by name
logger.info('message', 'detail');
// @ts-expect-error a logger needs a clock
createLogger({ level: 'info', write: () => undefined });
// @ts-expect-error an output that lacks a way to end a line is none
module.make(Output).from().value({ write() {}, colors: false });
