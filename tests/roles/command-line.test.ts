import { describe, expect, it } from 'vitest';
import { EXAMPLE } from '../../src/cli/index.js';
import { Axis, DistageError, ModuleDef } from '../../src/distage/index.js';
import { CommandLineError, RoleApp, bundledRoles, makeTask } from '../../src/roles/index.js';
import { Fixture, Task, failed, launched, str } from '../support/roles.js';

const Repo = Axis.of('repo', ['prod', 'dummy']);

/** An application with a task, a service, a task that takes neither options nor free arguments, and an axis. */
function strictFixture(): Fixture {
  const fixture = new Fixture().resource('db').task('known', str('db')).service('svc', str('db'));
  return fixture.with(module =>
    makeTask(module, Task, { id: 'strict' }).named('strict').from().func([str('db')], () => new Task('strict', fixture.journal))
      .make(Number).tagged(Repo, 'prod').from().value(1));
}

async function refusal(app: RoleApp, args: readonly string[]): Promise<CommandLineError> {
  const { error } = await failed(app, args);
  if (!(error instanceof CommandLineError)) {
    throw new Error(`the launch of ${JSON.stringify(args)} failed with something else than a refusal of its command line`, { cause: error });
  }
  return error;
}

// After TestRejectedCommandLines of Gore.
describe('a command line is refused', () => {
  const cases: readonly (readonly [string, readonly string[], readonly string[]])[] = [
    ['that names roles which the application does not have', [':nope', ':known', ':neither'], ['unknown roles: nope, neither', 'Available roles:\n[ ] known, task Task@known (at ', '[ ] svc, service Service@svc (at ']],
    ['that names no role', [], ['no roles selected to launch', '`:roleName`', 'Available roles:\n[ ] known']],
    ['that has options and no role', ['-u', 'repo:prod'], ['no roles selected to launch']],
    ['that names a role twice', [':known', ':svc', ':known'], ['duplicated roles: known', 'General commandline format:', 'ROLE is :role-name [OPTION...] [--] [<role-argument>...]']],
    ['with an option of the application that nobody declared', ['-x', ':known'], ['the arguments before the first role: unknown option "x"']],
    ['with a free argument before the first role', ['stray', ':known'], ['the arguments before the first role: unexpected arguments: stray']],
    ['with an option of the launcher that lacks its value', ['-u', ':known'], ['the arguments before the first role: the option -u, --use needs a value']],
    ['with an option of a role that the role does not declare', [':known', '--nope=1'], ['the arguments of the role :known: unknown option "nope"']],
    ['with an option of a role that lacks its value', [':known', '-p'], ['the arguments of the role :known: the option -p, --port needs a value']],
    ['with a value for a flag', [':known', '-f', 'x'], ['the arguments of the role :known: the flag -f, -force takes no value, but was given "x"']],
    ['with free arguments for a role that takes none', [':strict', 'free'], ['the arguments of the role :strict: unexpected arguments: free']],
    ['with an option for a role that declares none', [':strict', '-f'], ['the arguments of the role :strict: unknown option "f"']],
    ['with an unknown log level', ['-ll', 'loud', ':known'], ['unknown log level "loud" (levels: trace, debug, info, warn, error, critical)']],
    ['with an unknown log format', ['--log-format=xml', ':known'], ['unknown log format "xml" (formats: text, json)']],
    ['with two different log levels', ['-ll', 'debug', '--log-level-root=trace', ':known'], ['conflicting log levels, the option -ll, --log-level-root takes one: debug, trace']],
    ['with two different log formats', ['-lf', 'json', '-lf', 'text', ':known'], ['conflicting log formats, the option -lf, --log-format takes one: json, text']],
  ];

  it.each(cases)('%s', async (_name, args, parts) => {
    const fixture = strictFixture();
    const error = await refusal(fixture.app(), args);
    for (const part of parts) {
      expect(error.message).toContain(part);
    }
    expect(error).toBeInstanceOf(DistageError);
    expect(error.name).toBe('CommandLineError');
    // nothing was constructed and nothing ran
    expect(fixture.journal.events).toEqual([]);
  });

  it('of an application without roles, whatever it names', async () => {
    const empty = new RoleApp({ module: new ModuleDef().make(Number).from().value(1) });
    expect((await refusal(empty, [':x'])).message).toBe('unknown roles: x\n\nthe application declares no roles');
    expect((await refusal(empty, [])).message).toBe('no roles selected to launch, please select roles with the syntax `:roleName` on the command line\n\nthe application declares no roles');
  });

  it('with every reason at once, in the order of the command line, and with what helps to correct it', async () => {
    const fixture = strictFixture();
    const error = await refusal(fixture.app(), ['-x', '-ll', 'loud', '-u', 'mode:test', '--use=repo', ':nope', ':known', '--bad=1', ':strict', 'free', ':known']);
    expect(error.problems).toEqual([
      'duplicated roles: known',
      'the arguments before the first role: unknown option "x"',
      'unknown log level "loud" (levels: trace, debug, info, warn, error, critical)',
      'unknown axis "mode"; the application has repo:(prod|dummy)',
      'invalid axis choice "repo": the syntax is axisName:axisChoice, as in repo:prod',
      'unknown roles: nope',
      'the arguments of the role :known: unknown option "bad"',
      'the arguments of the role :strict: unexpected arguments: free',
    ]);
    expect(error.hints).toHaveLength(2);
    expect(error.hints[0]).toMatch(/^Available roles:\n\[ \] known, task Task@known \(at .*\)\n\[ \] strict, task Task@strict \(at .*\)\n\[ \] svc, service Service@svc \(at .*\)$/);
    // the format of a command line, without its last line: this application has no role that prints the help
    expect(EXAMPLE).toMatch(/\n\nTry ':help' to get application specific help$/);
    expect(error.hints[1]).toBe(EXAMPLE.slice(0, EXAMPLE.lastIndexOf('\n\n')));
    expect(error.message).toBe([
      'the command line has 8 problems:',
      ...error.problems.map((problem, i) => `  ${i + 1}. ${problem}`),
      '',
      error.hints[0],
      '',
      error.hints[1],
    ].join('\n'));
    expect(Object.isFrozen(error.problems)).toBe(true);
    expect(fixture.journal.events).toEqual([]);
  });

  it('with the advice to try the help where the application has that role', async () => {
    const withHelp = strictFixture().with(module => module.append(bundledRoles)).app();
    expect((await refusal(withHelp, [':known', '--nope=1'])).message).toBe('the arguments of the role :known: unknown option "nope"\n\nTry \':help\' to get application specific help');
    expect((await refusal(withHelp, ['-x', ':known'])).hints).toEqual(["Try ':help' to get application specific help"]);
    // the format of a command line ends with the advice already
    expect((await refusal(withHelp, ['-x', ':known', ':known'])).hints).toEqual([EXAMPLE]);
    // without the role the advice would lead nowhere
    expect((await refusal(strictFixture().app(), ['-x', ':known'])).hints).toEqual([]);
    // it is not about options
    expect((await refusal(withHelp, ['-ll', 'loud', ':known'])).hints).toEqual([]);
  });
});

describe('the error of a refused command line', () => {
  it('has a reason: one without is a defect of the launcher', () => {
    expect(() => new CommandLineError([], ['a hint'])).toThrow(/internal error: a command line was refused without a reason/);
    expect(new CommandLineError(['one'], []).message).toBe('one');
    expect(new CommandLineError(['one', 'two\nlines'], ['a hint', 'another']).message).toBe('the command line has 2 problems:\n  1. one\n  2. two\n     lines\n\na hint\n\nanother');
  });
});

describe('a command line is accepted', () => {
  it('when it repeats the level or the format of the log, in whatever case', async () => {
    const fixture = strictFixture();
    await launched(fixture.app(), ['-ll', 'debug', '-ll', 'DEBUG', '-lf', 'json', '--log-format=JSON', ':known']);
    expect(fixture.journal.events).toEqual(['open db', 'task known()', 'close db']);
  });
});
