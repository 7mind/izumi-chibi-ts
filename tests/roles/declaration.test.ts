import { describe, expect, it } from 'vitest';
import { EMPTY_ARGS, ParserDef } from '../../src/cli/index.js';
import { Activation, Axis, DefinitionError, ModuleDef } from '../../src/distage/index.js';
import { RoleApp, type RoleDescriptor, bundledRoles, makeService, makeTask, roleMarker } from '../../src/roles/index.js';
import { rejection, thrown } from '../support/async.js';
import { Fixture, Journal, Service, Task, descriptor, failed, launched, roleOptions } from '../support/roles.js';

const Repo = Axis.of('repo', ['prod', 'dummy']);

async function definitionError(app: RoleApp, args: readonly string[]): Promise<DefinitionError> {
  const { error } = await failed(app, args);
  if (!(error instanceof DefinitionError)) {
    throw new Error('the launch failed with something else than a mistake in a declaration', { cause: error });
  }
  return error;
}

describe('a role', () => {
  it('is an ordinary binding that carries the marker of roles', () => {
    const journal = new Journal();
    const described: RoleDescriptor = { id: 'api', doc: 'serve', options: roleOptions };
    const module = makeService(new ModuleDef(), Service, described).named('main').tagged(Repo, 'prod').from().value(new Service('api', journal))
      .make(String).from().value('plain');
    const [role, plain] = module.bindings;
    expect(String(role).replace(/ \(at .*\)$/, '')).toBe('make Service@main marked role tagged repo:prod <- value');
    expect(role!.marker(roleMarker)).toEqual({ descriptor: described, kind: 'service', bundled: false });
    expect(plain!.marker(roleMarker)).toBeUndefined();
    // the declaration is a value of its own: changing the descriptor afterwards changes nothing
    const declaration = role!.marker(roleMarker)!;
    expect(declaration.descriptor).not.toBe(described);
    expect([Object.isFrozen(declaration), Object.isFrozen(declaration.descriptor)]).toEqual([true, true]);
    expect(makeTask(new ModuleDef(), Task, { id: 't' }).from().value(new Task('t', journal)).bindings[0]!.marker(roleMarker)!.kind).toBe('task');
  });

  it('is declared in a module, with a descriptor', () => {
    expect(thrown(() => makeTask('migrate' as never, Task, { id: 'migrate' }))).toBeInstanceOf(DefinitionError);
    expect(() => makeTask('migrate' as never, Task, { id: 'migrate' })).toThrow(/makeTask\(\.\.\.\) expects the module that the role is added to as its first argument/);
    expect(() => makeService(new ModuleDef(), Service, 'api' as never)).toThrow(/makeService\(\.\.\.\) expects a descriptor such as \{ id: 'name' \}/);
  });

  // After TestOriginOfARole of Gore.
  it('has the position at which the application declares it, not one of this package', () => {
    const fixture = new Fixture().task('helper'); // declared inside the helper: that is its position
    const module = makeService(fixture.module, Service, descriptor('direct')).from().value(new Service('direct', fixture.journal)).append(bundledRoles);
    const line = Number(new Error().stack!.split('\n')[1]!.match(/:(\d+):\d+\)?$/)![1]) - 1;
    const [helper, direct, ...bundled] = module.bindings;
    expect(direct!.origin!.file).toMatch(/tests\/roles\/declaration\.test\.ts$/);
    expect(direct!.origin!.line).toBe(line);
    expect(helper!.origin!.file).toMatch(/tests\/support\/roles\.ts$/);
    expect(bundled).toHaveLength(3);
    for (const binding of bundled) {
      expect(binding.origin!.file).toMatch(/src\/roles\/bundled\.ts$/);
    }
  });
});

describe('the roles of an application', () => {
  it('are those of its module: a binding in the module of a subcontext is not a role', async () => {
    const fixture = new Fixture().task('outer');
    const inner = makeTask(new ModuleDef(), Task, descriptor('inner')).from().value(new Task('inner', fixture.journal));
    fixture.with(module => module.makeSubcontext(Task).from().module(inner));
    const { error } = await failed(fixture.app(), [':inner']);
    expect(error.message).toMatch(/^unknown roles: inner\n\nAvailable roles:\n\[ \] outer, task Task@outer \(at .*\)$/);
  });
});

