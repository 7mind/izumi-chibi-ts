import type { EntrypointArgs } from '../cli/index.js';
import { type LaunchFailure, describeCause } from './errors.js';
import type { Logger } from './logger.js';
import { type StopService, runTask, startService } from './role.js';
import type { LaunchSignal } from './signal.js';

/** A role that is to be started: its name, its component and its arguments. */
export interface Entrypoint {
  readonly id: string;
  /** The component of the role, as a locator gives it. */
  readonly component: unknown;
  readonly args: EntrypointArgs;
}

/** A service that was started. */
export interface RunningService {
  readonly id: string;
  /** Stops the service; undefined when there is nothing to stop. */
  readonly stop: StopService | undefined;
}

/** What starting services came to. */
export interface Startup {
  /** The services that run, in the order of their start. */
  readonly running: readonly RunningService[];
  /** Why the start ended early, when a service failed to start. */
  readonly failure: LaunchFailure | undefined;
}

/**
 * Runs tasks one after another. The first failure ends the run and is returned: the tasks after
 * it are not started. A signal that is aborted when the next task is due is such a failure.
 */
export async function runTasks(tasks: readonly Entrypoint[], signal: LaunchSignal, log: Logger): Promise<LaunchFailure | undefined> {
  for (const { id, component, args } of tasks) {
    if (signal.aborted) {
      return { phase: 'interrupt', role: id, cause: signal.reason };
    }
    log.info('Task is about to start', { task: id });
    try {
      await runTask(component, args, signal);
    } catch (cause) {
      return { phase: 'task', role: id, cause };
    }
    log.info('Task finished', { task: id });
  }
  return undefined;
}

/**
 * Starts services one after another, each when the one before it runs. A service that fails to
 * start ends the startup: the services after it are not started. A signal that is aborted when
 * the next service is due ends the startup too, and that is no failure. Stopping what runs is up
 * to the caller in either case.
 */
export async function startServices(services: readonly Entrypoint[], signal: LaunchSignal, log: Logger): Promise<Startup> {
  const running: RunningService[] = [];
  for (const { id, component, args } of services) {
    if (signal.aborted) {
      break;
    }
    log.info('Role is about to initialize', { role: id });
    let stop: StopService | undefined;
    try {
      stop = await startService(component, args, signal);
    } catch (cause) {
      return { running, failure: { phase: 'start', role: id, cause } };
    }
    running.push({ id, stop });
    log.info('Role initialized', { role: id });
  }
  return { running, failure: undefined };
}

/**
 * Stops services in the reverse order of their start, one after another. Every one of them is
 * stopped, whatever the others do; the failures are returned.
 */
export async function stopServices(running: readonly RunningService[], log: Logger): Promise<LaunchFailure[]> {
  const failures: LaunchFailure[] = [];
  for (const { id, stop } of [...running].reverse()) {
    if (stop === undefined) {
      continue;
    }
    try {
      await stop();
    } catch (cause) {
      failures.push({ phase: 'stop', role: id, cause });
      log.error('Role failed to stop', { role: id, error: describeCause(cause) });
      continue;
    }
    log.info('Role stopped', { role: id });
  }
  return failures;
}
