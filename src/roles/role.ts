import { type EntrypointArgs, ParserDef, type RoleParserSchema } from '../cli/index.js';
import { type AnyKey, DefinitionError, DistageError, type KeyLike, type MakeDsl, Marker, ModuleDef, type TypeOf } from '../distage/index.js';
import type { LaunchSignal } from './signal.js';

/** A role that does its work and ends, such as a migration or a report. */
export interface RoleTask {
  /**
   * Runs the task with the arguments that followed its name on the command line. The launcher
   * goes on when the call returns, or when the promise it returns is fulfilled; an exception or a
   * rejection ends the launch. `signal` is aborted when the launch is asked to end: a task that
   * takes long watches it.
   */
  start(args: EntrypointArgs, signal: LaunchSignal): void | PromiseLike<void>;
}

/**
 * Stops a service that runs. The launcher waits for what it returns, if that is a promise, and
 * ignores it otherwise: `() => server.close()` is a stop function whatever `close` returns.
 */
export type StopService = () => unknown;

/** A role that keeps running until the application is stopped, such as a server or a consumer. */
export interface RoleService {
  /**
   * Starts the service with the arguments that followed its name on the command line. The call
   * returns, or its promise is fulfilled, once the service runs: what takes long goes on in the
   * background. The result is the function that stops the service, or nothing when there is
   * nothing to stop. `signal` is aborted when the launch is asked to end; the stop function is
   * called all the same.
   */
  start(args: EntrypointArgs, signal: LaunchSignal): void | StopService | PromiseLike<void | StopService>;
}

/** Tells a task from a service. */
export type RoleKind = 'task' | 'service';

/** Names a role and describes its command line. */
export interface RoleDescriptor {
  /** The name of the role on the command line: the role is launched with `:id`. */
  readonly id: string;
  /** Describes the role in the help. */
  readonly doc?: string;
  /** Follows the options of the role in the help. */
  readonly notes?: string;
  /** The options that the role accepts; without it the role accepts none. */
  readonly options?: ParserDef;
  /** Tells that the role accepts free arguments. */
  readonly freeArgs?: boolean;
}

/** What the binding of a role carries: the value of {@link roleMarker}. */
export interface RoleDeclaration {
  readonly descriptor: RoleDescriptor;
  readonly kind: RoleKind;
  /**
   * Tells the roles that come with the launcher from those of the application: `:all-tasks` and
   * `:all-roles` leave the bundled ones out.
   */
  readonly bundled: boolean;
}

/**
 * Marks the binding of a role. The launcher finds the roles of an application by this marker and
 * by nothing else; a tool that reads a module finds them the same way:
 *
 *     module.bindings.flatMap(binding => binding.marker(roleMarker) ?? [])
 */
export const roleMarker: Marker<RoleDeclaration> = new Marker<RoleDeclaration>('role');

/** Starts the binding of a role. `word` is the function that the application called, for messages. */
export function declareRole<K extends AnyKey>(word: string, module: ModuleDef, key: K, kind: RoleKind, descriptor: RoleDescriptor, bundled: boolean): MakeDsl<TypeOf<K>> {
  if (!(module instanceof ModuleDef)) {
    throw new DefinitionError([{ message: `${word}(...) expects the module that the role is added to as its first argument`, origin: undefined }]);
  }
  if (typeof descriptor !== 'object' || descriptor === null) {
    throw new DefinitionError([{ message: `${word}(...) expects a descriptor such as { id: 'name' }`, origin: undefined }]);
  }
  return module.make(key).marked(roleMarker, Object.freeze({ descriptor: Object.freeze({ ...descriptor }), kind, bundled }));
}

/**
 * Starts the definition of a task in a module: the component of the key, launched under the name
 * of the descriptor. The result is the ordinary definition of the component, to be completed with
 * `named`, `tagged`, `from()` and what follows it:
 *
 *     makeTask(module, Migrate, { id: 'migrate', freeArgs: true }).from().type(Migrate)
 *
 * The compiler rejects a key whose component is not a {@link RoleTask}.
 */
