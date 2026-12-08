import { describe, expect, it } from 'vitest';
import type { EntrypointArgs } from '../../src/cli/index.js';
import { DistageError, PlanningError, ProvisioningError, ReleaseError } from '../../src/distage/index.js';
import { LaunchError, type LaunchFailure, type RoleService, type RoleTask, type StopService, makeService, makeTask } from '../../src/roles/index.js';
import { Fixture, type Launched, descriptor, failed, launched, str } from '../support/roles.js';

const boom = new Error('boom');
const fail = (): never => {
  throw boom;
};

function launchError(result: Launched): LaunchError {
  if (!(result.error instanceof LaunchError)) {
    throw new Error('the launch failed with something else than a failure of its roles', { cause: result.error });
  }
  return result.error;
}

/** A role whose `start` is whatever the test needs, under the key of the class it makes for the occasion. */
function roleOf(start: (args: EntrypointArgs, signal: AbortSignal) => unknown): new () => RoleTask & RoleService {
  return class {
    start(args: EntrypointArgs, signal: AbortSignal): void {
      return start(args, signal) as void;
    }
  };
}

// After TestFailures of Gore.
describe('a task that fails', () => {
  it('ends the launch: later tasks and the services do not start, and what was acquired is released', async () => {
    const fixture = new Fixture().resource('r').task('t1', str('r')).taskOf('bad', fail).task('t3').service('s');
    const error = launchError(await failed(fixture.app(), [':t1', ':bad', ':t3', ':s']));
    expect(error.message).toBe('the task :bad failed: Error: boom');
    expect(error).toBeInstanceOf(DistageError);
    expect(error.name).toBe('LaunchError');
    // the cause is not lost
    expect(error.cause).toBe(boom);
    expect(error.failures).toEqual([{ phase: 'task', role: 'bad', cause: boom }]);
    expect(Object.isFrozen(error.failures)).toBe(true);
    expect(fixture.journal.events).toEqual(['open r', 'task t1()', 'task bad()', 'close r']);
  });

  it('may throw where it is called or reject the promise it returned, with anything', async () => {
    for (const [body, described] of [
      [(): never => { throw new TypeError('in a task'); }, 'TypeError: in a task'],
      [async (): Promise<void> => { throw new RangeError('later'); }, 'RangeError: later'],
      [(): Promise<void> => Promise.reject('a text'), 'a text'],
      [(): never => { throw undefined; }, 'undefined'],
      [(): never => { throw Object.create(null); }, '[object Object]'],
    ] as const) {
      const fixture = new Fixture().resource('r').taskOf('t', body, str('r')).task('after');
      const error = launchError(await failed(fixture.app(), [':t', ':after']));
      expect(error.message).toBe(`the task :t failed: ${described}`);
      expect(fixture.journal.events).toEqual(['open r', 'task t()', 'close r']);
    }
  });

  it('is logged with its stack at the level debug only', async () => {
    const fixture = new Fixture().taskOf('bad', fail);
    const quiet = await failed(fixture.app(), [':bad']);
    expect(quiet.log).not.toContain('boom');
    const { log } = await failed(fixture.app(), ['-ll', 'debug', '-lf', 'json', ':bad']);
    const failure = log.trimEnd().split('\n').map(line => JSON.parse(line) as Record<string, unknown>).find(record => record['msg'] === 'Failure');
    expect(failure).toMatchObject({ level: 'DEBUG', phase: 'task', role: 'bad', error: 'Error: boom', stack: boom.stack });
  });
});

describe('a service that fails to start', () => {
  it('ends the launch: later services do not start, those that run are stopped in reverse, and what was acquired is released', async () => {
    const fixture = new Fixture().resource('r').service('s1', str('r')).service('s2').serviceOf('bad', { start: fail }).service('s4');
    const error = launchError(await failed(fixture.app(), [':s1', ':s2', ':bad', ':s4']));
    expect(error.message).toBe('the service :bad failed to start: Error: boom');
    expect(error.failures).toEqual([{ phase: 'start', role: 'bad', cause: boom }]);
    expect(fixture.journal.events).toEqual(['open r', 'start s1()', 'start s2()', 'start bad()', 'stop s2', 'stop s1', 'close r']);
  });

  it('may throw where it is called or reject the promise it returned', async () => {
    const sync = roleOf(() => {
      throw new Error('at once');
    });
    const later = roleOf(() => Promise.reject(new Error('later')));
    const fixture = new Fixture().service('s1');
    fixture.with(module => makeService(makeService(module, sync, { id: 'sync' }).from().type(sync), later, { id: 'later' }).from().type(later));
    expect((await failed(fixture.app(), [':s1', ':sync'])).error.message).toBe('the service :sync failed to start: Error: at once');
    expect((await failed(fixture.app(), [':s1', ':later'])).error.message).toBe('the service :later failed to start: Error: later');
    expect(fixture.journal.events).toEqual(['start s1()', 'stop s1', 'start s1()', 'stop s1']);
  });

  it('does not make the launch wait for a request to end', async () => {
    const fixture = new Fixture().service('s1').serviceOf('bad', { start: fail });
    const { error, log } = await failed(fixture.app(), [':s1', ':bad'], { exitImmediately: false });
    expect(error.message).toBe('the service :bad failed to start: Error: boom');
    expect(log).not.toContain('Waiting for termination');
    expect(fixture.journal.events).toEqual(['start s1()', 'start bad()', 'stop s1']);
  });
});

