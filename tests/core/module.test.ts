import { describe, expect, it } from 'vitest';
import { Activation, Axis, AxisPoint, DIKey, DefinitionError, Functoid, Injector, Marker, ModuleDef } from '../../src/distage/index.js';

class Config {
  constructor(readonly name: string) {}
}
class Service {
  constructor(readonly config: Config) {}
}
abstract class Plugin {
  abstract readonly name: string;
}
class Metrics extends Plugin {
  readonly name = 'metrics';
}
class Tracing extends Plugin {
  readonly name = 'tracing';
}
const Repo = Axis.of('repo', ['prod', 'dummy']);
const Mode = Axis.of('mode', ['live', 'test']);
const injector = new Injector();
const kinds = (module: ModuleDef): string[] => module.bindings.map(binding => `${binding.kind} ${binding.key}${binding.tags.length === 0 ? '' : ` [${binding.tags.join(',')}]`}`);

describe('a module', () => {
  // 0.0.7 mutated the module in place: a "copy" extended for a test changed the original
  it('is a value: every step returns a new module and leaves its receiver as it was', () => {
    const empty = new ModuleDef();
    const one = empty.make(Config).from().value(new Config('a'));
    const two = one.make(Service).from().type(Service, [Config]);
    const other = one.many(Plugin).from().type(Metrics);
    expect(kinds(empty)).toEqual([]);
    expect(kinds(one)).toEqual(['make Config']);
    expect(kinds(two)).toEqual(['make Config', 'make Service']);
    expect(kinds(other)).toEqual(['make Config', 'element Set<Plugin>']);
    expect(Object.isFrozen(one)).toBe(true);
    expect(Object.isFrozen(one.bindings)).toBe(true);
    expect(Object.isFrozen(one.bindings[0])).toBe(true);
    expect(Object.isFrozen(one.bindings[0]!.tags)).toBe(true);
    expect(() => (one.bindings as unknown[]).push(1)).toThrow(TypeError);
  });

  it('keeps the steps of the DSL apart: a step that is reused does not see later ones', () => {
    const base = new ModuleDef().make(Config);
    const prod = base.tagged(Repo, 'prod').from().value(new Config('prod'));
    const named = base.named('other').from().value(new Config('other'));
    expect(kinds(prod)).toEqual(['make Config [repo:prod]']);
    expect(kinds(named)).toEqual(['make Config@other']);
  });

  it('records where a definition was written', () => {
    const module = new ModuleDef().make(Config).from().value(new Config('a')); // the line of this definition
    const origin = module.bindings[0]!.origin!;
    expect(origin.file).toMatch(/tests\/core\/module\.test\.ts$/);
    const line = new Error().stack!.split('\n')[1]!.match(/:(\d+):\d+\)?$/)![1];
    expect(origin.line).toBe(Number(line) - 3);
    expect(String(module.bindings[0])).toMatch(/^make Config <- value \(at .*module\.test\.ts:\d+:\d+\)$/);
  });

  it('prints its definitions', () => {
    const module = new ModuleDef()
      .make(Config).tagged(Repo, 'prod').from().value(new Config('a'))
      .make(Service).from().type(Service, [Config])
      .many(Plugin).tagged(Mode.is('test'), Repo.is('dummy')).from().type(Metrics)
      .many(Plugin).from().weak(Tracing)
      .many(Plugin).declare()
      .modify(Config).by([Service], config => config)
      .makeSubcontext(Service).from().module(new ModuleDef());
    const lines = module.toString().split('\n').map(line => line.replace(/ \(at .*\)$/, ''));
    expect(lines).toEqual([
      'ModuleDef(',
      '  make Config tagged repo:prod <- value',
      '  make Service <- class Service(Config)',
      '  element of Set<Plugin> tagged mode:test, repo:dummy <- class Metrics',
      '  element of Set<Plugin> <- weak reference to Tracing',
      '  set Set<Plugin>',
      '  modify Config <- function(Config, Service)',
      '  make Subcontext<Service> <- subcontext',
      ')',
    ]);
    expect(String(new ModuleDef())).toBe('ModuleDef()');
  });

  it('lists its axes, those of subcontexts included', () => {
    const inner = new ModuleDef().make(Config).tagged(Mode, 'test').from().value(new Config('t'));
    const module = new ModuleDef().make(Config).tagged(Repo, 'prod').from().value(new Config('p')).makeSubcontext(Config).from().module(inner);
    expect(module.axes().map(axis => axis.name)).toEqual(['repo', 'mode']);
  });
});

