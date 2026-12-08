/**
 * Defects that an independent review of the role launcher found on 8 December 2026, each with the
 * input that showed it. Every test failed before its correction.
 */
import { describe, expect, it } from 'vitest';
import { EMPTY_ARGS, type RoleArgs } from '../../src/cli/index.js';
import { Activation, Axis, DefinitionError, ModuleDef } from '../../src/distage/index.js';
import {
  type HostProcess,
  type HostSignal,
  LaunchError,
  Logger,
  RoleApp,
  type RoleService,
  type RoleTask,
  ShutdownInitiator,
  type StopService,
  bundledRoles,
  createLogger,
  formatText,
  makeService,
  makeTask,
  runMain,
} from '../../src/roles/index.js';
import { deferred, flush } from '../support/async.js';
import { Fixture, TEST_TIME, Task, descriptor, failed, launch, launched, str } from '../support/roles.js';

const phases = (error: unknown): string[] =>
  (error as LaunchError).failures.map(failure => `${failure.phase}${failure.role === undefined ? '' : `:${failure.role}`}`);

describe('a log that cannot be written', () => {
  // what the sink threw went through the launcher: the services it had started kept running
  it('does not keep the launcher from stopping what it started, and is reported once', async () => {
    const fixture = new Fixture().resource('db').service('a', str('db')).service('b');
    const { error } = await failed(fixture.app(), [':a', ':b'], {
      log: text => {
        if (text.includes('msg="Role initialized" role=b') || text.includes('Going to shut down')) {
          throw new Error('disk full');
        }
      },
    });
    expect(fixture.journal.events).toEqual(['open db', 'start a()', 'start b()', 'stop b', 'stop a', 'close db']);
    expect(error).toBeInstanceOf(LaunchError);
    expect(phases(error)).toEqual(['log']);
    expect(error.message).toBe('the log of the launch could not be written: Error: disk full');
  });

  it('does not hide what else failed: a service that does not stop, a task', async () => {
    const stopping = new Fixture().service('a').serviceOf('b', { stop: () => { throw new Error('stop of b failed'); } });
    const first = await failed(stopping.app(), [':a', ':b'], {
      log: text => {
        if (text.includes('Role failed to stop')) {
          throw new Error('EAGAIN');
        }
      },
    });
    expect(stopping.journal.events).toEqual(['start a()', 'start b()', 'stop b', 'stop a']);
    expect(phases(first.error)).toEqual(['stop:b', 'log']);

    const task = new Fixture().resource('db').taskOf('t', () => { throw new Error('the task failed'); }, str('db'));
    const second = await failed(task.app(), [':t'], {
      log: text => {
        if (text.includes('Application finished')) {
          throw new Error('EAGAIN');
        }
      },
    });
    expect(task.journal.events).toEqual(['open db', 'task t()', 'close db']);
    expect(phases(second.error)).toEqual(['task:t', 'log']);
  });

  it('does not interrupt the launch while it waits for the request to end', async () => {
    const fixture = new Fixture().resource('db').service('a', str('db'));
    const controller = new AbortController();
    const up = deferred<void>();
    const running = launch(fixture.app(), [':a'], {
      exitImmediately: false,
      signal: controller.signal,
      log: text => {
        if (text.includes('Waiting for termination')) {
          up.resolve();
        }
        if (text.includes('Termination requested')) {
          throw new Error('EAGAIN');
        }
      },
    });
    await up.promise;
    controller.abort();
    const { error } = await running;
    expect(fixture.journal.events).toEqual(['open db', 'start a()', 'stop a', 'close db']);
    expect(phases(error)).toEqual(['log']);
  });

  it('is the same for the logger that the application binds, which :all-roles logs with', async () => {
    const fixture = new Fixture().with(module => module.append(bundledRoles)).service('a').service('b');
    fixture.with(module => module.make(Logger).from().value(createLogger({
      level: 'info',
      clock: () => TEST_TIME,
      write: record => {
        if (record.message === 'Role initialized' && record.fields['role'] === 'b') {
          throw new Error('the transport of the application log is gone');
        }
      },
    })));
    const { error } = await failed(fixture.app(), [':all-roles']);
    expect(fixture.journal.events).toEqual(['start a()', 'start b()', 'stop b', 'stop a']);
    expect(phases(error)).toEqual(['log']);
    expect(String((error as LaunchError).cause)).toBe('Error: the transport of the application log is gone');
  });

  it('is not caused by a clock that gives something else than a date', async () => {
    const up = deferred<void>();
    const fixture = new Fixture().serviceOf('a', { start: () => up.resolve() });
    const controller = new AbortController();
    const running = launched(fixture.app(), ['-ll', 'warn', ':a'], { clock: (() => 1_800_000_000_000) as never, signal: controller.signal, exitImmediately: false });
    await up.promise;
    await flush();
    controller.abort();
    const { log } = await running;
    expect(log).toBe('time=1800000000000 level=WARN msg="Termination requested"\n');
    expect(fixture.journal.events).toEqual(['start a()', 'stop a']);
  });

  it('is not caused by a value that cannot be described', async () => {
    // a revoked proxy throws on every use, `instanceof` and conversion to a string included
    const { proxy, revoke } = Proxy.revocable({}, {});
    revoke();
    const fixture = new Fixture().service('a').serviceOf('b', { stop: () => { throw proxy; } });
    const { error, log } = await failed(fixture.app(), [':a', ':b']);
    expect(fixture.journal.events).toEqual(['start a()', 'start b()', 'stop b', 'stop a']);
    expect(phases(error)).toEqual(['stop:b']);
    expect(error.message).toBe('the service :b failed to stop: a value that cannot be described');
    expect(log).toContain('msg="Role failed to stop" role=b error="a value that cannot be described"');
  });

  it('is not caused by a field that contains itself', () => {
    const list: unknown[] = ['a'];
    list.push(list);
    expect(formatText({ time: TEST_TIME, level: 'info', message: 'm', fields: { list } })).toBe('time=2026-12-06T12:00:00.000Z level=INFO msg=m list="[a [...]]"');
  });
});

