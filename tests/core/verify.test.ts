import { describe, expect, it } from 'vitest';
import { Activation, Axis, DIKey, DefinitionError, Injector, ModuleDef, PlanningError, VerificationError } from '../../src/distage/index.js';
import { activationsOf, generateModel } from '../support/conformance.js';
import { publicActivation, publicModel } from '../support/public.js';
import { Random } from '../support/random.js';
import { thrown } from '../support/async.js';

const injector = new Injector();
const Repo = Axis.of('repo', ['prod', 'dummy']);
const Mode = Axis.of('mode', ['live', 'test']);
class Config {
  constructor(readonly name: string) {}
}
class Repository {
  constructor(readonly name: string) {}
}
class Service {
  constructor(readonly repository: Repository) {}
}
const withoutPositions = (text: string): string => text.replace(/\(at [^)]*\)/g, '(at …)');

describe('verification', () => {
  const app = new ModuleDef()
    .make(Repository).tagged(Repo, 'prod').from().func([Config], config => new Repository(config.name))
    .make(Repository).tagged(Repo, 'dummy').from().value(new Repository('dummy'))
    .make(Service).from().type(Service, [Repository]);

  it('finds a defect that only some activation shows, and gives one', () => {
    const result = injector.verify(app, [Service]);
    expect(result.ok).toBe(false);
    expect(result.incomplete).toBe(false);
    expect(result.issues).toHaveLength(1);
    const found = result.issues[0]!;
    expect([found.issue.kind, String(found.issue.key), found.issue.path.map(String)]).toEqual(['missing-binding', 'Config', ['Service', 'Repository', 'Config']]);
    expect(found.issue.bindings).toEqual([app.bindings[0]]);
    expect([String(found.where), String(found.example), found.regions]).toEqual(['{repo:prod}', '{repo:prod}', 1]);
    expect(withoutPositions(result.toString())).toBe([
      'distage: verification of [Service] failed',
      '  1. missing binding: Config',
      '     path: Service -> Repository -> Config',
      '     required by: make Repository tagged repo:prod <- function(Config) (at …)',
      '     under: {repo:prod}; for example {repo:prod}',
    ].join('\n'));
    // the example is an activation under which planning fails that way
    const planning = thrown(() => injector.plan(app, [Service], { activation: found.example })) as PlanningError;
    expect(planning.issues.map(issue => `${issue.kind} ${issue.key}`)).toEqual(['missing-binding Config']);
  });

  it('passes a module that plans under every activation, and runs no provider', () => {
    let calls = 0;
    const fixed = app.make(Config).from().func([], () => { calls++; return new Config('c'); });
    const result = injector.verify(fixed, [Service]);
    expect(result.ok).toBe(true);
    expect(result.issues).toEqual([]);
    expect(result.orThrow()).toBe(result);
    expect(result.toString()).toBe(`distage: [Service] can be planned under every activation (${result.examined} cases examined)`);
    expect(calls).toBe(0);
  });

  it('finds a hole between two axes, each of which is covered alone', () => {
    const module = new ModuleDef()
      .make(Repository).tagged(Repo, 'prod').tagged(Mode, 'live').from().value(new Repository('a'))
      .make(Repository).tagged(Repo, 'dummy').tagged(Mode, 'test').from().value(new Repository('b'));
    const result = injector.verify(module, [Repository]);
    expect(result.issues.map(found => [found.issue.kind, found.regions])).toEqual([['missing-binding', 2]]);
    expect(['{mode:test, repo:prod}', '{mode:live, repo:dummy}']).toContain(String(result.issues[0]!.example));
    expect(result.toString()).toMatch(/under: \{[^}]*\} and 1 more; for example/);
  });

  it('does not examine combinations that are excluded', () => {
    expect(injector.verify(app, [Service], { exclude: [Activation.of(Repo.is('prod'))] }).ok).toBe(true);
    const module = new ModuleDef()
      .make(Repository).tagged(Repo, 'prod').tagged(Mode, 'live').from().value(new Repository('a'))
      .make(Repository).tagged(Repo, 'dummy').from().value(new Repository('b'));
    expect(injector.verify(module, [Repository]).ok).toBe(false);
    expect(injector.verify(module, [Repository], { exclude: [Activation.of(Repo.is('prod'), Mode.is('test'))] }).ok).toBe(true);
  });

  it('reports a binding that no activation selects, unless that is allowed', () => {
    const module = new ModuleDef()
      .make(Repository).from().value(new Repository('default'))
      .make(Repository).tagged(Repo, 'prod').from().value(new Repository('prod'))
      .make(Repository).tagged(Repo, 'dummy').from().value(new Repository('dummy'));
    const result = injector.verify(module, [Repository]);
    expect(result.ok).toBe(false);
    expect(result.issues).toEqual([]);
    expect(result.unused).toEqual([module.bindings[0]]);
    expect(withoutPositions(result.toString())).toBe([
      'distage: verification of [Repository] failed',
      '  bindings that no activation selects:',
      '     make Repository <- value (at …)',
    ].join('\n'));
    const allowed = injector.verify(module, [Repository], { allowUnused: true });
    expect(allowed.ok).toBe(true);
    expect(allowed.unused).toEqual([module.bindings[0]]);
    expect(allowed.toString()).toMatch(/1 unused bindings were allowed$/);
    // a default that some choice needs is used
    const partial = new ModuleDef().make(Repository).from().value(new Repository('default')).make(Repository).tagged(Repo, 'prod').from().value(new Repository('prod'));
    expect(injector.verify(partial, [Repository]).ok).toBe(true);
  });

  it('does not report a weak reference that never becomes a member', () => {
    const module = new ModuleDef().make(Config).from().value(new Config('c')).many(Config).from().weak(Config);
    const result = injector.verify(module, [DIKey.set(Config)]);
    expect(result.ok).toBe(true);
    expect(result.unused).toEqual([]);
  });

  it('finds a cycle that only some activation closes', () => {
    const A = DIKey.token<string>('A');
    const B = DIKey.token<string>('B');
    const module = new ModuleDef()
      .make(A).tagged(Mode, 'test').from().func([B], b => b)
      .make(A).tagged(Mode, 'live').from().value('a')
      .make(B).from().func([A], a => a);
    const result = injector.verify(module, [B]);
    expect(result.issues.map(found => [found.issue.kind, found.issue.cycle.map(String).sort(), String(found.where)])).toEqual([['dependency-cycle', ['A', 'B'], '{mode:test}']]);
  });

  it('says so when its budget does not suffice, and that is not a success', () => {
    const result = injector.verify(app, [Service], { budget: 1 });
    expect([result.ok, result.incomplete, result.examined]).toEqual([false, true, 1]);
    expect(result.toString()).toMatch(/the search stopped after 1 cases: the budget is exhausted/);
    const error = thrown(() => result.orThrow());
    expect(error).toBeInstanceOf(VerificationError);
    expect((error as VerificationError).result).toBe(result);
  });

  it('refuses options that make no sense', () => {
    for (const budget of [0, -1, 1.5]) {
      expect(() => injector.verify(app, [Service], { budget })).toThrow(DefinitionError);
    }
    expect(() => injector.verify(app, [Service], { exclude: [Activation.empty] })).toThrow(/an excluded combination needs at least one choice/);
    const other = Axis.of('repo', ['a', 'b']);
    expect(() => injector.verify(app, [Service], { exclude: [Activation.of(other.is('a'))] })).toThrow(/the axis repo is declared/);
  });

  it('counts what a parent locator has as available', () => {
    const parent = injector.produce(new ModuleDef().make(Config).from().value(new Config('parent')), [Config]);
    expect(Injector.inherit(parent).verify(app, [Service]).ok).toBe(true);
  });

  it('counts keys that are declared as provided as available, without a locator that has them', () => {
    expect(injector.verify(app, [Service], { provided: [Config] }).ok).toBe(true);
    expect(injector.verify(app, [Service], { provided: [DIKey.of(Config).named('other')] }).ok).toBe(false);
    // a binding of the module still wins over what is provided
    const bound = app.make(Config).tagged(Repo, 'prod').from().value(new Config('own'));
    const result = injector.verify(bound, [Service], { provided: [Config] });
    expect([result.ok, result.unused]).toEqual([true, []]);
  });
});