// Upstream RoleAppTest "reject roles whose ids clash, failing early in the launcher lifecycle", after TestRoleNameClash of Gore.
describe('the name of a role', () => {
  const clashing = descriptor('clashing');

  it('belongs to one component: two under one name are a mistake that every launch reports', async () => {
    const fixture = new Fixture().task('fine');
    fixture.with(module =>
      makeService(makeTask(module, Task, clashing).named('a').from().value(new Task('a', fixture.journal)), Service, clashing).named('b').from().value(new Service('b', fixture.journal)));
    const error = await definitionError(fixture.app(), [':fine']);
    expect(error.message).toMatch(/^distage: role name clash: "clashing" is declared by Task@a at .*declaration\.test\.ts:\d+:\d+ and by Service@b at .*declaration\.test\.ts:\d+:\d+; every role needs a name of its own$/);
    expect(fixture.journal.events).toEqual([]);
    expect(thrown(() => fixture.app().check())).toBeInstanceOf(DefinitionError);
  });

  it('is shared by the bindings of one component under different conditions: they are one role', async () => {
    const journal = new Journal();
    const module = makeTask(makeTask(new ModuleDef(), Task, clashing).tagged(Repo, 'prod').from().value(new Task('prod', journal)), Task, descriptor('clashing')).tagged(Repo, 'dummy').from().value(new Task('dummy', journal));
    await launched(new RoleApp({ module }), ['-u', 'repo:dummy', ':clashing']);
    expect(journal.events).toEqual(['task dummy()']);
  });

  it('stands for one kind of role and one command line: bindings of one role that declare it differently are a mistake', async () => {
    const journal = new Journal();
    const first = makeTask(new ModuleDef(), Task, clashing).tagged(Repo, 'prod').from().value(new Task('prod', journal));
    const asService = makeService(first, Task, clashing).tagged(Repo, 'dummy').from().value(new Task('dummy', journal));
    expect((await definitionError(new RoleApp({ module: asService }), [':clashing'])).message)
      .toMatch(/^distage: the role "clashing" is declared as a task at .*:\d+:\d+ and differently, as a service or with another descriptor, at .*:\d+:\d+; the bindings of one role declare it alike$/);
    for (const other of [{ ...clashing, freeArgs: false }, { ...clashing, doc: 'another' }, { ...clashing, notes: 'more' }, { id: 'clashing', doc: clashing.doc!, freeArgs: true }, { ...clashing, options: new ParserDef() }]) {
      const module = makeTask(first, Task, other).tagged(Repo, 'dummy').from().value(new Task('dummy', journal));
      expect((await definitionError(new RoleApp({ module }), [':clashing'])).message).toContain('the bindings of one role declare it alike');
    }
    expect(journal.events).toEqual([]);
  });
});

// After TestDescriptorMistakes of Gore.
describe('a descriptor', () => {
  const twice = new ParserDef();
  twice.flag('x', '', '');
  twice.flag('x', '', '');
  const mistakes: readonly (readonly [string, RoleDescriptor])[] = [
    ['a role needs a name: the id of its descriptor is empty', { id: '' }],
    ['the role name ":colon" must not start with a colon or contain a space', { id: ':colon' }],
    ['the role name "two words" must not start with a colon or contain a space', { id: 'two words' }],
    ['the role name "new\\nline" must not start with a colon or contain a space', { id: 'new\nline' }],
    ['the options of the role "opts": the option name "x" is declared twice', { id: 'opts', options: twice }],
  ];

  it.each(mistakes)('is refused by every launch: %s', async (message, described) => {
    const fixture = new Fixture().task('fine');
    fixture.with(module => makeTask(module, Task, described).from().value(new Task('bad', fixture.journal)));
    const error = await definitionError(fixture.app(), [':fine']);
    expect(error.message).toContain(`distage: the role of Task: ${message} (at `);
    expect(error.problems[0]!.origin!.file).toMatch(/tests\/roles\/declaration\.test\.ts$/);
    expect(fixture.journal.events).toEqual([]);
  });

  it('is reported with every other mistake in the declarations of the application', async () => {
    const fixture = new Fixture().task('fine');
    mistakes.forEach(([, described], i) => fixture.with(module => makeTask(module, Task, described).named(`bad${i}`).from().value(new Task('bad', fixture.journal))));
    const clash = new ParserDef();
    clash.flag('u', '', '');
    const error = await definitionError(fixture.app({ options: clash, requiredRoles: [{ role: 'absent', roleParameters: EMPTY_ARGS }] }), [':fine']);
    expect(error.problems.map(problem => problem.message)).toEqual([
      ...mistakes.map(([message], i) => `the role of Task@bad${i}: ${message}`),
      'the options of the application are declared wrongly: the option name "u" is declared twice',
      expect.stringMatching(/^the required role :absent is not a role of the application\n\nAvailable roles:\n\[ \] fine, task Task@fine \(at .*\)$/),
    ]);
    expect(error.message).toMatch(/^distage: 7 mistakes in definitions:\n {2}- the role of Task@bad0: /);
  });
});

