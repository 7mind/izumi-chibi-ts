/**
 * The defects that the review of version 0.0.7 reproduced, each as a test of what replaced it.
 * A test is named by the number of its finding in the review and states what a user is entitled
 * to expect; every one of them failed on 0.0.7 (in the API of that version). Where 0.0.7 had a
 * feature that is gone, the test shows what is there instead.
 *
 * Findings without a test here: R06 (a mechanism without an effect: the rule is one function now,
 * `resolve` of the solver) and R25 (tests that asserted elapsed time: no test does).
 */
import { describe, expect, it, vi } from 'vitest';
import {
  Activation,
  Axis,
  DIKey,
  DefinitionError,
  DistageError,
  Functoid,
  Injector,
  Lifecycle,
  ModuleDef,
  PlanningError,
  ProvisioningError,
  Reflected,
} from '../../src/distage/index.js';
import { deferred, flush, rejection, thrown } from '../support/async.js';

const injector = new Injector();
const issueKinds = (error: unknown): string[] => (error as PlanningError).issues.map(issue => issue.kind);

describe('keys (R01 to R04)', () => {
  it('R01 two distinct classes with the same name are two keys', () => {
    const A1 = (() => { class Service { kind = 1; } return Service; })();
    const A2 = (() => { class Service { kind = 2; } return Service; })();
    const module = new ModuleDef().make(A1).from().value(new A1()).make(A2).from().value(new A2());
    const locator = injector.produce(module, [A1, A2]);
    expect([locator.get(A1).kind, locator.get(A2).kind]).toEqual([1, 2]);
  });

  it('R02 two tokens with the same description are two keys', () => {
    const T1 = DIKey.token<string>('Config');
    const T2 = DIKey.token<string>('Config');
    const locator = injector.produce(new ModuleDef().make(T1).from().value('one').make(T2).from().value('two'), [T1, T2]);
    expect([locator.get(T1), locator.get(T2)]).toEqual(['one', 'two']);
  });

  it('R03 two anonymous classes are two keys, for equals and for every lookup', () => {
    const makeClass = (n: number) => class { n = n; };
    const C1 = makeClass(1);
    const C2 = makeClass(2);
    expect(DIKey.of(C1).equals(DIKey.of(C2))).toBe(false);
    const locator = injector.produce(new ModuleDef().make(C1).from().type(C1).make(C2).from().type(C2), [C1, C2]);
    expect([locator.get(C1).n, locator.get(C2).n]).toEqual([1, 2]);
  });

  it('R04 a name is never confused with no name: an empty one is refused', () => {
    class X {}
    expect(() => DIKey.of(X).named('')).toThrow(DefinitionError);
    expect(DIKey.of(X).named('x').equals(DIKey.of(X))).toBe(false);
  });
});

describe('the selection of a binding (R05, R18, R29)', () => {
  const A = Axis.of('a', ['1', '2']);
  const B = Axis.of('b', ['1', '2']);
  const C = Axis.of('c', ['1', '2']);
  const K = DIKey.token<string>('K');

  it('R05a {a:1, b:1} does not beat {c:1}: neither includes the other, so they conflict', () => {
    const module = new ModuleDef()
      .make(K).tagged(A, '1').tagged(B, '1').from().value('ab')
      .make(K).tagged(C, '1').from().value('c');
    const error = thrown(() => injector.produce(module, [K], { activation: Activation.of(A.is('1'), B.is('1'), C.is('1')) }));
    expect(issueKinds(error)).toEqual(['conflicting-bindings']);
  });

  it('R05b a sole candidate is selected although its axis has no choice', () => {
    const module = new ModuleDef().make(K).tagged(A, '1').from().value('only');
    expect(injector.run(module, [K], value => value)).toBe('only');
  });

  it('R05c a default beside a tagged binding conflicts while the axis has no choice', () => {
    const module = new ModuleDef().make(K).from().value('default').make(K).tagged(A, '1').from().value('tagged');
    expect(issueKinds(thrown(() => injector.produce(module, [K])))).toEqual(['conflicting-bindings']);
    expect(injector.run(module, [K], value => value, { activation: Activation.of(A.is('1')) })).toBe('tagged');
    expect(injector.run(module, [K], value => value, { activation: Activation.of(A.is('2')) })).toBe('default');
  });

  it('R18 a set whose elements are all switched off by the activation is empty, not missing', () => {
    const module = new ModuleDef().many(K).tagged(A, '1').from().value('one');
    const locator = injector.produce(module, [DIKey.set(K)], { activation: Activation.of(A.is('2')) });
    expect(locator.get(DIKey.set(K)).size).toBe(0);
  });

  it('R29 a key that the module binds only under another choice comes from the parent locator', () => {
    const parent = injector.produce(new ModuleDef().make(K).from().value('parent'), [K]);
    const child = new ModuleDef().make(K).tagged(A, '1').from().value('child');
    const U = DIKey.token<string>('U');
    const user = child.make(U).from().func([K], value => `uses ${value}`);
    const under = (choice: '1' | '2'): string => Injector.inherit(parent).run(user, [U], value => value, { activation: Activation.of(A.is(choice)) });
    expect([under('1'), under('2')]).toEqual(['uses child', 'uses parent']);
  });
});

