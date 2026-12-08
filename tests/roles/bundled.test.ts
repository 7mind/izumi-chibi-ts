import { describe, expect, it } from 'vitest';
import { ParserDef } from '../../src/cli/index.js';
import { Axis, ModuleDef, PlanningError } from '../../src/distage/index.js';
import { ALL_ROLES_ROLE, ALL_TASKS_ROLE, CommandLineError, HELP_ROLE, LaunchError, RoleApp, RoleAppArgs, RolesInfo, type RoleService, bundledRoles, makeService, makeTask } from '../../src/roles/index.js';
import { deferred, flush } from '../support/async.js';
import { Fixture, Journal, Service, Task, descriptor, failed, launched } from '../support/roles.js';

const Repo = Axis.of('repo', ['prod', 'dummy']);
const World = Axis.of('world', ['real', 'mock']);
const boom = new Error('boom');

function bundled(): Fixture {
  return new Fixture().with(module => module.append(bundledRoles));
}

/** A service that has nothing to stop. */
class NothingToStop implements RoleService {
  constructor(private readonly journal: Journal) {}

  start(): void {
    this.journal.add('start n');
  }
}

// Upstream RoleAppTest "run every custom task exactly once with shared arguments via all-tasks" and "start and stop
// every custom service exactly once with shared arguments via all-roles", after TestRunAll of Gore.
describe(':all-tasks and :all-roles', () => {
  function runAll(): Fixture {
    return bundled().task('run-all-task-a').service('run-all-service-a').task('run-all-task-b').service('run-all-service-b');
  }

  it('run every task of the application once, in the order of declaration, each with the arguments of :all-tasks', async () => {
    const fixture = runAll();
    await launched(fixture.app(), [':all-tasks', 'x', 'y']);
    expect(fixture.journal.events).toEqual(['task run-all-task-a(x,y)', 'task run-all-task-b(x,y)']);
  });

  it('start every service of the application once, in the order of declaration, and stop them in reverse', async () => {
    const fixture = runAll();
    await launched(fixture.app(), [':all-roles', 'x']);
    expect(fixture.journal.events).toEqual(['start run-all-service-a(x)', 'start run-all-service-b(x)', 'stop run-all-service-b', 'stop run-all-service-a']);
  });

  it('take a service that has nothing to stop', async () => {
    const fixture = bundled().service('s');
    fixture.with(module => makeService(module, NothingToStop, descriptor('n')).from().value(new NothingToStop(fixture.journal)));
    await launched(fixture.app(), [':all-roles']);
    expect(fixture.journal.events).toEqual(['start s()', 'start n', 'stop s']);
  });

  it('run beside the roles that the command line names: such a role runs twice', async () => {
    const fixture = runAll();
    await launched(fixture.app(), [':all-roles', ':run-all-task-b', 'own', ':all-tasks', 'shared']);
    expect(fixture.journal.events).toEqual([
      'task run-all-task-b(own)', 'task run-all-task-a(shared)', 'task run-all-task-b(shared)',
      'start run-all-service-a()', 'start run-all-service-b()', 'stop run-all-service-b', 'stop run-all-service-a',
    ]);
  });

  it('declare no options, so only free arguments can be handed on', async () => {
    const { error } = await failed(runAll().app(), [':all-tasks', '-f']);
    expect(error).toBeInstanceOf(CommandLineError);
    expect(error.message).toContain('the arguments of the role :all-tasks: unknown option "f"');
  });

  it('do not run the bundled roles, and do nothing in an application without roles of its own', async () => {
    const { output, log } = await launched(bundled().app(), [':all-tasks', ':all-roles']);
    expect(output).toBe('');
    // the two roles, the two empty sets of the roles they would run, the logger and its guard
    expect(log).toContain('msg="Planning finished" activation={} steps=6\n');
  });

  it('log the roles they run with the logger of the application', async () => {
    const { log } = await launched(runAll().app(), [':all-tasks', ':all-roles']);
    const messages = [...log.matchAll(/msg=("[^"]*"|\S+) (?:task|role)=(\S+)$/gm)].map(match => `${match[1]} ${match[2]}`);
    expect(messages).toEqual([
      '"Task is about to start" all-tasks',
      '"Task is about to start" run-all-task-a', '"Task finished" run-all-task-a',
      '"Task is about to start" run-all-task-b', '"Task finished" run-all-task-b',
      '"Task finished" all-tasks',
      '"Role is about to initialize" all-roles',
      '"Role is about to initialize" run-all-service-a', '"Role initialized" run-all-service-a',
      '"Role is about to initialize" run-all-service-b', '"Role initialized" run-all-service-b',
      '"Role initialized" all-roles',
      '"Role stopped" run-all-service-b', '"Role stopped" run-all-service-a',
      '"Role stopped" all-roles',
    ]);
  });
});

// After TestRunAllWithConditionsAndFailures of Gore.
describe(':all-tasks and :all-roles, with roles under conditions and roles that fail', () => {
  it('run a role with several conditional bindings once, and leave out a role that does not exist under the activation', async () => {
    const variants = descriptor('variants');
    const fixture = bundled();
    const { journal } = fixture;
    fixture.with(module => makeTask(module, Task, variants).named('v').from().value(new Task('default', journal)))
      .with(module => makeTask(module, Task, variants).named('v').tagged(Repo, 'prod').from().value(new Task('prod', journal)))
      .with(module => makeTask(module, Task, descriptor('dummy-only')).named('d').tagged(Repo, 'dummy').from().value(new Task('dummy-only', journal)))
      .task('plain');
    await launched(fixture.app(), ['-u', 'repo:prod', ':all-tasks']);
    expect(journal.events).toEqual(['task prod()', 'task plain()']);
    journal.clear();
    await launched(fixture.app(), ['-u', 'repo:dummy', ':all-tasks']);
    expect(journal.events).toEqual(['task default()', 'task dummy-only()', 'task plain()']);
    // with the axis open it cannot be said which roles there are
    const { error } = await failed(fixture.app(), [':all-tasks']);
    expect(error).toBeInstanceOf(PlanningError);
    expect(error.message).toContain('unset axis: Set<TaskEntry> depends on the axis repo, which has no choice');
  });

  it('stop at a task that fails: the rest does not run', async () => {
    const fixture = bundled().task('a').taskOf('b', () => {
      throw boom;
    }).task('c');
    const { error } = await failed(fixture.app(), [':all-tasks']);
    expect(error.message).toBe('the task :all-tasks failed: the task :b failed: Error: boom');
    const inner = error.cause;
    expect(inner).toBeInstanceOf(LaunchError);
    expect((inner as LaunchError).failures).toEqual([{ phase: 'task', role: 'b', cause: boom }]);
    expect((inner as LaunchError).cause).toBe(boom);
    expect(fixture.journal.events).toEqual(['task a()', 'task b()']);
  });

  it('stop the services that run when one of them fails to start, and report one that fails to stop then', async () => {
    const stuck = new Error('stuck');
    const fixture = bundled().service('a').serviceOf('b', { stop: () => Promise.reject(stuck) }).serviceOf('c', { start: () => Promise.reject(boom) }).service('d');
    const { error } = await failed(fixture.app(), [':all-roles']);
    expect(error.message).toBe('the service :all-roles failed to start: 2 failures:\n  1. the service :c failed to start: Error: boom\n  2. the service :b failed to stop: Error: stuck');
    expect((error.cause as LaunchError).failures).toEqual([{ phase: 'start', role: 'c', cause: boom }, { phase: 'stop', role: 'b', cause: stuck }]);
    expect(fixture.journal.events).toEqual(['start a()', 'start b()', 'start c()', 'stop b', 'stop a']);
  });

  it('stop every service when one of them fails to stop, and report it', async () => {
    const stuck = new Error('stuck');
    const fixture = bundled().service('a').serviceOf('b', { stop: () => Promise.reject(stuck) }).service('c');
    const { error } = await failed(fixture.app(), [':all-roles']);
    expect(error.message).toBe('the service :all-roles failed to stop: the service :b failed to stop: Error: stuck');
    expect(fixture.journal.events).toEqual(['start a()', 'start b()', 'start c()', 'stop c', 'stop b', 'stop a']);
  });

  it('start no further role when the signal of the launch is aborted, as the launcher does with the roles of a command line', async () => {
    const controller = new AbortController();
    const reason = new Error('enough');
    const tasks = bundled().taskOf('a', () => controller.abort(reason)).task('b');
    const { error } = await failed(tasks.app(), [':all-tasks'], { signal: controller.signal });
    expect(error.message).toBe('the task :all-tasks failed: interrupted before the task :b: Error: enough');
    expect(tasks.journal.events).toEqual(['task a()']);

    const other = new AbortController();
    const services = bundled().serviceOf('a', { start: () => other.abort() }).service('b');
    await launched(services.app(), [':all-roles'], { signal: other.signal });
    expect(services.journal.events).toEqual(['start a()', 'stop a']);
  });

  it('wait for each role before the next one', async () => {
    const first = deferred<void>();
    const entered = deferred<void>();
    const fixture = bundled().taskOf('a', () => {
      entered.resolve();
      return first.promise;
    }).task('b');
    const running = launched(fixture.app(), [':all-tasks']);
    await entered.promise;
    await flush();
    expect(fixture.journal.events).toEqual(['task a()']);
    first.resolve();
    await running;
    expect(fixture.journal.events).toEqual(['task a()', 'task b()']);
  });
});

// After TestHelp of Gore.
describe(':help', () => {
  const global = new ParserDef();
  global.arg('tenant', 't', 'the tenant to serve', '<name>');

  function shop(): Fixture {
    const fixture = bundled().task('seed');
    return fixture.with(module =>
      makeService(module, Service, { id: 'api', doc: 'serve the API', notes: 'Notes:\n\n  * listens on all interfaces by default' }).named('api').from().value(new Service('api', fixture.journal))
        .make(Number).tagged(Repo.is('prod'), World.is('mock')).from().value(1));
  }

  it('prints the options of the launcher and of the application, the roles with theirs, and the axes with their choices', async () => {
    const fixture = shop();
    const { output } = await launched(fixture.app({ name: 'shop', version: '1.2', options: global }), [':help']);
    // some lines consist of their indentation: that is the text of the upstream launcher
    expect(output).toBe([
      'shop 1.2',
      '',
      'General commandline format:',
      '',
      '  * shop [launcher options] [:role-name [role options] -- <role-args>]',
      '',
      '  Options:',
      '  ',
      '    -ll {trace|debug|info|warn|error|critical}, --log-level-root={trace|debug|info|warn|error|critical}',
      '        root log level',
      '    ',
      '    -lf {text|json}, --log-format={text|json}',
      '        log format',
      '    ',
      '    -u <axis>:<choice>, --use=<axis>:<choice>',
      '        activate a choice on functionality axis',
      '    ',
      '    -t <name>, --tenant=<name>',
      '        the tenant to serve',
      '',
      'Notes:',
      '',
      '  * Example:',
      '',
      '    shop :help :my-role -- my-role-arg :role2',
      '',
      'Available functionality choices:',
      '',
      '  - repo: prod, dummy',
      '  - world: real, mock',
      '',
      ':all-roles <args>',
      '',
      '  run all services of the application (but not the bundled ones), each with these arguments',
      '',
      ':all-tasks <args>',
      '',
      '  run all tasks of the application (but not the bundled ones), each with these arguments',
      '',
      ':api',
      '',
      '  serve the API',
      '',
      '  Notes:',
      '  ',
      '    * listens on all interfaces by default',
      '',
      ':help',
      '',
      '  show commandline help',
      '',
      ':seed [options] <args>',
      '',
      '  the role seed',
      '',
      '  Options:',
      '  ',
      '    -p <n>, --port=<n>',
      '        the port',
      '    ',
      '    -f, -force',
      '        do it anyway',
      '',
      '',
    ].join('\n'));
    // nothing else ran
    expect(fixture.journal.events).toEqual([]);
  });

  it('describes an application without a name, axes or options of its own', async () => {
    const { output } = await launched(new RoleApp({ module: bundledRoles }), [':help']);
    expect(output.startsWith('role application launcher\n\nGeneral commandline format:\n\n  * launcher [launcher options]')).toBe(true);
    expect(output).toContain('    launcher :help :my-role -- my-role-arg :role2\n\n:all-roles <args>');
    expect(output).not.toContain('Available functionality choices');
    expect(output).not.toContain('tenant');
  });

  it('highlights names where the output shows colours', async () => {
    const { output } = await launched(shop().app(), [':help'], { colors: true });
    expect(output).toContain('\x1b[32m\x1b[1m:all-roles\x1b[0m\x1b[35m <args>\x1b[0m\n');
    expect((await launched(shop().app(), [':help'])).output).not.toContain('\x1b');
  });

  it('has the descriptors of the bundled roles', () => {
    expect([HELP_ROLE, ALL_TASKS_ROLE, ALL_ROLES_ROLE]).toEqual([
      { id: 'help', doc: 'show commandline help' },
      { id: 'all-tasks', doc: 'run all tasks of the application (but not the bundled ones), each with these arguments', freeArgs: true },
      { id: 'all-roles', doc: 'run all services of the application (but not the bundled ones), each with these arguments', freeArgs: true },
    ]);
    expect([HELP_ROLE, ALL_TASKS_ROLE, ALL_ROLES_ROLE].every(Object.isFrozen)).toBe(true);
  });
});

// After TestBundledRolesAreOptIn of Gore.
describe('the bundled roles', () => {
  it('are there only when the application includes them', async () => {
    const { error } = await failed(new Fixture().task('t').app(), [':help']);
    expect(error.message).toMatch(/^unknown roles: help\n\nAvailable roles:\n\[ \] t, task Task@t \(at .*\)$/);
  });

  it('are told from the roles of the application', async () => {
    const seen: RolesInfo[] = [];
    const fixture = bundled();
    fixture.with(module => makeTask(module, Task, descriptor('i')).from().func([RolesInfo], info => {
      seen.push(info);
      return new Task('i', fixture.journal);
    }));
    await launched(fixture.app(), [':i']);
    expect(seen[0]!.available.map(role => `${role.id}:${role.kind}:${role.bundled}`)).toEqual(['all-roles:service:true', 'all-tasks:task:true', 'help:task:true', 'i:task:false']);
  });
});

// After TestOverridingARole of Gore.
describe('overriding the binding of a role', () => {
  it('replaces the role when the new binding declares it again', async () => {
    const fixture = new Fixture().task('t').service('s');
    const fake = makeTask(new ModuleDef(), Task, descriptor('t')).named('t').from().value(new Task('fake', fixture.journal));
    await launched(fixture.app().with({ module: fixture.module.overriddenBy(fake) }), [':t']);
    expect(fixture.journal.events).toEqual(['task fake()']);
  });

  it('with a plain binding leaves a component that is no longer a role', async () => {
    const fixture = new Fixture().task('t').service('s');
    const plain = new ModuleDef().make(Task).named('t').from().value(new Task('fake', fixture.journal));
    const { error } = await failed(new RoleApp({ module: fixture.module.overriddenBy(plain) }), [':t']);
    expect(error.message).toMatch(/^unknown roles: t\n\nAvailable roles:\n\[ \] s, service Service@s \(at .*\)$/);
  });
});

// After TestAnAppIsAValue of Gore.
describe('an application', () => {
  it('is not changed by a launch: the same value runs again, also at the same time', async () => {
    const count = new Map<string, number>();
    const fixture = new Fixture();
    fixture.with(module => makeTask(module, Task, descriptor('c')).from().func([RoleAppArgs], args =>
      new Task('c', fixture.journal, async own => {
        await flush();
        const key = `${own.freeArgs.join('')}/${args.roles.length}`;
        count.set(key, (count.get(key) ?? 0) + 1);
      })));
    const app = fixture.app();
    await Promise.all(Array.from({ length: 16 }, (_, i) => app.run([':c', String(i % 4)])));
    expect([...count].sort()).toEqual([['0/1', 4], ['1/1', 4], ['2/1', 4], ['3/1', 4]]);
  });
});
