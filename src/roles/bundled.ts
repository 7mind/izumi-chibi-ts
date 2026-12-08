import { type EntrypointArgs, makeDocs } from '../cli/index.js';
import { DIKey, ModuleDef } from '../distage/index.js';
import { LaunchLog, ParserSchema } from './components.js';
import { LaunchError, type LaunchFailure } from './errors.js';
import type { Logger } from './logger.js';
import { Output } from './output.js';
import { type RoleDescriptor, type RoleService, type RoleTask, type StopService, declareRole } from './role.js';
import { type Entrypoint, runTasks, startServices, stopServices } from './running.js';
import type { LaunchSignal } from './signal.js';

/** The descriptor of `:help`. */
export const HELP_ROLE: RoleDescriptor = Object.freeze({ id: 'help', doc: 'show commandline help' });

/** The descriptor of `:all-tasks`. */
export const ALL_TASKS_ROLE: RoleDescriptor = Object.freeze({
  id: 'all-tasks',
  doc: 'run all tasks of the application (but not the bundled ones), each with these arguments',
  freeArgs: true,
});

/** The descriptor of `:all-roles`. */
export const ALL_ROLES_ROLE: RoleDescriptor = Object.freeze({
  id: 'all-roles',
  doc: 'run all services of the application (but not the bundled ones), each with these arguments',
  freeArgs: true,
});

/**
 * A role of the application as an element of the set of all its tasks or of all its services.
 * The launcher binds one element per binding of a role, under the tags of that binding, so a role
 * with several conditional bindings can occur more than once.
 */
export interface RoleEntry {
  readonly id: string;
  /** The component of the role. */
  readonly component: unknown;
}

/** The key of the elements of the set of all tasks of the application. */
export const TaskEntry: DIKey<RoleEntry> = DIKey.token<RoleEntry>('TaskEntry');

/** The key of the elements of the set of all services of the application. */
export const ServiceEntry: DIKey<RoleEntry> = DIKey.token<RoleEntry>('ServiceEntry');

/** The roles of a set, each once, with the arguments that all of them are given. */
function entrypoints(entries: ReadonlySet<RoleEntry>, args: EntrypointArgs): Entrypoint[] {
  const byId = new Map<string, Entrypoint>();
  for (const { id, component } of entries) {
    if (!byId.has(id)) {
      byId.set(id, { id, component, args });
    }
  }
  return [...byId.values()];
}

class Help implements RoleTask {
  constructor(
    private readonly schema: ParserSchema,
    private readonly out: Output,
  ) {}

  start(): void {
    this.out.line(makeDocs(this.schema, this.out.colors));
  }
}

class RunAllTasks implements RoleTask {
  constructor(
    private readonly tasks: ReadonlySet<RoleEntry>,
    private readonly log: Logger,
  ) {}

  async start(args: EntrypointArgs, signal: LaunchSignal): Promise<void> {
    const failure = await runTasks(entrypoints(this.tasks, args), signal, this.log);
    if (failure !== undefined) {
      throw new LaunchError([failure]);
    }
  }
}

class RunAllRoles implements RoleService {
  constructor(
    private readonly services: ReadonlySet<RoleEntry>,
    private readonly log: Logger,
  ) {}

  async start(args: EntrypointArgs, signal: LaunchSignal): Promise<StopService> {
    const { running, failure } = await startServices(entrypoints(this.services, args), signal, this.log);
    if (failure !== undefined) {
      // a service that does not start leaves none of the others running
      const failures: LaunchFailure[] = [failure];
      await stopServices(running, this.log, stopFailure => failures.push(stopFailure));
      throw new LaunchError(failures);
    }
    return async () => {
      const failures: LaunchFailure[] = [];
      await stopServices(running, this.log, stopFailure => failures.push(stopFailure));
      if (failures.length > 0) {
        throw new LaunchError(failures);
      }
    };
  }
}

function bundle(): ModuleDef {
  const help = declareRole('bundledRoles', new ModuleDef(), Help, 'task', HELP_ROLE, true).from().type(Help, [ParserSchema, Output]);
  const allTasks = declareRole('bundledRoles', help, RunAllTasks, 'task', ALL_TASKS_ROLE, true).from().type(RunAllTasks, [DIKey.set(TaskEntry), LaunchLog]);
  return declareRole('bundledRoles', allTasks, RunAllRoles, 'service', ALL_ROLES_ROLE, true).from().type(RunAllRoles, [DIKey.set(ServiceEntry), LaunchLog]);
}

/**
 * The roles that come with the launcher, as a module for an application to include:
 *
 * - `:help` prints the options of the launcher and of the application, every role with its
 *   options, and the axes with their choices;
 * - `:all-tasks` runs every task of the application, in the order of their declaration;
 * - `:all-roles` starts every service of the application, in the order of their declaration, and
 *   stops them in reverse.
 *
 * `:all-tasks` and `:all-roles` give their own arguments to every role they run. A role that the
 * command line names as well runs twice.
 */
export const bundledRoles: ModuleDef = bundle();