describe('modules (R07 to R09, R24)', () => {
  class Plugin { constructor(readonly name: string) {} }
  class Other {}
  const Env = Axis.of('env', ['prod', 'test']);

  it('R07a overriddenBy keeps the set elements that the overriding module does not touch', () => {
    const base = new ModuleDef().many(Plugin).from().value(new Plugin('a')).many(Plugin).from().value(new Plugin('b'));
    const merged = base.overriddenBy(new ModuleDef().make(Other).from().value(new Other()));
    const names = injector.run(merged, [DIKey.set(Plugin)], plugins => [...plugins].map(plugin => plugin.name).sort());
    expect(names).toEqual(['a', 'b']);
  });

  it('R07b overriddenBy keeps the tagged alternatives that the overriding module does not touch', () => {
    const base = new ModuleDef()
      .make(Plugin).tagged(Env, 'prod').from().value(new Plugin('prod'))
      .make(Plugin).tagged(Env, 'test').from().value(new Plugin('test'));
    const merged = base.overriddenBy(new ModuleDef().make(Other).from().value(new Other()));
    const name = (choice: 'prod' | 'test'): string => injector.run(merged, [Plugin], plugin => plugin.name, { activation: Activation.of(Env.is(choice)) });
    expect([name('prod'), name('test')]).toEqual(['prod', 'test']);
  });

  it('R08 including the same module twice is idempotent', () => {
    const shared = new ModuleDef().make(Other).from().value(new Other());
    const a = new ModuleDef().append(shared);
    const b = new ModuleDef().append(shared);
    expect(a.append(b).bindings).toHaveLength(1);
    expect(injector.run(a.append(b), [Other], other => other)).toBeInstanceOf(Other);
  });

  it('R09 an unfinished definition cannot be taken for a module', () => {
    const unfinished = new ModuleDef().make(Other); // no .from(): this is not a module, and the compiler says so
    // @ts-expect-error a definition without its source is not a module
    const asModule: ModuleDef = unfinished;
    expect(asModule).not.toBeInstanceOf(ModuleDef);
    expect(() => injector.plan(asModule, [Other])).toThrow(/plan expects a module, got a definition that is not finished/);
    expect(thrown(() => injector.plan(asModule, [Other]))).toBeInstanceOf(DistageError);
  });

  it('R09b a module is not changed by building another module from it', () => {
    const base = new ModuleDef().make(Other).from().value(new Other());
    const derived = base.make(Plugin).from().value(new Plugin('x'));
    expect([base.bindings.length, derived.bindings.length]).toEqual([1, 2]);
    expect(Object.isFrozen(base) && Object.isFrozen(base.bindings)).toBe(true);
  });

  it('R24 append adds and reports a conflict; overriddenBy is what lets the second module win', () => {
    abstract class Database { abstract kind: string; }
    class PostgresDatabase extends Database { kind = 'postgres'; }
    class InMemoryDatabase extends Database { kind = 'memory'; }
    const baseModule = new ModuleDef().make(Database).from().type(PostgresDatabase);
    const testModule = new ModuleDef().make(Database).from().type(InMemoryDatabase);
    expect(issueKinds(thrown(() => injector.produce(baseModule.append(testModule), [Database])))).toEqual(['conflicting-bindings']);
    expect(injector.run(baseModule.overriddenBy(testModule), [Database], database => database.kind)).toBe('memory');
  });
});