describe('verification and planning', () => {
  // On random modules, through the public API: verification passes exactly when every complete
  // activation plans, and each of its examples is an activation that fails in the reported way.
  it('agree on random modules', () => {
    const random = new Random(20261208);
    let failing = 0;
    for (let i = 0; i < 400; i++) {
      const model = generateModel(random, `p${i}`, { sets: true, mutators: i % 2 === 0, references: i % 3 === 0, maxKeys: 6, maxAxes: 3 });
      const publicly = publicModel(model);
      const result = injector.verify(publicly.module, publicly.roots, { allowUnused: true });
      const broken = activationsOf(model, false).filter(activation => {
        try {
          injector.plan(publicly.module, publicly.roots, { activation: publicActivation(publicly, activation) });
          return false;
        } catch (error) {
          if (error instanceof PlanningError) {
            return true;
          }
          throw error;
        }
      });
      expect({ model: model.id, ok: result.ok }).toEqual({ model: model.id, ok: broken.length === 0 });
      for (const found of result.issues) {
        const planning = thrown(() => injector.plan(publicly.module, publicly.roots, { activation: found.example })) as PlanningError;
        expect(planning).toBeInstanceOf(PlanningError);
        expect(planning.issues.map(issue => `${issue.kind} ${issue.key}`)).toContain(`${found.issue.kind} ${found.issue.key}`);
      }
      failing += result.ok ? 0 : 1;
    }
    // the test must not lose its subject
    expect(failing).toBeGreaterThan(100);
    expect(failing).toBeLessThan(390);
  });
});
