import { describe, expect, it } from 'vitest';
import { Activation, Axis, type AxisPoint, DIKey, DistageError, Injector, ModuleDef, PlanningError, type PlanningIssue } from '../../src/distage/index.js';
import { rejection, thrown } from '../support/async.js';

class Config {
  constructor(readonly name: string) {}
}
class Repository {
  constructor(readonly name: string) {}
}
class Service {
  constructor(readonly repository: Repository) {}
}
class Plugin {
  constructor(readonly name: string) {}
}
const Repo = Axis.of('repo', ['prod', 'dummy']);
const Mode = Axis.of('mode', ['live', 'test']);
const injector = new Injector();
const under = (...points: AxisPoint[]): { activation: Activation } => ({ activation: Activation.of(...points) });

function issuesOf(run: () => unknown): readonly PlanningIssue[] {
  try {
    run();
  } catch (error) {
    if (error instanceof PlanningError) {
      return error.issues;
    }
    throw error;
  }
  throw new Error('planning succeeded');
}

const repositories = new ModuleDef()
  .make(Repository).tagged(Repo, 'prod').from().value(new Repository('prod'))
  .make(Repository).tagged(Repo, 'dummy').from().value(new Repository('dummy'))
  .make(Service).from().type(Service, [Repository]);

describe('which binding is selected', () => {
  const selected = (module: ModuleDef, ...points: AxisPoint[]): string =>
    injector.produce(module, [Repository], under(...points)).get(Repository).name;

  it('is the one whose tags the activation satisfies', () => {
    expect(selected(repositories, Repo.is('prod'))).toBe('prod');
    expect(selected(repositories, Repo.is('dummy'))).toBe('dummy');
  });

  it('is undecided between alternatives of an axis without a choice', () => {
    const issues = issuesOf(() => injector.plan(repositories, [Service]));
    expect(issues.map(issue => [issue.kind, String(issue.key), issue.path.map(String), issue.bindings.length])).toEqual([
      ['conflicting-bindings', 'Repository', ['Service', 'Repository'], 2],
    ]);
  });

  // The rule of distage: an untagged default loses to a tagged binding only where the tags hold.
  // 0.0.7 counted tags, and its tests pinned that a default wins when the axis has no choice.
  it('is the default where no tagged binding applies, and undecided while the axis is open', () => {
    const module = new ModuleDef()
      .make(Repository).from().value(new Repository('default'))
      .make(Repository).tagged(Repo, 'prod').from().value(new Repository('prod'));
    expect(selected(module, Repo.is('prod'))).toBe('prod');
    expect(selected(module, Repo.is('dummy'))).toBe('default');
    expect(issuesOf(() => injector.plan(module, [Repository])).map(issue => issue.kind)).toEqual(['conflicting-bindings']);
  });

  it('is the most specific one when its tags include those of every other candidate', () => {
    const module = new ModuleDef()
      .make(Repository).tagged(Repo, 'prod').from().value(new Repository('prod'))
      .make(Repository).tagged(Repo, 'prod').tagged(Mode, 'test').from().value(new Repository('prod in test'));
    expect(selected(module, Repo.is('prod'), Mode.is('test'))).toBe('prod in test');
    expect(selected(module, Repo.is('prod'), Mode.is('live'))).toBe('prod');
    // tags on different axes do not include each other: two tags do not beat one
    const crossed = new ModuleDef()
      .make(Repository).tagged(Repo, 'prod').from().value(new Repository('prod'))
      .make(Repository).tagged(Mode, 'test').from().value(new Repository('test'));
    expect(issuesOf(() => injector.plan(crossed, [Repository], under(Repo.is('prod'), Mode.is('test')))).map(issue => issue.kind)).toEqual(['conflicting-bindings']);
  });

  it('is a single candidate even when its axis has no choice, and nothing when the choice differs', () => {
    const module = new ModuleDef().make(Repository).tagged(Repo, 'prod').from().value(new Repository('prod'));
    expect(selected(module)).toBe('prod');
    expect(issuesOf(() => injector.plan(module, [Repository], under(Repo.is('dummy')))).map(issue => issue.kind)).toEqual(['missing-binding']);
  });

  it('does not depend on an axis that the reached bindings do not mention', () => {
    const module = repositories.make(Config).tagged(Mode, 'test').from().value(new Config('test')).make(Config).tagged(Mode, 'live').from().value(new Config('live'));
    expect(injector.produce(module, [Service], under(Repo.is('prod'))).get(Service).repository.name).toBe('prod');
  });
});