describe('the description of a constructor (R10, R22, R23, R33, R35)', () => {
  class Db {}
  class Cfg {}

  it('R10 a class whose constructor parameters are not described is refused, not constructed with undefined', () => {
    class Svc { constructor(readonly db: Db) {} }
    expect(() => new ModuleDef().make(Svc).from().type(Svc)).toThrow(/the constructor of Svc takes 1 parameters and is not described/);
  });

  it('R35 a subclass with its own constructor does not use the description of its parent', () => {
    @Reflected(Db)
    class Base { constructor(readonly db: Db) {} }
    class Derived extends Base {
      constructor(readonly cfg: Cfg, db: Db) { super(db); }
    }
    expect(() => new ModuleDef().make(Derived).from().type(Derived)).toThrow(DefinitionError);
    // described, it is wired as its own constructor is declared
    const module = new ModuleDef().make(Db).from().type(Db).make(Cfg).from().type(Cfg).make(Derived).from().type(Derived, [Cfg, Db]);
    const derived = injector.run(module, [Derived], value => value);
    expect([derived.cfg instanceof Cfg, derived.db instanceof Db]).toEqual([true, true]);
  });

  it('R33 @Reflected describes a subclass that inherits its constructor', () => {
    class Base { constructor(readonly db: Db) {} }
    @Reflected(Db)
    class Derived extends Base {}
    const module = new ModuleDef().make(Db).from().type(Db).make(Derived).from().type(Derived);
    expect(injector.run(module, [Derived], derived => derived.db)).toBeInstanceOf(Db);
  });

  it('R22 a functoid is a value: deriving one leaves the original as it was', () => {
    const base = Functoid.fromFunction([Db], db => [db]);
    const mapped = base.map(list => list.length);
    expect(Object.isFrozen(base)).toBe(true);
    expect(mapped).not.toBe(base);
    const List = DIKey.token<Db[]>('List');
    const Size = DIKey.token<number>('Size');
    const module = new ModuleDef().make(Db).from().type(Db).make(List).from().functoid(base).make(Size).from().functoid(mapped);
    const locator = injector.produce(module, [List, Size]);
    expect([locator.get(List).length, locator.get(Size)]).toEqual([1, 1]);
  });

  it('R23 a class can depend on a set, a named key and a token, checked by the compiler', () => {
    abstract class Plugin { abstract name: string; }
    class AuthPlugin extends Plugin { name = 'auth'; }
    class LoggingPlugin extends Plugin { name = 'logging'; }
    const Greeting = DIKey.token<string>('Greeting');
    @Reflected(DIKey.set(Plugin), DIKey.of(Number).named('port'), Greeting)
    class PluginManager {
      constructor(readonly plugins: ReadonlySet<Plugin>, readonly port: number, readonly greeting: string) {}
    }
    const module = new ModuleDef()
      .many(Plugin).from().type(AuthPlugin)
      .many(Plugin).from().type(LoggingPlugin)
      .make(Number).named('port').from().value(8080)
      .make(Greeting).from().value('hello')
      .make(PluginManager).from().type(PluginManager);
    const manager = injector.run(module, [PluginManager], value => value);
    expect([manager.plugins.size, manager.port, manager.greeting]).toEqual([2, 8080, 'hello']);
  });
});

