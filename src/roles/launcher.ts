import { EMPTY_ARGS } from '../cli/index.js';
import { Activation, type Axis, DefinitionError, Injector, type Locator, ModuleDef, type VerificationResult, type VerifyOptions } from '../distage/index.js';
import { unsetAxes } from './activation.js';
import { ServiceEntry, TaskEntry } from './bundled.js';
import { parseExclusions, selectRoles } from './check.js';
import { type AcceptedCommandLine, type LaunchedRole, acceptCommandLine } from './commandline.js';
import { LaunchLog, ParserSchema, RoleAppArgs } from './components.js';
import { type Declared, readDeclared } from './declared.js';
import { type RoleAppDefinition, definitionProblems, frozenRoleArgs } from './definition.js';
import { LaunchError, type LaunchFailure, describeCause } from './errors.js';
import { helpSchema } from './help.js';
import { ActivationInfo, AppInfo, type RoleBinding, type RoleVariant, RolesInfo, formatAxes } from './info.js';
import { Logger, createLogger, guardedLogger, lineWriter } from './logger.js';
import { Output, outputTo } from './output.js';
import type { RoleKind } from './role.js';
import { type Entrypoint, runTasks, startServices, stopServices } from './running.js';
import { type RunOptions, type RunSettings, runSettings } from './settings.js';
import { type Shutdown, ShutdownInitiator, newShutdown } from './shutdown.js';
import type { LaunchSignal } from './signal.js';

/** What {@link RoleApp.check} verifies. Without any of it: every role under every activation. */
export interface CheckConfig extends Omit<VerifyOptions, 'exclude'> {
  /**
   * The roles to check:
   *
   *     '*' or ''            all roles
   *     'role1 role2'        these roles
   *     '* -role1 -role2'    all roles but these
   */
  readonly roles?: string;
  /**
   * Combinations of choices that the application does not support and that are therefore not
   * checked. Combinations are separated by `|`, the choices of one combination by spaces:
   *
   *     'repo:dummy'                           nothing with the dummy repository
   *     'repo:dummy | scene:managed'           nor anything with the managed scene
   *     'repo:dummy mode:test | scene:managed' the dummy repository only together with mode:test
   */
  readonly excludeActivations?: string;
}

const DISCARD = (): void => undefined;

/** The clock of a logger that writes nothing. */
const NO_CLOCK = (): Date => new Date(0);

/** The event of a signal that says that the launch was asked to end. */
const ABORT = 'abort';


/** The values of one launch that the launcher puts into the module of the application. */
interface Provided {
  readonly args: RoleAppArgs;
  readonly info: RolesInfo;
  readonly logger: Logger;
  readonly output: Output;
  readonly shutdown: ShutdownInitiator;
}

/** What failed in one launch, in the order in which it happened. The list belongs to that launch and to nothing else. */
interface Journal {
  /** Adds a failure. The function does not use `this`: it can be passed on as a callback. */
  readonly record: (failure: LaunchFailure) => void;
  failures(): readonly LaunchFailure[];
}

function newJournal(): Journal {
  const list: LaunchFailure[] = [];
  return {
    record: failure => {
      list.push(failure);
    },
    failures: () => [...list],
  };
}

/** Tells whether a value can be awaited, as `await` sees it. */
function isAwaitable(value: unknown): value is PromiseLike<unknown> {
  return value !== null && (typeof value === 'object' || typeof value === 'function') && typeof (value as { readonly then?: unknown }).then === 'function';
}

/** What is decided about a launch before anything is constructed. */
interface Launch {
  readonly roles: readonly LaunchedRole[];
  readonly available: readonly RoleBinding[];
  /** What fails in the launch is recorded here when it happens, by whoever notices it. */
  readonly journal: Journal;
  /** The logger of the launch; what its sink throws is a failure in the journal and changes nothing else. */
  readonly logger: Logger;
  readonly activation: Activation;
  /** The axes of the application that the activation leaves open. */
  readonly unset: readonly Axis[];
  readonly module: ModuleDef;
  readonly shutdown: Shutdown;
}

/**
 * An application that has several entrypoints, called roles, of which every launch runs those
 * that its command line names:
 *
 *     const app = new RoleApp({ name: 'shop', version: '1.0', module, defaultActivation: Activation.of(Repo.is('dummy')) });
 *     await app.run(['-u', 'repo:prod', ':migrate', ':api', '--listen=:8080'], { signal, output, log });
 *
 * A role application is an immutable value: running it does not change it, and the same value
 * runs any number of times, also at the same time.
 */