describe('a service that fails to stop', () => {
  it('does not keep the others from being stopped or the components from being released; every failure is reported', async () => {
    const oops = new Error('oops');
    const fixture = new Fixture().resource('r').serviceOf('s1', { stop: fail }).service('s2', str('r')).serviceOf('s3', { stop: () => Promise.reject(oops) });
    const result = await failed(fixture.app(), [':s1', ':s2', ':s3']);
    const error = launchError(result);
    expect(error.message).toBe('2 failures:\n  1. the service :s3 failed to stop: Error: oops\n  2. the service :s1 failed to stop: Error: boom');
    expect(error.failures).toEqual([{ phase: 'stop', role: 's3', cause: oops }, { phase: 'stop', role: 's1', cause: boom }]);
    expect(error.cause).toBe(oops);
    expect(fixture.journal.events).toEqual(['open r', 'start s1()', 'start s2()', 'start s3()', 'stop s3', 'stop s2', 'stop s1', 'close r']);
    // the log tells which services stopped and which did not
    for (const line of ['level=ERROR msg="Role failed to stop" role=s3 error="Error: oops"\n', 'level=INFO msg="Role stopped" role=s2\n', 'level=ERROR msg="Role failed to stop" role=s1 error="Error: boom"\n']) {
      expect(result.log).toContain(line);
    }
    expect(result.log).not.toMatch(/msg="Role stopped" role=s[13]/);
  });

  it('may throw where it is called', async () => {
    const throwing = roleOf(() => (): never => {
      throw new Error('cannot stop');
    });
    const fixture = new Fixture().service('s');
    fixture.with(module => makeService(module, throwing, { id: 'throwing' }).from().type(throwing));
    const error = launchError(await failed(fixture.app(), [':s', ':throwing']));
    expect(error.message).toBe('the service :throwing failed to stop: Error: cannot stop');
    expect(fixture.journal.events).toEqual(['start s()', 'stop s']);
  });
});

describe('what start gives back', () => {
  it('is, for a service, the function that stops it, at once or as the value of a promise or of any thenable', async () => {
    const stops: string[] = [];
    const stopOf = (id: string): StopService => () => {
      stops.push(id);
    };
    const direct = roleOf(() => stopOf('direct'));
    const promised = roleOf(async () => stopOf('promised'));
    const thenable = roleOf(() => ({ then: (resolve: (stop: StopService) => void): void => resolve(stopOf('thenable')) }));
    const slow = roleOf(() => (): Promise<void> => Promise.resolve().then(() => {
      stops.push('slow');
    }));
    const roles = [['direct', direct], ['promised', promised], ['thenable', thenable], ['slow', slow]] as const;
    const fixture = new Fixture().with(module => roles.reduce((m, [id, role]) => makeService(m, role, { id }).from().type(role), module));
    await launched(fixture.app(), [':direct', ':promised', ':thenable', ':slow']);
    // each stop function is awaited before the next one is called
    expect(stops).toEqual(['slow', 'thenable', 'promised', 'direct']);
  });

  it('is nothing for a service that has nothing to stop', async () => {
    const quiet = roleOf(() => undefined);
    const fixture = new Fixture().service('s');
    fixture.with(module => makeService(module, quiet, { id: 'n' }).from().type(quiet));
    const { log } = await launched(fixture.app(), [':s', ':n']);
    expect(fixture.journal.events).toEqual(['start s()', 'stop s']);
    expect(log).toContain('msg="Role initialized" role=n');
    expect(log).not.toContain('msg="Role stopped" role=n');
  });

  it('is not looked at where the compiler does not look either: a function that is declared to return nothing may return something', async () => {
    // what a `void` function returns is ignored by the compiler; a launcher that refused it would refuse programs that compile
    const count: (item: string) => void = (item: string) => [item].push(item);
    const task = roleOf(() => count('x'));
    const service = roleOf(() => count('y'));
    const fixture = new Fixture();
    fixture.with(module => makeService(makeTask(module, task, { id: 'task' }).from().type(task), service, { id: 'service' }).from().type(service));
    await launched(fixture.app(), [':task', ':service']);
  });

  it('is asked of a component that has a method start; another one, bound by a program without types, is a failure of the role', async () => {
    const fixture = new Fixture().resource('r').task('first', str('r'));
    fixture.with(module => makeTask(makeService(module, String as never, { id: 'text' }).named('text').from().value('no role' as never), Number as never, { id: 'nothing' }).named('nothing').from().value(null as never));
    expect((await failed(fixture.app(), [':first', ':nothing'])).error.message).toBe('the task :nothing failed: the component of the role is null without a method start');
    expect((await failed(fixture.app(), [':first', ':text'])).error.message).toBe('the service :text failed to start: the component of the role is a value of type string without a method start');
    expect(fixture.journal.events).toEqual(['open r', 'task first()', 'close r', 'open r', 'task first()', 'close r']);
  });
});