describe('markers', () => {
  const Owner = new Marker<{ team: string }>('owner');
  const Deprecated = new Marker<boolean>('deprecated');

  it('annotate a binding and are read back by what inspects the module', () => {
    const module = new ModuleDef()
      .make(Config).marked(Owner, { team: 'platform' }).marked(Deprecated, true).tagged(Repo, 'prod').from().value(new Config('a'))
      .make(Service).from().type(Service, [Config]);
    const [config, service] = module.bindings;
    expect(config!.marker(Owner)).toEqual({ team: 'platform' });
    expect(config!.marker(Deprecated)).toBe(true);
    expect(service!.marker(Owner)).toBeUndefined();
    expect(service!.markers.size).toBe(0);
    expect(String(config).replace(/ \(at .*\)$/, '')).toBe('make Config marked owner, deprecated tagged repo:prod <- value');
    // a marker is itself, not its description
    expect(config!.marker(new Marker<{ team: string }>('owner'))).toBeUndefined();
  });

  it('play no part in planning', () => {
    const plain = new ModuleDef().make(Config).from().value(new Config('a'));
    const marked = new ModuleDef().make(Config).marked(Deprecated, true).from().value(new Config('a'));
    expect(injector.plan(marked, [Config]).toString()).toBe(injector.plan(plain, [Config]).toString());
    expect(() => new ModuleDef().make(Config).marked('owner' as never, 1)).toThrow(/marked\(\.\.\.\) expects a Marker/);
  });
});

describe('append', () => {
  it('adds the definitions of other modules in order', () => {
    const a = new ModuleDef().make(Config).from().value(new Config('a'));
    const b = new ModuleDef().make(Service).from().type(Service, [Config]);
    const c = new ModuleDef().many(Plugin).from().type(Metrics);
    expect(kinds(a.append(b, c))).toEqual(['make Config', 'make Service', 'element Set<Plugin>']);
    expect(kinds(a)).toEqual(['make Config']);
  });

  // a definition is identified by itself: a shared module that arrives twice is there once
  it('includes a definition once, however often it arrives', () => {
    const shared = new ModuleDef().many(Plugin).from().type(Metrics);
    const left = shared.make(Config).from().value(new Config('a'));
    const right = shared.make(Service).from().type(Service, [Config]);
    const all = left.append(right).append(shared, left);
    expect(kinds(all)).toEqual(['element Set<Plugin>', 'make Config', 'make Service']);
    expect(injector.produce(all, [DIKey.set(Plugin)]).get(DIKey.set(Plugin)).size).toBe(1);
  });

  it('treats two equal-looking definitions as two', () => {
    const twice = new ModuleDef().make(Config).from().value(new Config('a')).append(new ModuleDef().make(Config).from().value(new Config('a')));
    expect(() => injector.plan(twice, [Config])).toThrow(/conflicting bindings: Config/);
  });
});