describe('one component declared as two roles, or as a role and not as one', () => {
  const Repo = Axis.of('repo', ['prod', 'dummy']);
  const journal: string[] = [];
  class Migrate implements RoleTask {
    constructor(private readonly what: string) {}
    start(): void {
      journal.push(this.what);
    }
  }
  class Worker implements RoleTask, RoleService {
    start(): void {
      journal.push('start consumer');
    }
  }

  // a role was launched under an activation where it has no binding, with the component of the other declaration
  it.each<[string, () => ModuleDef, RegExp]>([
    [
      'two names for one key, under different choices',
      () => makeTask(
        makeTask(new ModuleDef(), Migrate, { id: 'migrate' }).tagged(Repo, 'prod').from().func([], () => new Migrate('THE REAL MIGRATION RAN')),
        Migrate, { id: 'migrate-dry' },
      ).tagged(Repo, 'dummy').from().func([], () => new Migrate('a dry run')),
      /the component Migrate is declared as the role "migrate" at .* and as the role "migrate-dry" at .*; one component is one role, under one name/,
    ],
    [
      'a task and a service on one key',
      () => makeService(
        makeTask(new ModuleDef(), Worker, { id: 'migrate' }).tagged(Repo, 'prod').from().type(Worker),
        Worker, { id: 'consume' },
      ).tagged(Repo, 'dummy').from().type(Worker),
      /the component Worker is declared as the role "migrate" at .* and as the role "consume" at /,
    ],
    [
      'a role under one choice and a plain component of the same key under another',
      () => makeTask(new ModuleDef(), Migrate, { id: 'report' }).tagged(Repo, 'prod').from().func([], () => new Migrate('the role'))
        .make(Migrate).tagged(Repo, 'dummy').from().func([], () => new Migrate('the plain component was started as the role')),
      /the role "report": its component Migrate has a definition at .* that does not declare the role; every definition of the component of a role declares it, with makeTask or makeService/,
    ],
  ])('is a mistake that every launch and every check reports: %s', async (_, module, message) => {
    journal.length = 0;
    const app = new RoleApp({ module: module() });
    expect(() => app.check()).toThrow(message);
    const { error } = await failed(app, ['-u', 'repo:dummy', ':migrate']);
    expect(error).toBeInstanceOf(DefinitionError);
    expect(error.message).toMatch(message);
    expect(journal).toEqual([]);
  });

  it('is no mistake for a modification of the component of a role', async () => {
    journal.length = 0;
    const module = makeTask(new ModuleDef(), Migrate, { id: 'migrate' }).from().func([], () => new Migrate('migrated'))
      .modify(Migrate).by([], () => new Migrate('migrated, as modified'));
    await launched(new RoleApp({ module }), [':migrate']);
    expect(journal).toEqual(['migrated, as modified']);
  });
});