export function makeTask<K extends KeyLike<RoleTask>>(module: ModuleDef, key: K, descriptor: RoleDescriptor): MakeDsl<TypeOf<K>> {
  return declareRole('makeTask', module, key, 'task', descriptor, false);
}

/**
 * Starts the definition of a service in a module; see {@link makeTask}.
 *
 *     makeService(module, Api, { id: 'api', doc: 'serve the API', options: apiOptions }).from().type(Api)
 *
 * The compiler rejects a key whose component is not a {@link RoleService}.
 */
export function makeService<K extends KeyLike<RoleService>>(module: ModuleDef, key: K, descriptor: RoleDescriptor): MakeDsl<TypeOf<K>> {
  return declareRole('makeService', module, key, 'service', descriptor, false);
}

/** Starts the argument that names a role on a command line. */
const ROLE_PREFIX = ':';

/** The characters that the name of a role must not contain. */
const NOT_IN_A_ROLE_NAME = /[ \t\n]/;

/** The mistakes of a descriptor, each as a sentence; empty when it has none. */
export function descriptorProblems(descriptor: RoleDescriptor): string[] {
  const problems: string[] = [];
  // a program without types may give anything
  const id: unknown = descriptor.id;
  if (typeof id !== 'string' || id === '') {
    problems.push('a role needs a name: the id of its descriptor is empty');
  } else if (id.startsWith(ROLE_PREFIX) || NOT_IN_A_ROLE_NAME.test(id)) {
    problems.push(`the role name ${JSON.stringify(id)} must not start with a colon or contain a space`);
  }
  const options: unknown = descriptor.options;
  if (options !== undefined && !(options instanceof ParserDef)) {
    problems.push('the options of a role are a ParserDef');
    return problems;
  }
  const mistakes = options === undefined ? undefined : options.error();
  if (mistakes !== undefined) {
    problems.push(...mistakes.problems.map(problem => `the options of the role ${JSON.stringify(id)}: ${problem}`));
  }
  return problems;
}

/**
 * The description of the command line of a role, for the help and for the check of its
 * arguments. This is the one place that says what an absent field of a descriptor means.
 */
export function roleSchema(descriptor: RoleDescriptor): RoleParserSchema {
  return {
    id: descriptor.id,
    parser: descriptor.options ?? new ParserDef(),
    doc: descriptor.doc ?? '',
    notes: descriptor.notes ?? '',
    freeArgsAllowed: descriptor.freeArgs === true,
  };
}

/** Tells whether two descriptors describe the same command line. */
export function sameDescriptor(a: RoleDescriptor, b: RoleDescriptor): boolean {
  return a.id === b.id && a.doc === b.doc && a.notes === b.notes && a.options === b.options && (a.freeArgs === true) === (b.freeArgs === true);
}

type Start = (args: EntrypointArgs, signal: LaunchSignal) => unknown;

function describeValue(value: unknown): string {
  return value === null ? 'null' : `a value of type ${typeof value}`;
}

/**
 * Calls `start` of the component of a role and waits for what it gives. The compiler checked the
 * component where the role was declared; a program without types can still bind something else.
 */
async function started(component: unknown, args: EntrypointArgs, signal: LaunchSignal): Promise<unknown> {
  if ((typeof component !== 'object' && typeof component !== 'function') || component === null || typeof (component as { readonly start?: unknown }).start !== 'function') {
    throw new DistageError(`the component of the role is ${describeValue(component)} without a method start`);
  }
  return (component as { readonly start: Start }).start(args, signal);
}

/**
 * Runs the component of a task and waits for its end. What `start` gives back is not looked at,
 * as the compiler does not look at what a function gives back that is declared to return `void`.
 */
export async function runTask(task: unknown, args: EntrypointArgs, signal: LaunchSignal): Promise<void> {
  await started(task, args, signal);
}

/**
 * Starts the component of a service and waits until it runs. Returns the function that stops it,
 * if `start` gave one; anything else that it gave means that there is nothing to stop.
 */
export async function startService(service: unknown, args: EntrypointArgs, signal: LaunchSignal): Promise<StopService | undefined> {
  const given = await started(service, args, signal);
  return typeof given === 'function' ? (given as StopService) : undefined;
}