describe('overriddenBy', () => {
  // 0.0.7 replaced by key and tags, so an override without tags lost against a tagged original
  it('replaces every alternative of a key that the other module makes', () => {
    const base = new ModuleDef()
      .make(Config).tagged(Repo, 'prod').from().value(new Config('prod'))
      .make(Config).tagged(Repo, 'dummy').from().value(new Config('dummy'))
      .make(Service).from().type(Service, [Config]);
    const test = new ModuleDef().make(Config).from().value(new Config('test'));
    const overridden = base.overriddenBy(test);
    expect(kinds(overridden)).toEqual(['make Service', 'make Config']);
    expect(injector.produce(overridden, [Service], { activation: Activation.of(Repo.is('prod')) }).get(Service).config.name).toBe('test');
    expect(kinds(base)).toHaveLength(3);
  });

  // 0.0.7 dropped the set elements of the original
  it('adds set elements and modifications instead of replacing them', () => {
    const base = new ModuleDef()
      .make(Config).from().value(new Config('base'))
      .many(Plugin).from().type(Metrics)
      .modify(Config).by([], config => new Config(`${config.name}+base`));
    const over = new ModuleDef()
      .many(Plugin).from().type(Tracing)
      .modify(Config).by([], config => new Config(`${config.name}+over`));
    const locator = injector.produce(base.overriddenBy(over), [Config, DIKey.set(Plugin)]);
    expect([...locator.get(DIKey.set(Plugin))].map(plugin => plugin.name)).toEqual(['metrics', 'tracing']);
    expect(locator.get(Config).name).toBe('base+base+over');
  });

  it('replaces a declared set by a declaration, and keeps the elements', () => {
    const base = new ModuleDef().many(Plugin).declare().many(Plugin).from().type(Metrics);
    const over = new ModuleDef().many(Plugin).declare();
    expect(kinds(base.overriddenBy(over))).toEqual(['element Set<Plugin>', 'set Set<Plugin>']);
  });

  it('changes nothing when applied twice, or with a module that has the same definitions', () => {
    const base = new ModuleDef().make(Config).from().value(new Config('base')).many(Plugin).from().type(Metrics);
    const over = new ModuleDef().make(Config).from().value(new Config('over')).many(Plugin).from().type(Tracing);
    const once = base.overriddenBy(over);
    expect(once.overriddenBy(over).bindings).toEqual(once.bindings);
    expect(base.overriddenBy(base).bindings).toEqual(base.bindings);
    expect(base.overriddenBy(new ModuleDef()).bindings).toEqual(base.bindings);
  });

  it('does not touch a key of another name or kind', () => {
    const base = new ModuleDef().make(Config).named('a').from().value(new Config('a')).make(Config).from().value(new Config('plain'));
    const over = new ModuleDef().make(Config).named('a').from().value(new Config('A'));
    expect(kinds(base.overriddenBy(over))).toEqual(['make Config', 'make Config@a']);
  });
});