describe('execution (R11, R12, R14, R15 to R17, R26)', () => {
  it('R11 the synchronous executor refuses an asynchronous provider instead of storing a promise', () => {
    class Db { connected = true; }
    const module = new ModuleDef().make(Db).from().func([], async () => new Db());
    expect(String((thrown(() => injector.produce(module, [Db])) as ProvisioningError).cause)).toMatch(/the provider of Db returned a promise/);
  });

  it('R12 a component whose value is undefined is a component', () => {
    const Maybe = DIKey.token<string | undefined>('Maybe');
    const locator = injector.produce(new ModuleDef().make(Maybe).from().value(undefined), [Maybe]);
    expect([locator.has(Maybe), locator.get(Maybe), locator.find(Maybe)]).toEqual([true, undefined, undefined]);
    expect(() => locator.get(DIKey.token<string>('Absent'))).toThrow(/Absent/);
  });

  it('R14 asynchronous production uses the components of a parent locator', async () => {
    class Config { value = 'c'; }
    class Svc { constructor(readonly config: Config) {} }
    const parent = injector.produce(new ModuleDef().make(Config).from().type(Config), [Config]);
    const child = new ModuleDef().make(Svc).from().func([Config], async config => new Svc(config));
    const locator = await Injector.inherit(parent).produceAsync(child, [Svc]);
    expect(locator.get(Svc).config).toBe(parent.get(Config));
  });

  it('R15 a resource bound in a module is released when the locator is closed', async () => {
    const log: string[] = [];
    class Conn {}
    const module = new ModuleDef()
      .make(Conn).from().lifecycle([], () => Lifecycle.make(() => new Conn(), () => { log.push('lifecycle released'); }))
      .make(Conn).named('second').from().resource([], () => new Conn(), () => { log.push('resource released'); });
    const locator = injector.produce(module, [Conn, DIKey.of(Conn).named('second')]);
    expect(locator.get(Conn)).toBeInstanceOf(Conn);
    await locator.close();
    expect(log).toEqual(['resource released', 'lifecycle released']);
  });

  it('R16 Lifecycle.map and flatMap release what they acquired', async () => {
    const released: string[] = [];
    const mapped = Lifecycle.make(() => 1, () => { released.push('mapped'); }).map(x => x + 1);
    expect(await mapped.use(value => value)).toBe(2);
    const chained = Lifecycle.make(() => 'outer', () => { released.push('outer'); })
      .flatMap(() => Lifecycle.make(() => 'inner', () => { released.push('inner'); }));
    await chained.use(() => undefined);
    expect(released).toEqual(['mapped', 'inner', 'outer']);
  });

  it('R17 a set element whose provider throws fails the production, and nothing is written to the console', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const P = DIKey.token<string>('P');
      const module = new ModuleDef().many(P).from().value('ok').many(P).from().func([], (): string => { throw new Error('boom'); });
      const error = thrown(() => injector.produce(module, [DIKey.set(P)])) as ProvisioningError;
      expect(error).toBeInstanceOf(ProvisioningError);
      expect(String(error.cause)).toBe('Error: boom');
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  it('R26 after a failure, what is running is awaited, every failure is reported and what was made is released', async () => {
    const events: string[] = [];
    const A = DIKey.token<string>('A');
    const B = DIKey.token<string>('B');
    const C = DIKey.token<string>('C');
    const gates = { a: deferred<void>(), b: deferred<void>(), c: deferred<void>() };
    const module = new ModuleDef()
      .make(A).from().func([], async (): Promise<string> => { await gates.a.promise; events.push('A fails'); throw new Error('A failed'); })
      .make(B).from().resource([], async () => { await gates.b.promise; events.push('B made'); return 'b'; }, () => { events.push('B released'); })
      .make(C).from().func([], async (): Promise<string> => { await gates.c.promise; events.push('C fails'); throw new Error('C failed'); });
    const outcome = rejection(() => injector.produceAsync(module, [A, B, C])).then(error => { events.push('rejected'); return error; });
    gates.a.resolve();
    await flush();
    expect(events).toEqual(['A fails']);
    gates.b.resolve();
    gates.c.resolve();
    const error = await outcome as ProvisioningError;
    expect(events).toEqual(['A fails', 'B made', 'C fails', 'B released', 'rejected']);
    expect(error.failures.map(failure => `${failure.key}: ${(failure.cause as Error).message}`)).toEqual(['A: A failed', 'C: C failed']);
  });
});

describe('locators, sets and factories (R13, R19, R28, R31, R47)', () => {
  class Config { value = 'c'; }
  class P { constructor(readonly n: string) {} }

  it('R13 the keys of a locator are keys, also of one that has a parent', () => {
    const parent = injector.produce(new ModuleDef().make(Config).from().type(Config), [Config]);
    expect(parent.keys().map(key => [key instanceof DIKey, key.equals(DIKey.of(Config))])).toEqual([[true, true]]);
    class Local {}
    const child = Injector.inherit(parent).produce(new ModuleDef().make(Local).from().type(Local), [Local]);
    expect(child.keys().map(String)).toEqual(['Local']);
    expect(child.get(Config)).toBe(parent.get(Config));
  });

  it('R28 there is one way to read a set, and a set of a child locator is the set that its module defines', () => {
    const parent = injector.produce(new ModuleDef().many(P).from().value(new P('parent')), [DIKey.set(P)]);
    const child = Injector.inherit(parent).produce(new ModuleDef().many(P).from().value(new P('child')), [DIKey.set(P)]);
    expect([...child.get(DIKey.set(P))].map(p => p.n)).toEqual(['child']);
    // a consumer in the child sees the same set
    const Names = DIKey.token<string[]>('Names');
    const module = new ModuleDef().many(P).from().value(new P('child')).make(Names).from().func([DIKey.set(P)], set => [...set].map(p => p.n));
    expect(Injector.inherit(parent).run(module, [Names], names => names)).toEqual(['child']);
  });

  it('R19 a factory is a bound function: what it needs is part of the plan', () => {
    class Dep {}
    class Widget { constructor(readonly size: number, readonly dep: Dep) {} }
    const WidgetFactory = DIKey.token<(size: number) => Widget>('WidgetFactory');
    const module = new ModuleDef()
      .make(Dep).from().type(Dep)
      .make(WidgetFactory).from().func([Dep], dep => (size: number) => new Widget(size, dep));
    const locator = injector.produce(module, [WidgetFactory]);
    const widget = locator.get(WidgetFactory)(42);
    expect([widget.size, widget.dep instanceof Dep, locator.keys().map(String)]).toEqual([42, true, ['Dep', 'WidgetFactory']]);
  });

  it('R31 the step of a set says what it is and names its elements', () => {
    const plan = injector.plan(new ModuleDef().many(P).from().value(new P('a')).many(P).from().value(new P('b')), [DIKey.set(P)]);
    const step = plan.steps[0]!;
    expect([step.kind, step.elements.length, step.elements.every(element => element.kind === 'element')]).toEqual(['set', 2, true]);
  });

  it('R47 a set can hold the component of a key instead of a second instance', () => {
    const module = new ModuleDef().make(P).from().value(new P('shared')).many(P).from().ref(P);
    const locator = injector.produce(module, [P, DIKey.set(P)]);
    expect([...locator.get(DIKey.set(P))][0]).toBe(locator.get(P));
  });
});