describe('the cause that a component gives for ending the application', () => {
  const cause = new Error('the connection is lost');

  // it was read once, after the services had started: given earlier or later, it was lost or misplaced
  it('is reported when a task fails afterwards, or the launch is interrupted', async () => {
    class T1 implements RoleTask {
      constructor(private readonly shutdown: ShutdownInitiator, private readonly afterwards: () => void) {}
      start(): void {
        this.shutdown.initiate(cause);
        this.afterwards();
      }
    }
    class T2 implements RoleTask {
      start(): void {
        throw new Error('t2 failed');
      }
    }
    const app = (afterwards: () => void): RoleApp => new RoleApp({
      module: makeTask(makeTask(new ModuleDef(), T1, { id: 't1' }).from().func([ShutdownInitiator], shutdown => new T1(shutdown, afterwards)), T2, { id: 't2' }).from().type(T2),
    });
    expect(phases((await failed(app(() => undefined), [':t1', ':t2'])).error)).toEqual(['shutdown', 'task:t2']);
    expect(phases((await failed(app(() => { throw new Error('t1 gave up'); }), [':t1'])).error)).toEqual(['shutdown', 'task:t1']);
    const controller = new AbortController();
    const interrupted = await failed(app(() => controller.abort(new Error('SIGTERM'))), [':t1', ':t2'], { signal: controller.signal });
    expect(phases(interrupted.error)).toEqual(['shutdown', 'interrupt:t2']);
    expect((interrupted.error as LaunchError).cause).toBe(cause);
  });

  it('comes before the failure of the service that gave it and then did not start', async () => {
    class S implements RoleService {
      constructor(private readonly shutdown: ShutdownInitiator) {}
      start(): StopService {
        this.shutdown.initiate(cause);
        throw new Error('s cannot start');
      }
    }
    const { error } = await failed(new RoleApp({ module: makeService(new ModuleDef(), S, { id: 's' }).from().type(S, [ShutdownInitiator]) }), [':s']);
    expect(phases(error)).toEqual(['shutdown', 'start:s']);
    expect((error as LaunchError).cause).toBe(cause);
  });

  it('makes the launch fail when it is given while the services are stopped, or while the components are released', async () => {
    class S implements RoleService {
      constructor(private readonly shutdown: ShutdownInitiator) {}
      start(): StopService {
        return () => this.shutdown.initiate(cause);
      }
    }
    const stopping = await failed(new RoleApp({ module: makeService(new ModuleDef(), S, { id: 's' }).from().type(S, [ShutdownInitiator]) }), [':s']);
    expect(phases(stopping.error)).toEqual(['shutdown']);

    class T implements RoleTask {
      start(): void {}
    }
    let initiator: ShutdownInitiator | undefined;
    const module = makeTask(
      new ModuleDef().make(String).from().resource(
        [ShutdownInitiator],
        shutdown => {
          initiator = shutdown;
          return 'db';
        },
        () => (initiator as ShutdownInitiator).initiate(cause),
      ),
      T, { id: 't' },
    ).from().func([String], () => new T());
    const releasing = await failed(new RoleApp({ module }), [':t']);
    expect(phases(releasing.error)).toEqual(['shutdown']);
    expect(releasing.error.message).toBe('shutdown initiated by the application: Error: the connection is lost');
  });
});