describe('mistakes in definitions', () => {
  const module = new ModuleDef();

  it.each([
    ['a set key in make', () => module.make(DIKey.set(Plugin)), /make\(Set<Plugin>\): expected the key of a single component/],
    ['a set key in modify', () => module.modify(DIKey.set(Plugin)), /modify\(Set<Plugin>\)/],
    ['a set of sets', () => module.many(DIKey.set(Plugin)), /many\(Set<Plugin>\)/],
    ['a subcontext key in make', () => module.make(DIKey.subcontext(Service)), /a subcontext with makeSubcontext/],
    ['two choices of one axis', () => module.make(Config).tagged(Repo, 'prod').tagged(Repo, 'dummy'), /two choices of the axis repo: prod and dummy/],
    ['a choice that the axis lacks', () => module.make(Config).tagged(Repo, 'staging' as 'prod'), /axis repo has no choice "staging"; its choices are \[prod, dummy\]/],
    ['a tag that is not a point', () => module.make(Config).tagged('repo:prod' as never), /expected a point of an axis/],
    ['a tag whose axis is not an axis', () => module.make(Config).tagged('repo' as never, 'prod' as never), /expected an axis and one of its choices/],
    ['a tagged declaration of a set', () => module.many(Plugin).tagged(Repo, 'prod').declare(), /a declared set cannot be tagged/],
    ['a function with more parameters than keys', () => module.make(Service).from().func([] as unknown as [typeof Config], (config: Config) => new Service(config)), /declares 1 parameters and is given 0 dependencies/],
    ['a class with more parameters than keys', () => module.make(Service).from().type(Service, [] as unknown as [typeof Config]), /class Service declares 1 parameters and is given 0 dependencies/],
    ['a class whose constructor is not described', () => module.make(Service).from().type(Service as unknown as new () => Service), /the constructor of Service takes 1 parameters and is not described/],
    ['something that is not a functoid', () => module.make(Config).from().functoid((() => new Config('x')) as unknown as Functoid<Config>), /functoid\(\.\.\.\) expects a Functoid/],
    ['an alias of a set', () => module.make(Config).from().alias(DIKey.set(Config) as never), /alias\(Set<Config>\)/],
    ['a resource without a release', () => module.make(Config).from().resource([], () => new Config('x'), undefined as never), /the release must be a function/],
    ['a module that is not one', () => module.makeSubcontext(Service).from().module({} as ModuleDef), /module\(\.\.\.\) expects a ModuleDef/],
    ['a module of things that are not bindings', () => new ModuleDef([{}] as never), /a module is made of bindings/],
    ['an empty name', () => module.make(Config).named(''), /non-empty string/],
    ['an axis without choices', () => Axis.of('empty', [] as unknown as [string]), /at least one choice/],
    ['an axis with repeated choices', () => Axis.of('twice', ['a', 'a']), /repeat/],
    ['an activation with two choices of an axis', () => Activation.of(Repo.is('prod'), Repo.is('dummy')), /activation: two choices of the axis repo/],
  ])('throw where they are written: %s', (_, define, message) => {
    expect(define).toThrow(DefinitionError);
    expect(define).toThrow(message);
  });

  it('are found for the whole module when they need it: axes of one name that disagree', () => {
    const other = Axis.of('repo', ['prod', 'staging']);
    const mixed = module.make(Config).tagged(Repo, 'prod').from().value(new Config('a')).make(Config).tagged(other, 'staging').from().value(new Config('b'));
    for (const check of [() => mixed.validate(), () => injector.plan(mixed, [Config]), () => injector.verify(mixed, [Config]), () => injector.run(mixed, [Config], () => 0)]) {
      expect(check).toThrow(DefinitionError);
      expect(check).toThrow(/the axis repo is declared with the choices \[prod, dummy\] and with \[prod, staging\]/);
    }
    // the activation takes part too
    const fine = module.make(Config).tagged(Repo, 'prod').from().value(new Config('a'));
    expect(() => fine.validate()).not.toThrow();
    expect(() => injector.plan(fine, [Config], { activation: Activation.of(other.is('staging')) })).toThrow(/the axis repo is declared/);
  });

  it('accepts two declarations of an axis that agree, in any order of the choices', () => {
    const again = Axis.of('repo', ['dummy', 'prod']);
    const mixed = module.make(Config).tagged(Repo, 'prod').from().value(new Config('p')).make(Config).tagged(again, 'dummy').from().value(new Config('d'));
    expect(injector.produce(mixed, [Config], { activation: Activation.of(again.is('prod')) }).get(Config).name).toBe('p');
  });

  it('say where the definition is', () => {
    let error: unknown;
    try {
      module.many(Plugin).tagged(Repo, 'prod').declare();
    } catch (thrown) {
      error = thrown;
    }
    expect(error).toBeInstanceOf(DefinitionError);
    expect((error as DefinitionError).problems[0]!.origin!.file).toMatch(/module\.test\.ts$/);
    expect((error as DefinitionError).message).toMatch(/\(at .*module\.test\.ts:\d+:\d+\)$/);
  });
});

describe('activations', () => {
  it('are values with at most one choice per axis', () => {
    const a = Activation.of(Repo.is('prod'), Mode.is('test'), Repo.is('prod'));
    expect(String(a)).toBe('{mode:test, repo:prod}');
    expect(a.choiceOf(Repo)).toBe('prod');
    expect(a.choiceOf('mode')).toBe('test');
    expect(Activation.empty.choiceOf(Repo)).toBeUndefined();
    expect(String(a.with(Repo.is('dummy')))).toBe('{mode:test, repo:dummy}');
    expect(String(a)).toBe('{mode:test, repo:prod}');
    expect(String(Activation.of())).toBe('{}');
    expect(String(Activation.of(AxisPoint.of(Repo, 'dummy')))).toBe('{repo:dummy}');
    expect(Object.isFrozen(a)).toBe(true);
  });
});