export class RoleApp {
  /** What the application was made of. */
  readonly definition: RoleAppDefinition;

  /** Throws a `DefinitionError` when the definition is not one; what it declares is examined by every launch and every check. */
  constructor(definition: RoleAppDefinition) {
    if (typeof definition !== 'object' || definition === null) {
      throw new DefinitionError([{ message: 'a role application is made of a definition such as { name, module }', origin: undefined }]);
    }
    const problems = definitionProblems(definition);
    if (problems.length > 0) {
      throw new DefinitionError(problems.map(message => ({ message, origin: undefined })));
    }
    this.definition = Object.freeze({
      ...definition,
      ...(definition.requiredRoles === undefined ? {} : { requiredRoles: Object.freeze(definition.requiredRoles.map(frozenRoleArgs)) }),
    });
    Object.freeze(this);
  }

  /**
   * The application with some parts of its definition replaced; this one is unchanged. A test
   * replaces components this way:
   *
   *     app.with({ module: app.definition.module.overriddenBy(fakes) })
   */
  with(changes: Partial<RoleAppDefinition>): RoleApp {
    return new RoleApp({ ...this.definition, ...changes });
  }

  private get name(): string {
    return this.definition.name ?? '';
  }

  private get version(): string {
    return this.definition.version ?? '';
  }

  /**
   * The module that is planned: what the launcher provides, overridden by the application. The
   * sets of all tasks and of all services of the application are for `:all-tasks` and
   * `:all-roles`: an element exists under the tags of the binding it stands for.
   */
  private launchModule(declared: Declared, provided: Provided, logFailed: (cause: unknown) => void): ModuleDef {
    const launcher = new ModuleDef()
      .make(RoleAppArgs).from().value(provided.args)
      .make(RolesInfo).from().value(provided.info)
      .make(ActivationInfo).from().value(new ActivationInfo([...declared.axes]))
      .make(AppInfo).from().value(new AppInfo(this.name, this.version))
      .make(ShutdownInitiator).from().value(provided.shutdown)
      .make(Logger).from().value(provided.logger)
      // the application may bind a logger of its own: the roles of the launcher log through this guard of it
      .make(LaunchLog).from().func([Logger], logger => guardedLogger(logger, logFailed))
      .make(Output).from().value(provided.output)
      .make(ParserSchema).from().value(helpSchema(this.name, this.version, declared))
      .many(TaskEntry).declare()
      .many(ServiceEntry).declare();
    const withEntries = declared.roles.variants.filter(({ role }) => !role.bundled).reduce(withEntryOf, launcher);
    return withEntries.overriddenBy(this.definition.module);
  }

  /** Decides what a launch does, without constructing anything. */
  private prepare(commandLine: readonly string[], settings: RunSettings): Launch {
    const declared = readDeclared(this.definition);
    const accepted: AcceptedCommandLine = acceptCommandLine(commandLine, declared, this.definition.requiredRoles ?? []);
    const activation = (this.definition.defaultActivation ?? Activation.empty).with(...accepted.choices);
    const journal = newJournal();
    // The log is best effort: what the function that receives it, the clock or the logger of the
    // application throws is a failure of the launch, the first time only, and changes nothing else
    // of what the launch does.
    let logHasFailed = false;
    const logFailed = (cause: unknown): void => {
      if (!logHasFailed) {
        logHasFailed = true;
        journal.record({ phase: 'log', role: undefined, cause });
      }
    };
    // a function that writes asynchronously says by a rejected promise that it could not
    const sink = (text: string): void => {
      const written: unknown = settings.log(text);
      if (isAwaitable(written)) {
        Promise.resolve(written).then(undefined, logFailed);
      }
    };
    const logger = guardedLogger(createLogger({ level: accepted.logLevel, clock: settings.clock, write: lineWriter(accepted.logFormat, sink) }), logFailed);
    // a cause is a failure from the moment it is given, whatever the launch does at that moment
    const shutdown = newShutdown(cause => journal.record({ phase: 'shutdown', role: undefined, cause }));
    const module = this.launchModule(
      declared,
      {
        args: accepted.args,
        info: new RolesInfo(declared.roles.available, accepted.roles.map(({ role }) => role)),
        logger,
        output: outputTo(settings.output, settings.colors),
        shutdown: shutdown.initiator,
      },
      logFailed,
    );
    return { roles: accepted.roles, available: declared.roles.available, journal, logger, activation, unset: unsetAxes(declared.axes, activation), module, shutdown };
  }

