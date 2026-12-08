import { describe, expect, it } from 'vitest';
import { EMPTY_ARGS, findValue, hasFlag } from '../../src/cli/index.js';
import { DistageError } from '../../src/distage/index.js';
import { makeTask } from '../../src/roles/index.js';
import { deferred, flush, rejection } from '../support/async.js';
import { Fixture, Task, descriptor, launched, optForce, optPort, str } from '../support/roles.js';

describe('a launch', () => {
  // Upstream RoleAppTest "be able to start roles", after TestStartRoles of Gore.
  it('constructs what the roles of the command line need, runs tasks before services and releases in reverse', async () => {
    const fixture = new Fixture()
      .resource('db')
      .resource('cache', str('db'))
      .resource('unused')
      .task('migrate', str('db'))
      .service('api', str('cache'))
      .service('other', str('unused'));
    await launched(fixture.app({ name: 'test' }), [':api', ':migrate']);
    // the task runs first although the service is named first; what no selected role needs is not made
    expect(fixture.journal.events).toEqual(['open db', 'open cache', 'task migrate()', 'start api()', 'stop api', 'close cache', 'close db']);
  });

  it('runs tasks and then services, each in the order of the command line and with its own arguments', async () => {
    const fixture = new Fixture().task('t1').task('t2').service('s1').service('s2').service('s3');
    await launched(fixture.app(), [':s2', '--port=1', 'x', ':t2', '-f', ':s1', ':t1', '-p', '2', '--', '-free', ':s3']);
    expect(fixture.journal.events).toEqual([
      'task t2(-f)', 'task t1(-free,p=2)', // tasks, in the order of the command line
      'start s2(x,port=1)', 'start s1()', 'start s3()', // then services, in that order
      'stop s3', 'stop s1', 'stop s2', // stopped in reverse
    ]);
  });

  it('waits for each task before the next one, and for each service to run before it starts the next one', async () => {
    const task = deferred<void>();
    const service = deferred<void>();
    const fixture = new Fixture().taskOf('t1', () => task.promise).task('t2').serviceOf('s1', { start: () => service.promise }).service('s2');
    const running = launched(fixture.app(), [':t1', ':t2', ':s1', ':s2']);
    await flush();
    expect(fixture.journal.events).toEqual(['task t1()']);
    task.resolve();
    await flush();
    expect(fixture.journal.events).toEqual(['task t1()', 'task t2()', 'start s1()']);
    service.resolve();
    await running;
    expect(fixture.journal.events).toEqual(['task t1()', 'task t2()', 'start s1()', 'start s2()', 'stop s2', 'stop s1']);
  });

  it('gives a role its options under either of their names', async () => {
    const seen: unknown[] = [];
    const fixture = new Fixture().with(module =>
      makeTask(module, Task, descriptor('read')).from().value(new Task('read', new Fixture().journal, args => {
        seen.push(findValue(args, optPort)?.value, hasFlag(args, optForce));
      })));
    await launched(fixture.app(), [':read', '-p', '8080', '--force']);
    expect(seen).toEqual(['8080', true]);
  });
});

describe('the required roles of an application', () => {
  const always = [{ role: 'always', roleParameters: { ...EMPTY_ARGS, freeArgs: ['default'] } }, { role: 'always', roleParameters: EMPTY_ARGS }];

  it('are launched after the roles of the command line, once', async () => {
    const fixture = new Fixture().task('always').task('extra').service('svc');
    await launched(fixture.app({ requiredRoles: always }), [':extra']);
    expect(fixture.journal.events).toEqual(['task extra()', 'task always(default)']);
  });

  it('take their arguments from the command line when it names them', async () => {
    const fixture = new Fixture().task('always').task('extra');
    await launched(fixture.app({ requiredRoles: always }), [':always', 'mine', ':extra']);
    expect(fixture.journal.events).toEqual(['task always(mine)', 'task extra()']);
  });

  it('are enough to launch', async () => {
    const fixture = new Fixture().task('always');
    await launched(fixture.app({ requiredRoles: always }), []);
    expect(fixture.journal.events).toEqual(['task always(default)']);
  });
});

describe('a launch that is given no signal', () => {
  it('gives its roles a signal that nobody aborts', async () => {
    const seen: unknown[] = [];
    const fixture = new Fixture().taskOf('t', (_args, signal) => {
      seen.push(signal instanceof AbortSignal, signal.aborted);
    });
    await fixture.app().run([':t']);
    expect(seen).toEqual([true, false]);
  });

  it('is refused where the environment has no AbortController to make that signal of; a launch that is given a signal needs none', async () => {
    const signal = new AbortController().signal;
    const fixture = new Fixture().resource('r').task('t', str('r'));
    const present = Object.getOwnPropertyDescriptor(globalThis, 'AbortController')!;
    try {
      Object.defineProperty(globalThis, 'AbortController', { value: undefined, configurable: true });
      // also when the command line would be refused: the launch cannot even be prepared
      for (const args of [[':t'], [':nope']]) {
        const error = await rejection(() => fixture.app().run(args));
        expect(error).toBeInstanceOf(DistageError);
        expect((error as Error).message).toBe('roles: run was given no signal, and this environment has no AbortController to make one that is never aborted: pass `signal` in the options of run');
      }
      expect(fixture.journal.events).toEqual([]);
      await fixture.app().run([':t'], { signal });
      expect(fixture.journal.events).toEqual(['open r', 'task t()', 'close r']);
    } finally {
      Object.defineProperty(globalThis, 'AbortController', present);
    }
    expect(typeof AbortController).toBe('function');
  });
});

describe('a call of run that is not as run is declared, in a program without types', () => {
  const calls: readonly (readonly [unknown, unknown, string])[] = [
    [':t', undefined, 'the command line is a list of arguments, without the name of the program'],
    [[':t', 1], undefined, 'the command line is a list of arguments, without the name of the program'],
    [[':t'], 'fast', 'the options are an object such as { signal, output, log }'],
    [[':t'], { signal: {} }, '`signal` is not an AbortSignal'],
    [[':t'], { signal: null }, '`signal` is not an AbortSignal'],
    [[':t'], { output: {} }, '`output` is not a function'],
    [undefined, { log: 1, clock: 2 }, 'the command line is a list of arguments, without the name of the program; `log` is not a function; `clock` is not a function'],
    [[':t'], { colors: 'yes', exitImmediately: 1 }, '`colors` is not a boolean; `exitImmediately` is not a boolean'],
  ];

  it.each(calls)('is refused at once, before it could fail in the middle of a launch: %j, %j', async (commandLine, options, problems) => {
    const fixture = new Fixture().resource('r').task('t', str('r'));
    const error = await rejection(() => fixture.app().run(commandLine as never, options as never));
    expect(error).toBeInstanceOf(DistageError);
    expect((error as Error).message).toBe(`roles: run was not called as it is declared: ${problems}`);
    expect(fixture.journal.events).toEqual([]);
  });

  it('is accepted with anything that has what the launcher uses of a signal', async () => {
    const seen: unknown[] = [];
    const signal = { aborted: false, reason: undefined, addEventListener: (): void => undefined, removeEventListener: (): void => undefined };
    const fixture = new Fixture().taskOf('t', (_args, given) => {
      seen.push(given);
    });
    await fixture.app().run([':t'], { signal: signal as never });
    expect(seen).toEqual([signal]);
  });
});