describe('runMain and a second signal', () => {
  /** A process whose signals nobody else handles: what `exit` is not called for does not end it. */
  class Host implements HostProcess {
    readonly argv = ['node', 'main.js', '-ll', 'error', ':s'];
    readonly env = {};
    readonly stdout = { write: (_text: string, done?: () => void): void => done?.() };
    readonly stderr = this.stdout;
    readonly exits: number[] = [];
    seconds = 0;
    private readonly listeners = new Map<HostSignal, Set<() => void>>([['SIGINT', new Set()], ['SIGTERM', new Set()]]);

    on(signal: HostSignal, listener: () => void): void {
      this.listeners.get(signal)!.add(listener);
    }
    off(signal: HostSignal, listener: () => void): void {
      this.listeners.get(signal)!.delete(listener);
    }
    exit(status: number): void {
      this.exits.push(status);
    }
    uptime(): number {
      return this.seconds;
    }
    /** Returns whether anybody handled the signal: the first process of a container ignores one that nobody handles. */
    receive(signal: HostSignal): boolean {
      const handlers = [...this.listeners.get(signal)!];
      handlers.forEach(handler => handler());
      return handlers.length > 0;
    }
  }

  // the launcher stopped listening after the first signal and left the second to its default effect, which the first process of a container does not have
  it.each<[HostSignal, HostSignal, number]>([
    ['SIGINT', 'SIGINT', 130],
    ['SIGINT', 'SIGTERM', 143],
    ['SIGTERM', 'SIGINT', 130],
  ])('ends the process itself: %s, then %s after the repetition interval exits with status %i while a service refuses to stop', async (first, second, status) => {
    const up = deferred<void>();
    const stuck = deferred<void>();
    const fixture = new Fixture().serviceOf('s', { start: () => up.resolve(), stop: () => stuck.promise });
    const host = new Host();
    const running = runMain(fixture.app(), host);
    await up.promise;
    await flush();
    expect(host.receive(first)).toBe(true);
    await flush();
    expect([fixture.journal.events, host.exits]).toEqual([['start s()', 'stop s'], []]);
    // later than a repetition of the first signal would come
    host.seconds = 1;
    expect(host.receive(second)).toBe(true);
    expect(host.exits).toEqual([status]);
    // a real process is gone now; this one lets the launch come to its end
    stuck.resolve();
    await running;
    expect(host.receive('SIGINT')).toBe(false);
  });
});

describe('the required roles of an application', () => {
  // the list was copied, its elements were not: the caller, or a role, could change what the next launch does
  it('are those that the application was made with, whatever happens to what it was made of', async () => {
    const fixture = new Fixture().task('a').task('b');
    const required = { role: 'a', roleParameters: { raw: ['x'], flags: [], values: [], freeArgs: ['x'] } };
    const app = fixture.app({ requiredRoles: [required] });
    await launched(app, []);
    required.role = 'b';
    required.roleParameters.freeArgs.push('y');
    await launched(app, []);
    expect(fixture.journal.events).toEqual(['task a(x)', 'task a(x)']);
    const kept = app.definition.requiredRoles as readonly RoleArgs[];
    expect([kept[0], kept[0]!.roleParameters, kept[0]!.roleParameters.freeArgs, kept[0]!.roleParameters.flags].map(Object.isFrozen)).toEqual([true, true, true, true]);
  });

  it('give every launch the same arguments, also after a role tried to change them', async () => {
    const seen: string[] = [];
    const fixture = new Fixture();
    fixture.with(module => makeTask(module, Task, descriptor('t')).from().func([], () => new Task('t', fixture.journal, args => {
      seen.push(JSON.stringify(args.freeArgs));
      (args.freeArgs as string[]).length = 0;
    })));
    const app = fixture.app({ requiredRoles: [{ role: 't', roleParameters: { ...EMPTY_ARGS, freeArgs: ['a', 'b'] } }] });
    const first = await launch(app, []);
    const second = await launch(app, []);
    expect(seen).toEqual(['["a","b"]', '["a","b"]']);
    // the arguments are read-only: the role that writes to them fails, as the engine has it
    expect([first.error, second.error].map(error => phases(error))).toEqual([['task:t'], ['task:t']]);
  });

  it('are refused when their arguments are not arguments', () => {
    const fixture = new Fixture().task('t');
    expect(() => fixture.app({ requiredRoles: [{ role: 't', roleParameters: {} }] as never })).toThrow(/`requiredRoles` is not a list of roles with their arguments/);
  });
});