  /**
   * Launches the roles that the command line names. `commandLine` is the command line without
   * the name of the program.
   *
   * The roles and everything they need are planned as a whole and constructed. Then the tasks
   * run, one after another, in the order of the command line, and after them the services are
   * started in that order. If there are services, the launch waits until its signal is aborted or
   * a component asks for the end through the {@link ShutdownInitiator}; then it stops the services
   * in the reverse order and releases what was acquired, in the reverse order too.
   *
   * The promise is fulfilled when all that went well. It is rejected with
   *
   * - a `DefinitionError` when the application is declared wrongly, and a `CommandLineError` when
   *   the command line is refused: nothing was planned;
   * - the `PlanningError` of the core when the roles cannot be planned: nothing was constructed;
   * - the `ProvisioningError` of the core when a component cannot be made: what was acquired has
   *   been released;
   * - a {@link LaunchError} that lists everything else that failed, in the order in which it
   *   happened: a task, the start or the stop of a service, a release, a request to end that came
   *   before the tasks were done or with a cause, a log that could not be written. What was
   *   started before the failure has been stopped and released.
   */
  async run(commandLine: readonly string[], options?: RunOptions): Promise<void> {
    const settings = runSettings(commandLine, options);
    const launch = this.prepare(commandLine, settings);
    const { logger: log, activation, journal } = launch;
    log.info('Application is about to start', { name: this.name, version: this.version });
    log.info('Roles', { launching: launch.roles.map(({ role }) => role.id), available: launch.available.map(role => role.id) });
    if (launch.unset.length > 0) {
      log.warn('Some axes have no choice, neither on the command line nor by default', { axes: formatAxes(launch.unset) });
    }

    const injector = new Injector();
    const plan = injector.plan(launch.module, launch.roles.map(({ role }) => role.key), { activation });
    log.info('Planning finished', { activation: String(activation), steps: plan.steps.length });
    if (log.enabled('debug')) {
      log.debug('Plan', { plan: plan.toString() });
    }
    if (settings.signal.aborted) {
      journal.record({ phase: 'interrupt', role: undefined, cause: settings.signal.reason });
    } else {
      const locator = await injector.produceAsync(plan);
      try {
        await this.work(launch, locator, settings);
      } finally {
        // whatever happened, also a defect of the launcher itself: what was acquired is released
        try {
          await locator.close();
        } catch (cause) {
          journal.record({ phase: 'release', role: undefined, cause });
        }
      }
    }
    for (const failure of journal.failures()) {
      log.debug('Failure', failureFields(failure));
    }
    log.info('Application finished');
    // read last: a cause may have been given while the components were released, and the lines above may have failed to be written
    const failures = journal.failures();
    if (failures.length > 0) {
      throw new LaunchError(failures);
    }
  }

  /** Runs the tasks, runs the services until the launch is asked to end and stops them. What fails is recorded in the journal of the launch. */
  private async work(launch: Launch, locator: Locator, settings: RunSettings): Promise<void> {
    const { logger: log, shutdown, journal } = launch;
    const { signal } = settings;
    const entrypoints = (kind: RoleKind): Entrypoint[] =>
      launch.roles.filter(({ role }) => role.kind === kind).map(({ role, args }) => ({ id: role.id, component: locator.get(role.key), args }));
    const tasks = entrypoints('task');
    const services = entrypoints('service');

    log.info('Going to run tasks', { tasks: tasks.length });
    const unfinished = await runTasks(tasks, signal, log);
    if (unfinished !== undefined) {
      journal.record(unfinished);
      return;
    }
    if (services.length === 0) {
      log.info('No services to run, exiting...');
      return;
    }

    log.info('Going to run services', { services: services.length });
    const { running, failure } = await startServices(services, signal, log);
    try {
      if (failure !== undefined) {
        journal.record(failure);
      } else if (!settings.exitImmediately) {
        log.info('Waiting for termination...');
        if ((await requestToEnd(signal, shutdown)) === 'signal') {
          log.warn('Termination requested');
        } else {
          log.info('Shutdown initiated by the application');
        }
      }
      log.info('Going to shut down...');
    } finally {
      // whatever happened since they started: the services that run are stopped
      await stopServices(running, log, journal.record);
    }
  }

