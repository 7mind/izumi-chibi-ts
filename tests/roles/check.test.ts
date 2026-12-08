import { describe, expect, it } from 'vitest';
import { ParserDef } from '../../src/cli/index.js';
import { Activation, Axis, DefinitionError, ModuleDef, VerificationError, VerificationResult } from '../../src/distage/index.js';
import { type CheckConfig, RoleApp, bundledRoles, makeTask } from '../../src/roles/index.js';
import { thrown } from '../support/async.js';
import { Fixture, Task, descriptor, str } from '../support/roles.js';

const Repo = Axis.of('repo', ['prod', 'dummy']);
const World = Axis.of('world', ['real', 'mock']);

/** An application with a defect that shows only with the production repository: nothing binds the DSN. */
function checked(): Fixture {
  const fixture = new Fixture();
  return fixture
    .with(module =>
      module.append(bundledRoles)
        .make(String).named('repo').tagged(Repo, 'prod').from().func([str('dsn')], dsn => {
          fixture.journal.add('constructed the repository');
          return `postgres at ${dsn}`;
        })
        .make(String).named('repo').tagged(Repo, 'dummy').from().value('memory')
        .make(String).named('world').tagged(World, 'real').from().value('internet')
        .make(String).named('world').tagged(World, 'mock').from().value('fake'))
    .service('api', str('repo'))
    .task('report', str('world'))
    .task('plain');
}

function refused(app: RoleApp, config: CheckConfig): DefinitionError {
  const error = thrown(() => app.check(config));
  if (!(error instanceof DefinitionError)) {
    throw new Error('the check failed with something else than a mistake in a declaration', { cause: error });
  }
  return error;
}

// The counterpart of upstream PlanCheck, after TestCheck of Gore.
describe('the wiring check', () => {
  it('finds a role that cannot be assembled under some activation, without constructing anything', () => {
    const fixture = checked();
    const result = fixture.app({ name: 'checked' }).check();
    expect(result).toBeInstanceOf(VerificationResult);
    expect(result.ok).toBe(false);
    expect(result.issues).toHaveLength(1);
    const [found] = result.issues;
    expect(found!.issue.kind).toBe('missing-binding');
    expect(found!.issue.key.equals(str('dsn'))).toBe(true);
    expect(String(found!.where)).toBe('{repo:prod}');
    expect(found!.example.choiceOf(Repo)).toBe('prod');
    // the path starts at a role: at the service, or at the set of all services that :all-roles needs
    expect(found!.issue.path.length).toBeGreaterThanOrEqual(3);
    expect(found!.issue.path.slice(-2).map(String)).toEqual(['String@repo', 'String@dsn']);
    expect(String(result)).toContain('missing binding: String@dsn');
    expect(thrown(() => result.orThrow())).toBeInstanceOf(VerificationError);
    // every role is a root
    expect(result.roots.map(String)).toEqual(['RunAllRoles', 'RunAllTasks', 'Service@api', 'Help', 'Task@plain', 'Task@report']);
    // nothing was constructed and no role ran
    expect(fixture.journal.events).toEqual([]);
  });

  const passing: readonly (readonly [string, CheckConfig])[] = [
    ['the defective choice is excluded', { excludeActivations: 'repo:prod' }],
    ['the exclusion has empty parts and spaces', { excludeActivations: ' | repo:prod |  | world:mock repo:dummy | ' }],
    ['only roles without the defect are selected', { roles: 'report plain help' }],
    ['the roles are named with their colons', { roles: ':report :plain' }],
    ['all roles but the defective ones are selected', { roles: '* -api -all-roles' }],
    ['the DSN comes from outside', { provided: [str('dsn')] }],
    ['an asterisk comes with an exclusion of every combination that has the defect', { roles: '*', excludeActivations: 'repo:prod world:real | repo:prod world:mock' }],
    ['several spaces part the names', { roles: '  report    plain  ' }],
  ];

  it.each(passing)('passes when %s', (_name, config) => {
    const fixture = checked();
    const result = fixture.app().check(config);
    expect(String(result)).toMatch(/can be planned under every activation/);
    expect(result.ok).toBe(true);
    expect(result.orThrow()).toBe(result);
    expect(fixture.journal.events).toEqual([]);
  });

  it('takes an exclusion of several choices as one of their combination only', () => {
    const narrow = checked().app().check({ excludeActivations: 'repo:prod world:mock' });
    expect(narrow.ok).toBe(false);
    expect(narrow.issues).toHaveLength(1);
    expect(String(narrow.issues[0]!.example)).toBe('{repo:prod, world:real}');
  });

  it('finds the defect through the set of all services too', () => {
    const result = checked().app().check({ roles: 'all-roles' });
    expect(result.ok).toBe(false);
    expect(result.issues.map(found => String(found.issue.key))).toEqual(['String@dsn']);
    expect(result.roots.map(String)).toEqual(['RunAllRoles']);
  });

  it('checks every activation: the default activation of the application plays no part', () => {
    const app = checked().app({ defaultActivation: Activation.of(Repo.is('dummy'), World.is('mock')) });
    expect(app.check().ok).toBe(false);
  });

  it('passes the budget of the verification on', () => {
    const result = checked().app().check({ excludeActivations: 'repo:prod', budget: 1 });
    expect([result.ok, result.incomplete]).toEqual([false, true]);
  });
});