describe('the default activation of an application', () => {
  const Repo = Axis.of('repo', ['prod', 'dummy']);
  const Wider = Axis.of('repo', ['prod', 'dummy', 'staging']);
  const Mode = Axis.of('mode', ['live', 'test']);

  // its axes were compared with those of the module only when a plan was made: a check passed, and so did a launch that named no role
  it('is a mistake of the declarations when an axis of it disagrees with the axis of that name in the module', async () => {
    const fixture = new Fixture().task('t').with(module => module.make(String).named('db').tagged(Repo, 'prod').from().value('postgres'));
    const app = fixture.app({ defaultActivation: Activation.of(Wider.is('staging')) });
    const message = /the axis repo is declared with the choices \[prod, dummy\] and with \[prod, dummy, staging\]/;
    expect(() => app.check()).toThrow(message);
    for (const commandLine of [[':t'], [':nope'], ['-u', 'repo:prod', ':t']]) {
      const { error, log } = await failed(app, commandLine);
      expect(error).toBeInstanceOf(DefinitionError);
      expect(error.message).toMatch(message);
      expect(log).toBe('');
    }
    expect(fixture.journal.events).toEqual([]);
  });

  it('declares its axes: a default on an axis that no definition is tagged with can be replaced on the command line', async () => {
    const fixture = new Fixture().task('t');
    const app = fixture.app({ defaultActivation: Activation.of(Mode.is('test')) });
    const { log } = await launched(app, ['-u', 'mode:live', ':t']);
    expect(log).toContain('activation={mode:live}');
    expect((await failed(app, ['-u', 'mode:staging', ':t'])).error.message).toContain('unknown choice "staging" of the axis "mode" (choices: live, test)');
  });
});

describe('what the document says and the code did not', () => {
  it('logs every failure at the level debug, the interruption before the components were constructed included', async () => {
    const fixture = new Fixture().resource('db').task('t', str('db'));
    const { error, log } = await failed(fixture.app(), ['-ll', 'debug', ':t'], { signal: AbortSignal.abort(new Error('SIGTERM')) });
    expect(error.message).toBe('interrupted before the components were constructed: Error: SIGTERM');
    expect(log).toMatch(/level=DEBUG msg=Failure phase=interrupt error="Error: SIGTERM" stack=/);
    expect(log).toMatch(/level=INFO msg="Application finished"\n$/);
    expect(fixture.journal.events).toEqual([]);
  });

  it('advises :help only where the application has that role, also for a role that is named twice', async () => {
    const without = await failed(new Fixture().task('t').app(), [':t', ':t']);
    expect(without.error.message).toContain('General commandline format:');
    expect(without.error.message).not.toContain(':help');
    const withHelp = await failed(new Fixture().task('t').with(module => module.append(bundledRoles)).app(), [':t', ':t']);
    expect(withHelp.error.message).toMatch(/Try ':help' to get application specific help$/);
  });

  it('names an unknown role once, however often the command line names it', async () => {
    const { error } = await failed(new Fixture().task('t').app(), [':nope', ':nope', ':neither']);
    expect(error.message).toContain('unknown roles: nope, neither\n');
  });

  it('refuses the descriptor of a role whose options are not options', async () => {
    const module = makeTask(new ModuleDef(), Task, { id: 't', options: {} } as never).from().func([], () => new Task('t', new Fixture().journal));
    const { error } = await failed(new RoleApp({ module }), [':t']);
    expect(error).toBeInstanceOf(DefinitionError);
    expect(error.message).toMatch(/the role of Task: the options of a role are a ParserDef/);
  });

  it('takes a stop function that returns something, such as the server that was closed', async () => {
    const closed: string[] = [];
    const server = { close(): object { closed.push('closed'); return server; } };
    class Api implements RoleService {
      start(): StopService {
        return () => server.close();
      }
    }
    await launched(new RoleApp({ module: makeService(new ModuleDef(), Api, { id: 'api' }).from().type(Api) }), [':api']);
    expect(closed).toEqual(['closed']);
  });
});

