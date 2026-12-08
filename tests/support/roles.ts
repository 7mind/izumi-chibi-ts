/**
 * What the tests of the role launcher share: roles that record what they do, a builder of the
 * module of a test application, and a launch that captures the output and the log.
 */
import { type EntrypointArgs, ParserDef } from '../../src/cli/index.js';
import { type AnyKey, DIKey, ModuleDef } from '../../src/distage/index.js';
import { RoleApp, type RoleAppDefinition, type RoleDescriptor, type RoleService, type RoleTask, type RunOptions, type StopService, makeService, makeTask } from '../../src/roles/index.js';

/** Records what the roles and the resources of a test do, in order. */
export class Journal {
  private readonly list: string[] = [];

  add(event: string): void {
    this.list.push(event);
  }

  get events(): readonly string[] {
    return [...this.list];
  }

  clear(): void {
    this.list.length = 0;
  }
}

/** Arguments in short: the free arguments, then the values, then the flags. */
export function describeArgs(args: EntrypointArgs): string {
  return [...args.freeArgs, ...args.values.map(value => `${value.name}=${value.value}`), ...args.flags.map(flag => `-${flag.name}`)].join(',');
}

/** The options that the roles of the tests accept. */
export const roleOptions = new ParserDef();
export const optPort = roleOptions.arg('port', 'p', 'the port', '<n>');
export const optForce = roleOptions.flag('force', 'f', 'do it anyway');

/** The descriptor of a role that takes the options above and free arguments. */
export function descriptor(id: string): RoleDescriptor {
  return { id, doc: `the role ${id}`, options: roleOptions, freeArgs: true };
}

export type TaskBody = (args: EntrypointArgs, signal: AbortSignal) => void | PromiseLike<void>;

/** A task that records its start and then does what the test tells it to. */
export class Task implements RoleTask {
  constructor(
    readonly id: string,
    private readonly journal: Journal,
    private readonly body?: TaskBody,
  ) {}

  start(args: EntrypointArgs, signal: AbortSignal): void | PromiseLike<void> {
    this.journal.add(`task ${this.id}(${describeArgs(args)})`);
    return this.body === undefined ? undefined : this.body(args, signal);
  }
}

export interface ServiceHooks {
  /** Runs when the service starts, after the start was recorded; what it throws is the failure of the start. */
  readonly start?: (signal: AbortSignal) => void | PromiseLike<void>;
  /** Runs when the service stops, after the stop was recorded. */
  readonly stop?: () => void | PromiseLike<void>;
}

/** A service that records its start and its stop. */
export class Service implements RoleService {
  constructor(
    readonly id: string,
    private readonly journal: Journal,
    private readonly hooks?: ServiceHooks,
  ) {}

  async start(args: EntrypointArgs, signal: AbortSignal): Promise<StopService> {
    this.journal.add(`start ${this.id}(${describeArgs(args)})`);
    if (this.hooks?.start !== undefined) {
      await this.hooks.start(signal);
    }
    return async () => {
      this.journal.add(`stop ${this.id}`);
      if (this.hooks?.stop !== undefined) {
        await this.hooks.stop();
      }
    };
  }
}

/** The key of a string component of a name. */
export function str(name: string): DIKey<string> {
  return DIKey.of(String).named(name);
}

/** The module of a test application, built step by step, with the journal of what its parts do. */
export class Fixture {
  readonly journal = new Journal();
  private current = new ModuleDef();

  get module(): ModuleDef {
    return this.current;
  }

  /** Adds what a function makes of the module so far. */
  with(change: (module: ModuleDef) => ModuleDef): this {
    this.current = change(this.current);
    return this;
  }

  /** A task under the key `Task@id` that needs the given keys. */
  task(id: string, ...deps: AnyKey[]): this {
    return this.taskOf(id, undefined, ...deps);
  }

  /** A task under the key `Task@id` with a body. */
  taskOf(id: string, body: TaskBody | undefined, ...deps: AnyKey[]): this {
    return this.with(module => makeTask(module, Task, descriptor(id)).named(id).from().func(deps, () => new Task(id, this.journal, body)));
  }

  /** A service under the key `Service@id` that needs the given keys. */
  service(id: string, ...deps: AnyKey[]): this {
    return this.serviceOf(id, undefined, ...deps);
  }

  /** A service under the key `Service@id` with hooks. */
  serviceOf(id: string, hooks: ServiceHooks | undefined, ...deps: AnyKey[]): this {
    return this.with(module => makeService(module, Service, descriptor(id)).named(id).from().func(deps, () => new Service(id, this.journal, hooks)));
  }

  /** A string component of a name that records when it is acquired and when it is released. */
  resource(name: string, ...deps: AnyKey[]): this {
    return this.with(module =>
      module.make(String).named(name).from().resource(
        deps,
        () => {
          this.journal.add(`open ${name}`);
          return name;
        },
        () => {
          this.journal.add(`close ${name}`);
        },
      ));
  }

  /** The application of the module so far. */
  app(definition?: Omit<RoleAppDefinition, 'module'>): RoleApp {
    return new RoleApp({ ...definition, module: this.current });
  }
}

/** The time of every log record of a test. */
export const TEST_TIME = new Date(Date.UTC(2026, 11, 6, 12, 0, 0));

/** What a launch printed, what it logged, and the error it ended with, if any. */
export interface Launched {
  readonly output: string;
  readonly log: string;
  readonly error: unknown;
}

/**
 * Launches the application with a command line. Unless the options say otherwise, the services
 * are stopped as soon as they have started.
 */
export async function launch(app: RoleApp, args: readonly string[], options?: RunOptions): Promise<Launched> {
  let output = '';
  let log = '';
  let error: unknown;
  try {
    await app.run(args, {
      output: text => {
        output += text;
      },
      log: text => {
        log += text;
      },
      clock: () => TEST_TIME,
      exitImmediately: true,
      ...options,
    });
  } catch (thrown) {
    error = thrown;
  }
  return { output, log, error };
}

/** A launch that must succeed. */
export async function launched(app: RoleApp, args: readonly string[], options?: RunOptions): Promise<Launched> {
  const result = await launch(app, args, options);
  if (result.error !== undefined) {
    throw new Error(`the launch of ${JSON.stringify(args)} failed; log:\n${result.log}`, { cause: result.error });
  }
  return result;
}

/** The error of a launch that must fail. */
export async function failed(app: RoleApp, args: readonly string[], options?: RunOptions): Promise<Launched & { readonly error: Error }> {
  const result = await launch(app, args, options);
  if (!(result.error instanceof Error)) {
    throw new Error(`the launch of ${JSON.stringify(args)} succeeded; log:\n${result.log}`);
  }
  return { ...result, error: result.error };
}
