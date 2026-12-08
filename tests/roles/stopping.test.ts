import { getEventListeners } from 'node:events';
import { describe, expect, it } from 'vitest';
import { EMPTY_ARGS } from '../../src/cli/index.js';
import { DistageError } from '../../src/distage/index.js';
import { LaunchError, ShutdownInitiator, makeService, makeTask } from '../../src/roles/index.js';
import { deferred, flush } from '../support/async.js';
import { Fixture, Service, Task, descriptor, failed, launch, launched, str } from '../support/roles.js';

/** Options of a launch that waits for a request to end, as a program does. */
function waiting(signal?: AbortSignal): { readonly exitImmediately: false; readonly signal?: AbortSignal } {
  return signal === undefined ? { exitImmediately: false } : { exitImmediately: false, signal };
}

// After TestServicesRunUntilTheContextEnds of Gore.
describe('services', () => {
  it('run until the signal of the launch is aborted, are then stopped in reverse and their components released', async () => {
    const up = deferred<void>();
    const fixture = new Fixture().resource('db').service('a', str('db')).serviceOf('b', { start: () => up.resolve() });
    const controller = new AbortController();
    let settled = false;
    const running = launch(fixture.app(), [':a', ':b'], waiting(controller.signal)).finally(() => {
      settled = true;
    });
    await up.promise;
    await flush();
    // the application does not end by itself
    expect(settled).toBe(false);
    expect(fixture.journal.events).toEqual(['open db', 'start a()', 'start b()']);

    controller.abort();
    const { error, log } = await running;
    // a requested end is not a failure
    expect(error).toBeUndefined();
    expect(fixture.journal.events).toEqual(['open db', 'start a()', 'start b()', 'stop b', 'stop a', 'close db']);
    const waited = log.indexOf('level=INFO msg="Waiting for termination..."');
    const requested = log.indexOf('level=WARN msg="Termination requested"');
    expect(waited).toBeGreaterThan(0);
    expect(requested).toBeGreaterThan(waited);
    // the launcher leaves nothing behind on a signal that outlives the launch
    expect(getEventListeners(controller.signal, 'abort')).toEqual([]);
  });

  it('receive the signal of the launch, and their stop function is called after it was aborted', async () => {
    const up = deferred<void>();
    const seen: string[] = [];
    const fixture = new Fixture().serviceOf('s', {
      start: signal => {
        signal.addEventListener('abort', () => seen.push(`aborted: ${String(signal.reason)}`));
        up.resolve();
      },
      stop: () => {
        seen.push('stopped');
      },
    });
    const controller = new AbortController();
    const running = launched(fixture.app(), [':s'], waiting(controller.signal));
    await up.promise;
    controller.abort(new Error('enough'));
    await running;
    expect(seen).toEqual(['aborted: Error: enough', 'stopped']);
  });

  it('are stopped at once in a launch that is told to exit immediately', async () => {
    const fixture = new Fixture().service('a').service('b');
    const { log } = await launched(fixture.app(), [':a', ':b']);
    expect(fixture.journal.events).toEqual(['start a()', 'start b()', 'stop b', 'stop a']);
    expect(log).not.toContain('Waiting for termination');
  });
});

// Upstream RoleAppTest "Roles have access to AppShutdownInitiator", after TestShutdownInitiator of Gore.
describe('a component that asks for the end of the application', () => {
  /** A service that asks for the end after it has started, twice. */
  function selfStopping(cause: unknown): Fixture {
    const fixture = new Fixture().resource('r');
    return fixture.with(module =>
      makeService(module, Service, descriptor('s')).from().func([ShutdownInitiator], shutdown =>
        new Service('s', fixture.journal, {
          start: () => {
            setImmediate(() => {
              shutdown.initiate(cause);
              shutdown.initiate(new Error('only the first call counts'));
            });
          },
        })));
  }
  const required = { requiredRoles: [{ role: 's', roleParameters: EMPTY_ARGS }] };

  it('ends it as an abort of the signal does, and that is no failure', async () => {
    const fixture = selfStopping(undefined);
    const controller = new AbortController();
    const { log } = await launched(fixture.app(required), [], waiting(controller.signal));
    expect(fixture.journal.events).toEqual(['start s()', 'stop s']);
    expect(log).toContain('level=INFO msg="Shutdown initiated by the application"');
    expect(log).not.toContain('Termination requested');
    // the launch listened to the signal while it waited, and no longer does
    expect(getEventListeners(controller.signal, 'abort')).toEqual([]);
  });

  it('makes the launch fail with the cause it gives, after the services were stopped', async () => {
    const boom = new Error('the listener died');
    const fixture = selfStopping(boom);
    const { error } = await failed(fixture.app(required), [], waiting());
    expect(error).toBeInstanceOf(LaunchError);
    expect(error).toBeInstanceOf(DistageError);
    expect(error.message).toBe('shutdown initiated by the application: Error: the listener died');
    expect(error.cause).toBe(boom);
    expect((error as LaunchError).failures).toEqual([{ phase: 'shutdown', role: undefined, cause: boom }]);
    expect(fixture.journal.events).toEqual(['start s()', 'stop s']);
  });

  it('does not keep the services from starting when it asks during a task: they are stopped at once', async () => {
    const fixture = new Fixture().service('s');
    fixture.with(module => makeTask(module, Task, descriptor('t')).from().func([ShutdownInitiator], shutdown => new Task('t', fixture.journal, () => shutdown.initiate())));
    const { log } = await launched(fixture.app(), [':s', ':t'], waiting());
    expect(fixture.journal.events).toEqual(['task t()', 'start s()', 'stop s']);
    expect(log).toContain('msg="Shutdown initiated by the application"');
  });

  it('makes a launch without services fail with its cause too', async () => {
    const boom = new Error('gave up');
    const fixture = new Fixture();
    fixture.with(module => makeTask(module, Task, descriptor('t')).from().func([ShutdownInitiator], shutdown => new Task('t', fixture.journal, () => shutdown.initiate(boom))));
    const { error } = await failed(fixture.app(), [':t'], waiting());
    expect(error.cause).toBe(boom);
    expect((error as LaunchError).failures).toEqual([{ phase: 'shutdown', role: undefined, cause: boom }]);
  });

  it('can hand the function on: it does not depend on the object it came with', async () => {
    const fixture = new Fixture().service('s');
    fixture.with(module => makeTask(module, Task, descriptor('t')).from().func([ShutdownInitiator], ({ initiate }) => new Task('t', fixture.journal, () => initiate())));
    await launched(fixture.app(), [':s', ':t'], waiting());
    expect(fixture.journal.events).toEqual(['task t()', 'start s()', 'stop s']);
  });
});