describe('what the check of the corrections found', () => {
  const Repo = Axis.of('repo', ['prod', 'dummy']);

  // the choices were compared as a text: the same choices in another order were "different"
  it('takes an axis of the default activation that lists the choices of the module in another order', async () => {
    const Reordered = Axis.of('repo', ['dummy', 'prod']);
    const fixture = new Fixture().task('t').with(module => module.make(String).named('db').tagged(Repo, 'prod').from().value('postgres'));
    const app = fixture.app({ defaultActivation: Activation.of(Reordered.is('dummy')) });
    expect(app.check().ok).toBe(true);
    const { log } = await launched(app, [':t']);
    expect(log).toContain('activation={repo:dummy}');
    // the same number of choices is not the same choices
    const Other = Axis.of('repo', ['prod', 'staging']);
    expect(() => fixture.app({ defaultActivation: Activation.of(Other.is('prod')) }).check()).toThrow(/the axis repo is declared with the choices \[prod, dummy\] and with \[prod, staging\]/);
  });

  // the logger of the launcher and the guard of the logger of the application each reported their first failure
  it('reports one failure of the log per launch, whichever logger failed first', async () => {
    const fixture = new Fixture().with(module => module.append(bundledRoles)).service('a');
    fixture.with(module => module.make(Logger).from().value(createLogger({
      level: 'info',
      clock: () => TEST_TIME,
      write: () => {
        throw new Error('the logger of the application failed');
      },
    })));
    const { error } = await failed(fixture.app(), [':all-roles'], {
      log: () => {
        throw new Error('the sink of the launcher failed');
      },
    });
    expect(fixture.journal.events).toEqual(['start a()', 'stop a']);
    expect(phases(error)).toEqual(['log']);
    expect(error.message).toBe('the log of the launch could not be written: Error: the sink of the launcher failed');
  });

  it('counts a function that returns a rejected promise as a log that cannot be written', async () => {
    const fixture = new Fixture().service('a');
    const { error } = await failed(fixture.app(), [':a'], { log: (async () => { throw new Error('append failed'); }) as never });
    expect(fixture.journal.events).toEqual(['start a()', 'stop a']);
    expect(phases(error)).toEqual(['log']);
    expect(error.message).toBe('the log of the launch could not be written: Error: append failed');
  });

  it('gives a role arguments that it cannot change, whether the command line named it or the application requires it', async () => {
    const fixture = new Fixture();
    fixture.with(module => makeTask(module, Task, descriptor('t')).from().func([], () => new Task('t', fixture.journal, args => {
      (args.freeArgs as string[]).length = 0;
    })));
    const named = await failed(fixture.app(), [':t', 'a', 'b']);
    const required = await failed(fixture.app({ requiredRoles: [{ role: 't', roleParameters: { ...EMPTY_ARGS, freeArgs: ['a', 'b'] } }] }), []);
    expect([named.error, required.error].map(error => phases(error))).toEqual([['task:t'], ['task:t']]);
    expect(String((named.error as LaunchError).cause)).toMatch(/^TypeError: Cannot /);
  });

  it('reads the roles of an application that has hundreds of them', () => {
    const journal = new Fixture().journal;
    let module = new ModuleDef();
    for (let i = 0; i < 300; i++) {
      module = makeTask(module, Task, descriptor(`t${i}`)).named(`t${i}`).from().func([], () => new Task(`t${i}`, journal));
    }
    const app = new RoleApp({ module });
    expect(app.check({ roles: 't0 t299' }).ok).toBe(true);
  });
});