describe('planning errors', () => {
  it('name the key, the path from a root and the definition that asks', () => {
    const module = new ModuleDef().make(Service).from().type(Service, [Repository]);
    const error = (() => { try { injector.plan(module, [Service]); } catch (thrown) { return thrown; } return undefined; })();
    expect(error).toBeInstanceOf(PlanningError);
    const planning = error as PlanningError;
    expect(planning.roots.map(String)).toEqual(['Service']);
    expect(planning.activation).toBe(Activation.empty);
    expect(planning.issues).toHaveLength(1);
    expect(planning.issues[0]!.bindings).toEqual([module.bindings[0]]);
    expect(planning.message.replace(/\(at [^)]*\)/g, '(at …)')).toBe([
      'distage: cannot plan [Service] under {}: 1 issue',
      '  1. missing binding: Repository',
      '     path: Service -> Repository',
      '     required by: make Service <- class Service(Repository) (at …)',
    ].join('\n'));
  });

  it('list every defect, not only the first', () => {
    const Cache = DIKey.token<string>('Cache');
    const module = new ModuleDef()
      .make(Service).from().func([Repository, Cache, Config], repository => new Service(repository))
      .make(Config).from().value(new Config('a'))
      .make(Config).from().value(new Config('b'));
    const issues = issuesOf(() => injector.plan(module, [Service]));
    expect(issues.map(issue => `${issue.kind} ${issue.key}`)).toEqual(['missing-binding Repository', 'missing-binding Cache', 'conflicting-bindings Config']);
  });

  it('report a cycle with its keys and the definitions that close it', () => {
    const A = DIKey.token<string>('A');
    const B = DIKey.token<string>('B');
    const C = DIKey.token<string>('C');
    const module = new ModuleDef()
      .make(A).from().func([B], b => b)
      .make(B).from().func([C], c => c)
      .make(C).from().func([A], a => a);
    const issues = issuesOf(() => injector.plan(module, [A]));
    expect(issues).toHaveLength(1);
    expect(issues[0]!.kind).toBe('dependency-cycle');
    expect(issues[0]!.cycle.map(String)).toEqual(['A', 'B', 'C']);
    expect(issues[0]!.bindings).toEqual(module.bindings);
    expect(() => injector.plan(module, [A])).toThrow(/dependency cycle: A -> B -> C -> A/);
    // a component that needs itself
    const self = new ModuleDef().make(A).from().func([A], a => a);
    expect(issuesOf(() => injector.plan(self, [A]))[0]!.cycle.map(String)).toEqual(['A']);
  });

  it('report a set element and a modification on an axis without a choice', () => {
    const elements = new ModuleDef().many(Plugin).tagged(Repo, 'prod').from().value(new Plugin('p'));
    const issues = issuesOf(() => injector.plan(elements, [DIKey.set(Plugin)]));
    expect(issues.map(issue => [issue.kind, String(issue.key), issue.axis])).toEqual([['unset-axis', 'Set<Plugin>', 'repo']]);
    expect(() => injector.plan(elements, [DIKey.set(Plugin)])).toThrow(/unset axis: Set<Plugin> depends on the axis repo, which has no choice/);
    const modified = new ModuleDef().make(Config).from().value(new Config('a')).modify(Config).tagged(Mode, 'test').by([], config => config);
    expect(issuesOf(() => injector.plan(modified, [Config])).map(issue => [issue.kind, issue.axis])).toEqual([['unset-axis', 'mode']]);
    expect(injector.plan(modified, [Config], under(Mode.is('live'))).step(DIKey.of(Config))!.modifications).toEqual([]);
  });

  it('report a modification of a key that nothing makes', () => {
    const module = new ModuleDef().modify(Config).by([], config => config);
    expect(issuesOf(() => injector.plan(module, [Config])).map(issue => issue.kind)).toEqual(['modification-without-binding']);
  });

  it('do not arise from definitions that the roots do not reach', () => {
    const module = repositories
      .make(Config).from().value(new Config('a'))
      .make(Config).from().value(new Config('b'))
      .make(Plugin).from().func([DIKey.token<string>('Nowhere')], () => new Plugin('p'));
    expect(injector.plan(module, [Service], under(Repo.is('prod'))).keys().map(String)).toEqual(['Repository', 'Service']);
  });
});