describe('a release that fails', () => {
  /** Two resources; the one that is released first fails to be released. */
  function leaky(): Fixture {
    const fixture = new Fixture().resource('fine');
    return fixture.with(module => module.make(String).named('leaky').from().resource([], () => 'leaky', () => {
      fixture.journal.add('close leaky');
      throw new Error('cannot close');
    })).task('ok', str('leaky'), str('fine')).taskOf('bad', fail, str('leaky'), str('fine'));
  }

  it('does not keep the other releases from running, and is the failure of a launch that went well otherwise', async () => {
    const fixture = leaky();
    const error = launchError(await failed(fixture.app(), [':ok']));
    expect(error.message).toBe('distage: 1 of the releases failed:\n  - String@leaky: Error: cannot close');
    expect(error.failures).toHaveLength(1);
    const [failure] = error.failures as [LaunchFailure];
    expect([failure.phase, failure.role]).toEqual(['release', undefined]);
    expect(failure.cause).toBeInstanceOf(ReleaseError);
    expect(error.cause).toBe(failure.cause);
    expect(fixture.journal.events).toEqual(['open fine', 'task ok()', 'close leaky', 'close fine']);
  });

  it('is reported together with what else went wrong', async () => {
    const result = await failed(leaky().app(), [':ok', ':bad']);
    const error = launchError(result);
    expect(error.message).toBe('2 failures:\n  1. the task :bad failed: Error: boom\n  2. distage: 1 of the releases failed:\n       - String@leaky: Error: cannot close');
    expect(error.failures.map(failure => failure.phase)).toEqual(['task', 'release']);
    expect(error.cause).toBe(boom);
    expect(result.log.trimEnd().split('\n').at(-1)).toContain('msg="Application finished"');
  });
});

describe('a component that cannot be made, and a plan that cannot be made', () => {
  const fixture = new Fixture().resource('r').with(module => module.make(Number).from().func([str('r')], fail)).task('needs-number', Number).task('needs-nothing-bound', Boolean);

  it('end the launch with the error of the core as it is, after what was acquired was released', async () => {
    const provisioning = await failed(fixture.app(), [':needs-number']);
    expect(provisioning.error).toBeInstanceOf(ProvisioningError);
    expect(provisioning.error.message).toMatch(/^distage: cannot produce Number:\n {2}- Number <- make Number <- function fail\(String@r\) \(at .*\): Error: boom$/);
    expect(provisioning.error.cause).toBe(boom);
    expect(fixture.journal.events).toEqual(['open r', 'close r']);
    expect(provisioning.log).not.toContain('Going to run tasks');

    const planning = await failed(fixture.app(), [':needs-nothing-bound']);
    expect(planning.error).toBeInstanceOf(PlanningError);
    expect(planning.error.message).toContain('missing binding: Boolean');
    expect(planning.log).not.toContain('Planning finished');
    // nothing more was constructed
    expect(fixture.journal.events).toEqual(['open r', 'close r']);
  });
});

describe('a launch error', () => {
  it('says what failed in each part of a launch', () => {
    const cause = new Error('why');
    const lines: readonly (readonly [LaunchFailure, string])[] = [
      [{ phase: 'interrupt', role: undefined, cause }, 'interrupted before the components were constructed: Error: why'],
      [{ phase: 'interrupt', role: 'r', cause }, 'interrupted before the task :r: Error: why'],
      [{ phase: 'task', role: 'r', cause }, 'the task :r failed: Error: why'],
      [{ phase: 'start', role: 'r', cause }, 'the service :r failed to start: Error: why'],
      [{ phase: 'stop', role: 'r', cause }, 'the service :r failed to stop: Error: why'],
      [{ phase: 'release', role: undefined, cause }, 'Error: why'],
      [{ phase: 'shutdown', role: undefined, cause }, 'shutdown initiated by the application: Error: why'],
    ];
    for (const [failure, line] of lines) {
      expect(new LaunchError([failure]).message).toBe(line);
    }
    const all = new LaunchError(lines.map(([failure]) => failure));
    expect(all.message).toBe(`7 failures:\n${lines.map(([, line], i) => `  ${i + 1}. ${line}`).join('\n')}`);
    // a failure that is a launch error itself keeps its lines together
    const nested = new LaunchError([{ phase: 'start', role: 'outer', cause: all }, { phase: 'stop', role: 'other', cause }]);
    expect(nested.message.split('\n').slice(0, 4)).toEqual(['2 failures:', '  1. the service :outer failed to start: 7 failures:', '       1. interrupted before the components were constructed: Error: why', '       2. interrupted before the task :r: Error: why']);
    expect(nested.message.split('\n').at(-1)).toBe('  2. the service :other failed to stop: Error: why');
    expect(() => new LaunchError([])).toThrow(/internal error/);
  });
});