  /**
   * Verifies, without constructing anything, that the roles of the application can be assembled
   * under every activation: every combination of choices on its axes, except those that the
   * configuration excludes. It is meant for a test:
   *
   *     it('is wired', () => { app.check().orThrow(); });
   *
   * The selected roles are checked together, as the roots of one verification; the result is
   * that of `Injector.verify`, and `budget`, `allowUnused` and `provided` are passed on to it.
   * The default activation of the application plays no part: every activation is checked.
   *
   * Throws a `DefinitionError` when the application is declared wrongly, and when the selection
   * of roles or an excluded combination cannot be understood.
   */
  check(config?: CheckConfig): VerificationResult {
    const { roles: selection, excludeActivations, ...verify } = config ?? {};
    const refuse = (problems: readonly string[]): never => {
      throw new DefinitionError(problems.map(message => ({ message: `check: ${message}`, origin: undefined })));
    };
    // a program without types may give anything
    const notTexts = [
      ...(selection === undefined || typeof selection === 'string' ? [] : ['`roles` is not a text such as "* -role1"']),
      ...(excludeActivations === undefined || typeof excludeActivations === 'string' ? [] : ['`excludeActivations` is not a text such as "repo:dummy | world:mock"']),
    ];
    if (notTexts.length > 0) {
      refuse(notTexts);
    }
    const declared = readDeclared(this.definition);
    const selected = selectRoles(selection ?? '', declared.roles.available);
    const excluded = parseExclusions(excludeActivations ?? '', declared.axes);
    const problems = [...selected.problems, ...excluded.problems];
    if (problems.length > 0) {
      refuse(problems);
    }
    // what a launch would provide, with nothing in it
    const module = this.launchModule(
      declared,
      {
        args: { globalParameters: EMPTY_ARGS, roles: [] },
        info: new RolesInfo(declared.roles.available, selected.roles),
        logger: createLogger({ level: 'critical', clock: NO_CLOCK, write: DISCARD }),
        output: outputTo(DISCARD, false),
        shutdown: newShutdown(DISCARD).initiator,
      },
      DISCARD,
    );
    return new Injector().verify(module, selected.roles.map(role => role.key), { ...verify, exclude: excluded.combinations });
  }
}

/**
 * The module with the element that stands for one binding of a role added to the set of all
 * tasks or of all services. The compiler checked where the role was declared that its component
 * is a task or a service.
 */
function withEntryOf(module: ModuleDef, { role, binding }: RoleVariant): ModuleDef {
  const id = role.id;
  return module
    .many(role.kind === 'task' ? TaskEntry : ServiceEntry)
    .tagged(...binding.tags)
    .from()
    .func([role.key], component => ({ id, component }));
}

/** The stack of a thrown value, when it has one. A value that refuses to be inspected, such as a revoked proxy, has none. */
function stackOf(cause: unknown): string | undefined {
  try {
    return cause instanceof Error ? cause.stack : undefined;
  } catch {
    return undefined;
  }
}

/** What the log says about a failure at the level debug: the stack of its cause, which the message of the error lacks. */
function failureFields(failure: LaunchFailure): Record<string, unknown> {
  const stack = stackOf(failure.cause);
  return {
    phase: failure.phase,
    ...(failure.role === undefined ? {} : { role: failure.role }),
    error: describeCause(failure.cause),
    ...(stack === undefined ? {} : { stack }),
  };
}

/**
 * Waits for the request to end a launch and tells where it came from. A request that was made
 * already is answered at once. No listener stays on the signal.
 */
function requestToEnd(signal: LaunchSignal, shutdown: Shutdown): Promise<'signal' | 'shutdown'> {
  if (signal.aborted) {
    return Promise.resolve('signal');
  }
  if (shutdown.initiated()) {
    return Promise.resolve('shutdown');
  }
  return new Promise(resolve => {
    const onAbort = (): void => {
      withdraw();
      resolve('signal');
    };
    const withdraw = shutdown.onInitiated(() => {
      signal.removeEventListener(ABORT, onAbort);
      resolve('shutdown');
    });
    signal.addEventListener(ABORT, onAbort, { once: true });
  });
}