describe('a plan', () => {
  const A = DIKey.token<string>('A');
  const B = DIKey.token<string>('B');
  const C = DIKey.token<string>('C');
  const D = DIKey.token<string>('D');
  const module = new ModuleDef()
    .make(C).from().value('c')
    .make(A).from().func([B, C, D], (b, c, d) => `a(${b},${c},${d})`)
    .make(B).from().func([D], d => `b(${d})`)
    .make(D).from().value('d');

  it('lists every key after what it needs, and otherwise in the order of definition', () => {
    const plan = injector.plan(module, [A]);
    expect(plan.keys().map(String)).toEqual(['C', 'D', 'B', 'A']);
    expect(plan.step(A)!.dependencies.map(String)).toEqual(['B', 'C', 'D']);
    expect(plan.indexOf(B)).toBe(2);
    expect(plan.step(DIKey.token('E'))).toBeUndefined();
    expect(plan.roots.map(String)).toEqual(['A']);
  });

  it('has only what the roots need', () => {
    expect(injector.plan(module, [B]).keys().map(String)).toEqual(['D', 'B']);
    expect(injector.plan(module, []).steps).toEqual([]);
  });

  it('treats roots as a set of keys', () => {
    class Root {}
    const roots = new ModuleDef().make(Root).from().type(Root);
    expect(injector.plan(roots, [Root, DIKey.of(Root), Root]).roots.map(String)).toEqual(['Root']);
  });

  it('prints itself', () => {
    const plugins = module
      .many(Plugin).from().func([A], a => new Plugin(a))
      .many(Plugin).tagged(Repo, 'dummy').from().value(new Plugin('dummy'))
      .modify(B).tagged(Repo, 'prod').by([C], (b, c) => b + c);
    const plan = injector.plan(plugins, [DIKey.set(Plugin)], under(Repo.is('prod')));
    expect(plan.toString()).toBe([
      'Plan of [Set<Plugin>] under {repo:prod}:',
      '  1. C := value',
      '  2. D := value',
      '  3. B := function(D); modified by function(B, C) [repo:prod]',
      '  4. A := function(B, C, D)',
      '  5. Set<Plugin> := {function(A)}',
    ].join('\n'));
    const dot = plan.toDot();
    expect(dot.startsWith('digraph plan {')).toBe(true);
    expect(dot).toContain('"s3" [label="A := function(B, C, D)"];');
    expect(dot).toContain('"s3" -> "s2";');
    expect(dot).toContain('"s4" [label="Set<Plugin> := {function(A)}", penwidth=2];');
  });

  it('is immutable and can be executed again', () => {
    const plan = injector.plan(module, [A]);
    expect(Object.isFrozen(plan)).toBe(true);
    expect(Object.isFrozen(plan.steps)).toBe(true);
    expect(plan.steps.every(step => Object.isFrozen(step) && Object.isFrozen(step.dependencies) && Object.isFrozen(step.modifications) && Object.isFrozen(step.elements))).toBe(true);
    expect(Object.isFrozen(plan.roots)).toBe(true);
    const first = injector.produce(plan);
    const second = injector.produce(plan);
    expect(first.get(A)).toBe('a(b(d),c,d)');
    expect(second.get(A)).toBe('a(b(d),c,d)');
    expect(first).not.toBe(second);
  });
});