// After TestCheckRefusesWhatItCannotUnderstand of Gore.
describe('the wiring check refuses', () => {
  const cases: readonly (readonly [string, CheckConfig])[] = [
    ['unknown roles in the selection "nope report nix": nope, nix', { roles: 'nope report nix' }],
    ['unknown roles in the selection "* -nope": nope', { roles: '* -nope' }],
    ['invalid role selection "* report"; the syntax is "*" for all roles, "role1 role2" for some, "* -role1 -role2" for all but some', { roles: '* report' }],
    ['invalid role selection "report -api"', { roles: 'report -api' }],
    ['invalid role selection "-api"', { roles: '-api' }],
    ['invalid role selection "* -"', { roles: '* -' }],
    ['invalid role selection "report *"', { roles: 'report *' }],
    ['the selection "* -api -report -plain -help -all-tasks -all-roles" leaves no role to check', { roles: '* -api -report -plain -help -all-tasks -all-roles' }],
    ['the excluded activation "mode:test": unknown axis "mode"; the application has repo:(prod|dummy) world:(real|mock)', { excludeActivations: 'repo:prod | mode:test' }],
    ['the excluded activation "repo": invalid axis choice "repo"', { excludeActivations: 'repo' }],
    ['the excluded activation "repo:staging": unknown choice "staging" of the axis "repo" (choices: prod, dummy)', { excludeActivations: 'repo:staging' }],
    ['the excluded activation "repo:prod repo:dummy": conflicting choices, one choice can be activated on each axis: repo: prod, dummy', { excludeActivations: 'repo:prod repo:dummy' }],
  ];

  it.each(cases)('a configuration that it cannot understand: %s', (message, config) => {
    const fixture = checked();
    const error = refused(fixture.app(), config);
    expect(error.message).toContain(`distage: check: ${message}`);
    expect(fixture.journal.events).toEqual([]);
  });

  it('a selection of roles that the application does not have, with the roles it has', () => {
    expect(refused(checked().app(), { roles: 'nope' }).message).toMatch(/^distage: check: unknown roles in the selection "nope": nope\n\nAvailable roles:\n\[ \] all-roles, service RunAllRoles \(at .*src\/roles\/bundled\.ts:\d+:\d+\)\n/);
  });

  it('a configuration with every mistake in it at once', () => {
    const error = refused(checked().app(), { roles: 'report *', excludeActivations: 'mode:test | repo | repo:prod' });
    expect(error.problems.map(problem => problem.message.split('\n')[0])).toEqual([
      'check: invalid role selection "report *"; the syntax is "*" for all roles, "role1 role2" for some, "* -role1 -role2" for all but some',
      'check: the excluded activation "mode:test": unknown axis "mode"; the application has repo:(prod|dummy) world:(real|mock)',
      'check: the excluded activation "repo": invalid axis choice "repo": the syntax is axisName:axisChoice, as in repo:prod',
    ]);
  });

  it('a configuration that is not one, in a program without types', () => {
    const error = refused(checked().app(), { roles: ['api'], excludeActivations: 1 } as never);
    expect(error.problems.map(problem => problem.message)).toEqual(['check: `roles` is not a text such as "* -role1"', 'check: `excludeActivations` is not a text such as "repo:dummy | world:mock"']);
  });

  it('an application that is declared wrongly', () => {
    const clash = new Fixture().task('a');
    clash.with(module => makeTask(module, Task, descriptor('a')).named('other').from().value(new Task('other', clash.journal)));
    expect(refused(clash.app(), {}).message).toContain('role name clash: "a"');

    const bad = new ParserDef();
    bad.arg('use', '', '', '');
    expect(refused(new Fixture().task('a').app({ options: bad }), {}).message).toBe('distage: the options of the application are declared wrongly: the option name "use" is declared twice');

    const none = new RoleApp({ module: new ModuleDef().make(Number).from().value(1) });
    expect(refused(none, {}).message).toBe('distage: check: the selection "" leaves no role to check\n\nthe application declares no roles');
  });
});

// After TestCheckFindsBindingsThatAreNeverUsed of Gore.
describe('the wiring check and bindings that are never used', () => {
  it('fails on a binding of a role that no activation selects, unless that is allowed', () => {
    const fixture = new Fixture();
    const role = descriptor('r');
    fixture.with(module => makeTask(module, Task, role).from().value(new Task('default', fixture.journal)))
      .with(module => makeTask(module, Task, role).tagged(Repo, 'prod').from().value(new Task('prod', fixture.journal)))
      .with(module => makeTask(module, Task, role).tagged(Repo, 'dummy').from().value(new Task('dummy', fixture.journal)));
    const result = fixture.app().check();
    expect([result.ok, result.issues.length]).toEqual([false, 0]);
    expect(result.unused.map(binding => String(binding).replace(/ \(at .*\)$/, ''))).toEqual(['make Task marked role <- value']);
    const allowed = fixture.app().check({ allowUnused: true });
    expect([allowed.ok, allowed.unused.length]).toEqual([true, 1]);
    // the same with the set of all tasks in play
    const withBundled = fixture.with(module => module.append(bundledRoles)).app().check();
    expect(withBundled.unused.map(binding => String(binding).replace(/ \(at .*\)$/, ''))).toEqual(['make Task marked role <- value']);
  });

  it('does not count what the launcher provides and no role uses', () => {
    const plain = new Fixture().with(module => module.append(bundledRoles)).task('t').service('s').app().check();
    expect([plain.ok, plain.unused]).toEqual([true, []]);
    expect(plain.examined).toBeGreaterThan(0);
  });
});