// After TestInterruptedBeforeTheWorkIsDone of Gore.
describe('a launch whose signal is aborted before the work is done', () => {
  it('starts no further task when a task was running, starts no service, releases, and fails', async () => {
    const controller = new AbortController();
    const reason = new Error('SIGTERM');
    const fixture = new Fixture().resource('r').taskOf('first', () => controller.abort(reason), str('r')).task('second').service('svc');
    const { error } = await failed(fixture.app(), [':first', ':second', ':svc'], waiting(controller.signal));
    expect(error).toBeInstanceOf(LaunchError);
    expect(error.message).toBe('interrupted before the task :second: Error: SIGTERM');
    expect(error.cause).toBe(reason);
    expect((error as LaunchError).failures).toEqual([{ phase: 'interrupt', role: 'second', cause: reason }]);
    expect(fixture.journal.events).toEqual(['open r', 'task first()', 'close r']);
  });

  it('ends well when the last task was running and there is nothing left to do', async () => {
    const controller = new AbortController();
    const fixture = new Fixture().task('first').taskOf('last', () => controller.abort());
    await launched(fixture.app(), [':first', ':last'], waiting(controller.signal));
    expect(fixture.journal.events).toEqual(['task first()', 'task last()']);
  });

  it('starts no further service when a service was starting, stops those that run, and ends well', async () => {
    const controller = new AbortController();
    const fixture = new Fixture().serviceOf('s1', { start: () => controller.abort() }).service('s2');
    const { log } = await launched(fixture.app(), [':s1', ':s2'], waiting(controller.signal));
    expect(fixture.journal.events).toEqual(['start s1()', 'stop s1']);
    expect(log).toContain('level=WARN msg="Termination requested"');
  });

  it('starts no service when the last task was running, and ends well', async () => {
    const controller = new AbortController();
    const fixture = new Fixture().taskOf('t', () => controller.abort()).service('s');
    await launched(fixture.app(), [':s', ':t'], waiting(controller.signal));
    expect(fixture.journal.events).toEqual(['task t()']);
  });

  it('constructs nothing when the signal was aborted before the launch, and fails', async () => {
    const controller = new AbortController();
    controller.abort();
    const fixture = new Fixture().resource('r').task('t', str('r'));
    const { error, log } = await failed(fixture.app(), [':t'], waiting(controller.signal));
    expect(error.message).toBe('interrupted before the components were constructed: AbortError: This operation was aborted');
    expect((error as LaunchError).failures).toEqual([{ phase: 'interrupt', role: undefined, cause: controller.signal.reason }]);
    expect(fixture.journal.events).toEqual([]);
    // the command line and the plan were in order
    expect(log).toContain('msg="Planning finished"');
  });

  it('lets a task that watches the signal end early', async () => {
    const controller = new AbortController();
    const started = deferred<void>();
    const fixture = new Fixture()
      .taskOf('long', (_args, signal) => new Promise<void>(resolve => {
        signal.addEventListener('abort', () => {
          fixture.journal.add('long gave up');
          resolve();
        });
        started.resolve();
      }))
      .task('next');
    const running = failed(fixture.app(), [':long', ':next'], waiting(controller.signal));
    await started.promise;
    await flush();
    expect(fixture.journal.events).toEqual(['task long()']);
    controller.abort();
    expect((await running).error.message).toContain('interrupted before the task :next');
    expect(fixture.journal.events).toEqual(['task long()', 'long gave up']);
  });

  it('waits for a service that is starting, and stops it when it has started', async () => {
    const controller = new AbortController();
    const starting = deferred<void>();
    const go = deferred<void>();
    const fixture = new Fixture().serviceOf('slow', {
      start: () => {
        starting.resolve();
        return go.promise;
      },
    }).service('never');
    const running = launched(fixture.app(), [':slow', ':never'], waiting(controller.signal));
    await starting.promise;
    controller.abort();
    await flush();
    expect(fixture.journal.events).toEqual(['start slow()']);
    go.resolve();
    await running;
    expect(fixture.journal.events).toEqual(['start slow()', 'stop slow']);
  });
});