describe('the definition of an application', () => {
  const module = new Fixture().task('t').module;

  it('is kept as it was given, frozen', () => {
    const requiredRoles = [{ role: 't', roleParameters: EMPTY_ARGS }];
    const app = new RoleApp({ name: 'shop', module, requiredRoles });
    expect(app.definition).toEqual({ name: 'shop', module, requiredRoles });
    expect([Object.isFrozen(app), Object.isFrozen(app.definition), Object.isFrozen(app.definition.requiredRoles)]).toEqual([true, true, true]);
    // the list is the application's own
    requiredRoles.pop();
    expect(app.definition.requiredRoles).toHaveLength(1);
  });

  it('is changed by making another application', () => {
    const app = new RoleApp({ name: 'shop', version: '1', module });
    const other = app.with({ version: '2', defaultActivation: Activation.of(Repo.is('prod')) });
    expect(other.definition).toEqual({ name: 'shop', version: '2', module, defaultActivation: Activation.of(Repo.is('prod')) });
    expect(app.definition).toEqual({ name: 'shop', version: '1', module });
  });

  it('is refused where it is written when it is not one', () => {
    const cases: readonly (readonly [unknown, RegExp])[] = [
      [undefined, /a role application is made of a definition such as \{ name, module \}/],
      [{}, /a role application needs a module: `module` is not a ModuleDef/],
      [{ module, name: 1 }, /the name of a role application is a string/],
      [{ module, version: 1 }, /the version of a role application is a string/],
      [{ module, defaultActivation: 'repo:prod' }, /`defaultActivation` is not an Activation/],
      [{ module, options: {} }, /`options` is not a ParserDef/],
      [{ module, requiredRoles: ['t'] }, /`requiredRoles` is not a list of roles with their arguments/],
      [{ module, requiredRoles: [{ role: 't', roleParameters: null }] }, /`requiredRoles` is not a list of roles with their arguments/],
      [{ module: 1, name: 1 }, /distage: 2 mistakes in definitions/],
    ];
    for (const [definition, message] of cases) {
      expect(thrown(() => new RoleApp(definition as never))).toBeInstanceOf(DefinitionError);
      expect(() => new RoleApp(definition as never)).toThrow(message);
    }
    expect(() => new RoleApp({ module }).with({ module: undefined as never })).toThrow(DefinitionError);
  });

  it('is refused by every launch when a required role has arguments that the role does not take', async () => {
    const fixture = new Fixture().task('t');
    const app = fixture.app({ requiredRoles: [{ role: 't', roleParameters: { ...EMPTY_ARGS, flags: [{ name: 'nope' }] } }] });
    // also when the command line names the role itself, and its arguments are in order
    for (const args of [[], [':t']]) {
      expect((await definitionError(app, args)).message).toBe('distage: the arguments of the required role :t: unknown option "nope"');
    }
    expect(fixture.journal.events).toEqual([]);
  });

  it('is refused by every launch when its axes disagree, together with what else is wrong', async () => {
    const other = Axis.of('repo', ['prod', 'staging']);
    const fixture = new Fixture().task('t');
    fixture.with(inner => makeTask(inner.make(Number).tagged(Repo, 'prod').from().value(1).make(Number).tagged(other, 'staging').from().value(2), Task, { id: '' }).named('x').from().value(new Task('x', fixture.journal)));
    const error = await rejection(() => fixture.app().run([':t']));
    expect(error).toBeInstanceOf(DefinitionError);
    expect((error as DefinitionError).problems.map(problem => problem.message)).toEqual([
      'the axis repo is declared with the choices [prod, dummy] and with [prod, staging]',
      'the role of Task@x: a role needs a name: the id of its descriptor is empty',
    ]);
  });
});