describe('sets', () => {
  it('exist when they are declared or have elements, and are missing otherwise', () => {
    const declared = new ModuleDef().many(Plugin).declare();
    expect(injector.produce(declared, [DIKey.set(Plugin)]).get(DIKey.set(Plugin))).toEqual(new Set());
    expect(issuesOf(() => injector.plan(new ModuleDef(), [DIKey.set(Plugin)])).map(issue => `${issue.kind} ${issue.key}`)).toEqual(['missing-binding Set<Plugin>']);
    // all elements belong to other choices: the set is there and empty
    const tagged = new ModuleDef().many(Plugin).tagged(Repo, 'prod').from().value(new Plugin('p'));
    expect(injector.produce(tagged, [DIKey.set(Plugin)], under(Repo.is('dummy'))).get(DIKey.set(Plugin)).size).toBe(0);
  });

  it('are different sets under different names', () => {
    const module = new ModuleDef()
      .many(Plugin).from().value(new Plugin('plain'))
      .many(Plugin).named('extra').from().value(new Plugin('extra'));
    const locator = injector.produce(module, [DIKey.set(Plugin), DIKey.set(Plugin).named('extra')]);
    expect([...locator.get(DIKey.set(Plugin))].map(plugin => plugin.name)).toEqual(['plain']);
    expect([...locator.get(DIKey.set(DIKey.of(Plugin).named('extra')))].map(plugin => plugin.name)).toEqual(['extra']);
  });

  // 0.0.7 had no way to put the component of a key into a set: an element was always a second instance
  it('hold the component of another key by reference', () => {
    const module = new ModuleDef()
      .make(Plugin).from().func([], () => new Plugin('shared'))
      .many(Plugin).from().ref(Plugin)
      .many(Plugin).from().func([], () => new Plugin('own'));
    const locator = injector.produce(module, [DIKey.set(Plugin), Plugin]);
    const [first, second] = [...locator.get(DIKey.set(Plugin))];
    expect(first).toBe(locator.get(Plugin));
    expect(second!.name).toBe('own');
  });

  // the example of the manual of distage: "Weak Sets"
  it('hold a weak reference only when something else needs its key', () => {
    class Strong extends Plugin {}
    class Weak extends Plugin {}
    const made: string[] = [];
    const module = (strongNeedsWeak: boolean): ModuleDef => new ModuleDef()
      .make(Strong).from().func(strongNeedsWeak ? [Weak] : [], () => { made.push('Strong'); return new Strong('strong'); })
      .make(Weak).from().func([], () => { made.push('Weak'); return new Weak('weak'); })
      .many(Plugin).from().ref(Strong)
      .many(Plugin).from().weak(Weak);
    const without = injector.produce(module(false), [DIKey.set(Plugin)]);
    expect([...without.get(DIKey.set(Plugin))].map(plugin => plugin.name)).toEqual(['strong']);
    expect(without.has(Weak)).toBe(false);
    expect(made).toEqual(['Strong']);
    made.length = 0;
    const withIt = injector.produce(module(true), [DIKey.set(Plugin)]);
    expect([...withIt.get(DIKey.set(Plugin))].map(plugin => plugin.name)).toEqual(['strong', 'weak']);
    expect([...withIt.get(DIKey.set(Plugin))][1]).toBe(withIt.get(Weak));
    expect(made).toEqual(['Weak', 'Strong']);
    // a root is a need as well
    expect(injector.produce(module(false), [DIKey.set(Plugin), Weak]).get(DIKey.set(Plugin)).size).toBe(2);
  });

  it('do not hold a weak reference to a component that comes from outside', () => {
    const weak = new ModuleDef().many(Plugin).from().weak(Plugin).make(String).from().func([Plugin], plugin => plugin.name);
    // from a parent locator
    const parent = injector.produce(new ModuleDef().make(Plugin).from().value(new Plugin('outside')), [Plugin]);
    const child = Injector.inherit(parent).produce(weak, [DIKey.set(Plugin), String]);
    expect([child.get(String), child.get(DIKey.set(Plugin)).size]).toEqual(['outside', 0]);
    // in a subcontext, from the module around it
    const Size = DIKey.token<number>('Size');
    const inner = weak.make(Size).from().func([DIKey.set(Plugin), String], plugins => plugins.size);
    const outer = new ModuleDef().make(Plugin).from().value(new Plugin('around')).makeSubcontext(Size).from().module(inner);
    expect(injector.produce(outer, [DIKey.subcontext(Size)]).get(DIKey.subcontext(Size)).run(size => size)).toBe(0);
    // and it does when the subcontext binds the key itself
    const own = inner.make(Plugin).from().value(new Plugin('own'));
    const bound = new ModuleDef().makeSubcontext(Size).from().module(own);
    expect(injector.produce(bound, [DIKey.subcontext(Size)]).get(DIKey.subcontext(Size)).run(size => size)).toBe(1);
  });

  it('accept a weak reference to a key that nothing binds', () => {
    const module = new ModuleDef().many(Plugin).from().weak(DIKey.of(Plugin).named('absent'));
    expect(injector.produce(module, [DIKey.set(Plugin)]).get(DIKey.set(Plugin)).size).toBe(0);
  });
});

describe('a parent locator', () => {
  const parent = injector.produce(new ModuleDef().make(Config).from().value(new Config('parent')).make(Repository).from().value(new Repository('parent')), [Config, Repository]);

  it('provides what the module does not bind', () => {
    const child = Injector.inherit(parent);
    const plan = child.plan(new ModuleDef().make(Service).from().type(Service, [Repository]), [Service, Config]);
    // what comes from outside precedes everything, in the order of first mention
    expect(plan.steps.map(step => `${step.kind} ${step.key}`)).toEqual(['import Repository', 'import Config', 'make Service']);
    const locator = child.produce(plan);
    expect(locator.get(Service).repository).toBe(parent.get(Repository));
    expect(locator.get(Config)).toBe(parent.get(Config));
    expect(locator.keys().map(String)).toEqual(['Service']);
    expect(locator.parent).toBe(parent);
  });

  it('is overridden by a binding of the module', () => {
    const module = new ModuleDef().make(Repository).from().value(new Repository('child')).make(Service).from().type(Service, [Repository]);
    expect(Injector.inherit(parent).produce(module, [Service]).get(Service).repository.name).toBe('child');
  });

  // 0.0.7 reported a missing binding when the module bound the key under another choice only
  it('provides a key that the module binds only under another choice', () => {
    const module = new ModuleDef().make(Repository).tagged(Repo, 'prod').from().value(new Repository('child-prod'));
    const child = Injector.inherit(parent);
    expect(child.produce(module, [Repository], under(Repo.is('dummy'))).get(Repository).name).toBe('parent');
    expect(child.produce(module, [Repository], under(Repo.is('prod'))).get(Repository).name).toBe('child-prod');
  });

  it('does not provide what it does not have', () => {
    expect(issuesOf(() => Injector.inherit(parent).plan(new ModuleDef(), [Service])).map(issue => `${issue.kind} ${issue.key}`)).toEqual(['missing-binding Service']);
  });

  it('must be a locator that is open', () => {
    expect(() => Injector.inherit({} as never)).toThrow(/must be a Locator/);
    const closed = injector.produce(new ModuleDef(), []);
    closed.closeSync();
    expect(() => Injector.inherit(closed).plan(new ModuleDef(), [])).toThrow(/the parent locator is closed/);
  });
});

describe('a call that is not as declared', () => {
  // a program without types, or one with a cast, can pass anything: it gets an error that says what was expected
  class Other {}
  const module = new ModuleDef().make(Other).from().type(Other);
  const unfinished = new ModuleDef().make(Other) as never;
  const refused = /got a definition that is not finished: make\(\.\.\.\), many\(\.\.\.\), modify\(\.\.\.\) and makeSubcontext\(\.\.\.\) are modules only after/;

  it.each<[string, () => unknown, RegExp]>([
    ['plan: an unfinished definition for a module', () => injector.plan(unfinished, [Other]), refused],
    ['plan: the source of a definition for a module', () => injector.plan(new ModuleDef().make(Other).from() as never, [Other]), refused],
    ['plan: no module', () => injector.plan(undefined as never, [Other]), /plan expects a module, got undefined/],
    ['produce: an unfinished definition', () => injector.produce(unfinished, [Other]), /produce expects a plan or a module, got a definition that is not finished/],
    ['verify: an unfinished definition', () => injector.verify(unfinished, [Other]), /verify expects a module, got a definition that is not finished/],
    ['run: an unfinished definition', () => injector.run(unfinished, [Other], () => 1), /run expects a module, got a definition that is not finished/],
    ['append: an unfinished definition', () => module.append(unfinished), /append expects modules, got a definition that is not finished/],
    ['overriddenBy: no module', () => module.overriddenBy(undefined as never), /overriddenBy expects a module, got undefined/],
    ['plan: no roots', () => injector.plan(module, undefined as never), /plan expects the list of the keys that are needed, got undefined/],
    ['plan: a class where the list of roots belongs', () => injector.plan(module, Other as never), /plan expects the list of the keys that are needed, got a function/],
    ['verify: no roots', () => injector.verify(module, undefined as never), /verify expects the list of the keys that are needed/],
    ['plan: an activation that is not one', () => injector.plan(module, [Other], { activation: 'repo:prod' } as never), /the activation must be an Activation, got "repo:prod"/],
    ['plan: options that are not an object', () => injector.plan(module, [Other], 'repo:prod' as never), /the options must be an object, got "repo:prod"/],
    ['verify: excluded combinations that are not activations', () => injector.verify(module, [Other], { exclude: ['repo:prod'] } as never), /exclude must be a list of activations/],
    ['verify: provided keys that are not a list', () => injector.verify(module, [Other], { provided: Other } as never), /provided must be a list of keys/],
    ['run: something that is not a function', () => injector.run(module, [Other], 1 as never), /run expects a function, got a number/],
    ['run: keys that are not a list', () => injector.run(module, Other as never, () => 1), /run expects the list of the keys that are needed/],
  ])('is refused with a message: %s', (_, run, message) => {
    const error = thrown(run);
    expect(error).toBeInstanceOf(DistageError);
    expect(String(error)).toMatch(message);
  });

  it('is refused before anything is constructed, by run and by runAsync', async () => {
    const log: string[] = [];
    const tracked = new ModuleDef().make(Other).from().resource([], () => { log.push('made'); return new Other(); }, () => { log.push('released'); });
    expect(() => injector.run(tracked, [Other], 1 as never)).toThrow(/run expects a function/);
    expect(String(await rejection(() => injector.runAsync(tracked, [Other], undefined as never)))).toMatch(/runAsync expects a function, got undefined/);
    expect(String(await rejection(() => injector.produceAsync(unfinished, [Other])))).toMatch(/produceAsync expects a plan or a module/);
    expect(log).toEqual([]);
  });
});
