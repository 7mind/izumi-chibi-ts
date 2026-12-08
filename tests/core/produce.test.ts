import { describe, expect, it } from 'vitest';
import { DIKey, DistageError, Injector, Lifecycle, LocatorError, ModuleDef, ProvisioningError, ReleaseError } from '../../src/distage/index.js';
import { deferred, flush, rejection, thrown } from '../support/async.js';

const injector = new Injector();

class Config {
  constructor(readonly name: string) {}
}
class Service {
  constructor(readonly config: Config) {}
}

describe('components', () => {
  it('are made once per locator, however many need them', () => {
    let made = 0;
    const A = DIKey.token<string>('A');
    const B = DIKey.token<string>('B');
    const module = new ModuleDef()
      .make(Config).from().func([], () => new Config(`c${++made}`))
      .make(A).from().func([Config], config => config.name)
      .make(B).from().func([Config, A], (config, a) => config.name + a);
    const locator = injector.produce(module, [A, B, Config]);
    expect([locator.get(A), locator.get(B), made]).toEqual(['c1', 'c1c1', 1]);
    expect(injector.produce(module, [Config]).get(Config).name).toBe('c2');
  });

  it('are shared by an alias', () => {
    abstract class Repository {}
    class Postgres extends Repository {}
    const released: string[] = [];
    const module = new ModuleDef()
      .make(Postgres).from().resource([], () => new Postgres(), () => released.push('postgres'))
      .make(Repository).from().alias(Postgres);
    const locator = injector.produce(module, [Repository]);
    expect(locator.get(Repository)).toBe(locator.get(Postgres));
    locator.closeSync();
    expect(released).toEqual(['postgres']);
  });

  it('are changed by modifications in the order of definition', () => {
    const module = new ModuleDef()
      .modify(Config).by([], config => new Config(`${config.name}+first`))
      .make(Config).from().value(new Config('base'))
      .make(String).named('suffix').from().value('!')
      .modify(Config).by([DIKey.of(String).named('suffix')], (config, suffix) => new Config(`${config.name}+second${suffix}`))
      .make(Service).from().type(Service, [Config]);
    expect(injector.produce(module, [Service]).get(Service).config.name).toBe('base+first+second!');
  });

  it('may be undefined, null or false', () => {
    const U = DIKey.token<undefined>('U');
    const N = DIKey.token<null>('N');
    const F = DIKey.token<boolean>('F');
    const seen: unknown[] = [];
    const module = new ModuleDef()
      .make(U).from().value(undefined)
      .make(N).from().func([], () => null)
      .make(F).from().value(false)
      .make(String).from().func([U, N, F], (u, n, f) => { seen.push(u, n, f); return 'ok'; });
    const locator = injector.produce(module, [String, U]);
    expect(seen).toEqual([undefined, null, false]);
    // 0.0.7 took an undefined component for an absent one
    expect(locator.has(U)).toBe(true);
    expect(locator.get(U)).toBeUndefined();
    expect(locator.find(N)).toBeNull();
  });
});

describe('a locator', () => {
  const module = new ModuleDef().make(Config).from().value(new Config('a')).make(Service).from().type(Service, [Config]);

  it('has what the plan made, and says what it has when asked for something else', () => {
    const locator = injector.produce(module, [Service]);
    expect(locator.keys().map(String)).toEqual(['Config', 'Service']);
    expect(locator.has(Config)).toBe(true);
    expect(locator.has(String)).toBe(false);
    expect(locator.find(String)).toBeUndefined();
    expect(() => locator.get(String)).toThrow(LocatorError);
    expect(() => locator.get(DIKey.of(Config).named('x'))).toThrow(/the locator has no Config@x; it has \[Config, Service\]/);
    expect(locator.plan.roots.map(String)).toEqual(['Service']);
  });

  it('refuses to give components after it was closed', async () => {
    const locator = injector.produce(module, [Service]);
    expect(locator.closed).toBe(false);
    await locator.close();
    expect(locator.closed).toBe(true);
    expect(() => locator.get(Service)).toThrow(/the locator is closed/);
    const child = thrown(() => Injector.inherit(locator).produce(new ModuleDef(), []));
    expect(child).toBeInstanceOf(DistageError);
  });
});

describe('a plan of another injector', () => {
  it('is refused when it imports what the parent of this one does not have', async () => {
    const parent = injector.produce(new ModuleDef().make(Config).from().value(new Config('p')), [Config]);
    const plan = Injector.inherit(parent).plan(new ModuleDef().make(Service).from().type(Service, [Config]), [Service]);
    expect(plan.steps.map(step => step.kind)).toEqual(['import', 'make']);
    expect(() => injector.produce(plan)).toThrow(/the plan imports Config, which the parent locator does not have/);
    expect(String(await rejection(() => injector.produceAsync(plan)))).toMatch(/the plan imports Config/);
    expect(Injector.inherit(parent).produce(plan).get(Service).config.name).toBe('p');
  });
});

describe('resources', () => {
  const log: string[] = [];
  const A = DIKey.token<string>('A');
  const B = DIKey.token<string>('B');
  const C = DIKey.token<string>('C');
  const resources = new ModuleDef()
    .make(C).from().resource([A, B], (a, b) => { log.push('acquire C'); return a + b; }, () => { log.push('release C'); })
    .make(A).from().resource([], () => { log.push('acquire A'); return 'a'; }, value => { log.push(`release A=${value}`); })
    .make(B).from().lifecycle([A], a => Lifecycle.make(() => { log.push('acquire B'); return `${a}b`; }, () => { log.push('release B'); }));

  // 0.0.7 never registered a resource with the locator: nothing was ever released
  it('are released by the locator in the reverse order of the plan', () => {
    log.length = 0;
    const locator = injector.produce(resources, [C]);
    expect(locator.get(C)).toBe('aab');
    expect(log).toEqual(['acquire A', 'acquire B', 'acquire C']);
    locator.closeSync();
    expect(log.slice(3)).toEqual(['release C', 'release B', 'release A=a']);
  });

  it('are released once, however often the locator is closed', async () => {
    log.length = 0;
    const locator = injector.produce(resources, [C]);
    const first = locator.close();
    expect(locator.close()).toBe(first);
    await first;
    locator.closeSync();
    await locator.close();
    expect(log.filter(event => event.startsWith('release'))).toHaveLength(3);
  });

  it('are all released when a release fails, and the failures are listed', async () => {
    const order: string[] = [];
    const module = new ModuleDef()
      .make(A).from().resource([], () => 'a', () => { order.push('A'); throw new Error('A is stuck'); })
      .make(B).from().resource([A], a => a, async () => { order.push('B'); throw new Error('B is stuck'); })
      .make(C).from().resource([B], b => b, () => { order.push('C'); });
    const error = await rejection(() => injector.produce(module, [C]).close());
    expect(order).toEqual(['C', 'B', 'A']);
    expect(error).toBeInstanceOf(ReleaseError);
    expect((error as ReleaseError).failures.map(failure => `${failure.key}: ${(failure.cause as Error).message}`)).toEqual(['B: B is stuck', 'A: A is stuck']);
  });

  it('are awaited one after the other by close()', async () => {
    const order: string[] = [];
    const gate = deferred<void>();
    const module = new ModuleDef()
      .make(A).from().resource([], () => 'a', () => { order.push('A released'); })
      .make(B).from().resource([A], a => a, async () => { order.push('B releasing'); await gate.promise; order.push('B released'); });
    const closing = injector.produce(module, [B]).close();
    await flush();
    expect(order).toEqual(['B releasing']);
    gate.resolve();
    await closing;
    expect(order).toEqual(['B releasing', 'B released', 'A released']);
  });

  it('cannot be released asynchronously by closeSync, which says so', () => {
    const module = new ModuleDef().make(A).from().resource([], () => 'a', async () => undefined);
    const error = thrown(() => injector.produce(module, [A]).closeSync());
    expect(error).toBeInstanceOf(ReleaseError);
    expect(String((error as ReleaseError).failures[0]!.cause)).toMatch(/the release of A is asynchronous and was not awaited: use close\(\)/);
  });

  it('of a mapped lifecycle release the original; of a chained one, both, inner first', async () => {
    const order: string[] = [];
    const outer = Lifecycle.make(() => { order.push('acquire outer'); return 2; }, value => { order.push(`release outer ${value}`); });
    const mapped = outer.map(n => `mapped ${n * 2}`);
    const chained = outer.flatMap(n => Lifecycle.make(async () => { order.push('acquire inner'); return n + 1; }, value => { order.push(`release inner ${value}`); }));
    const M = DIKey.token<string>('Mapped');
    const N = DIKey.token<number>('Chained');
    const module = new ModuleDef().make(M).from().lifecycle([], () => mapped).make(N).from().lifecycle([], () => chained);
    const sync = injector.produce(module, [M]);
    expect(sync.get(M)).toBe('mapped 4');
    sync.closeSync();
    expect(order).toEqual(['acquire outer', 'release outer 2']);
    order.length = 0;
    const locator = await injector.produceAsync(module, [N]);
    expect(locator.get(N)).toBe(3);
    await locator.close();
    expect(order).toEqual(['acquire outer', 'acquire inner', 'release inner 3', 'release outer 2']);
  });

  it('of a lifecycle that fails half-way are released, and the failure is the original one', async () => {
    const order: string[] = [];
    const outer = Lifecycle.make(() => 1, () => { order.push('release outer'); });
    const failing = [
      outer.map((): number => { throw new Error('map failed'); }),
      outer.flatMap(() => Lifecycle.make((): number => { throw new Error('inner failed'); }, () => undefined)),
      outer.flatMap(() => Lifecycle.make(async (): Promise<number> => { throw new Error('inner failed later'); }, () => undefined)),
    ];
    const K = DIKey.token<number>('K');
    for (const lifecycle of failing) {
      const error = await rejection(() => injector.produceAsync(new ModuleDef().make(K).from().lifecycle([], () => lifecycle), [K]));
      expect(error).toBeInstanceOf(ProvisioningError);
      expect(String((error as ProvisioningError).cause)).toMatch(/failed/);
    }
    expect(order).toEqual(['release outer', 'release outer', 'release outer']);
  });
});

describe('the synchronous executor', () => {
  // 0.0.7 stored the promise as the component
  it('refuses a provider that returns a promise, and releases everything once that promise has settled', async () => {
    const log: string[] = [];
    const A = DIKey.token<string>('A');
    const B = DIKey.token<string>('B');
    const module = new ModuleDef()
      .make(A).from().resource([], () => 'a', () => { log.push('release A'); })
      .make(B).from().resource([A], async a => `${a}b`, value => { log.push(`release ${value}`); });
    const error = thrown(() => injector.produce(module, [B]));
    expect(error).toBeInstanceOf(ProvisioningError);
    const failure = (error as ProvisioningError).failures[0]!;
    expect(String(failure.key)).toBe('B');
    expect(failure.binding).toBe(module.bindings[1]);
    expect(String(failure.cause)).toMatch(/the provider of B returned a promise: use produceAsync or runAsync/);
    // the provider is still running and may be using A
    expect(log).toEqual([]);
    await flush();
    expect(log).toEqual(['release ab', 'release A']);
  });

  it('reports the key, the binding and the cause of a failure', () => {
    const boom = new Error('boom');
    const module = new ModuleDef().make(Config).from().func([], (): Config => { throw boom; }).make(Service).from().type(Service, [Config]);
    const error = thrown(() => injector.produce(module, [Service])) as ProvisioningError;
    expect(error).toBeInstanceOf(ProvisioningError);
    expect(error.cause).toBe(boom);
    expect(error.failures).toEqual([{ key: DIKey.of(Config), binding: module.bindings[0], cause: boom }]);
    expect(error.cleanup).toEqual([]);
    expect(error.message.replace(/\(at [^)]*\)/g, '(at …)')).toBe('distage: cannot produce Config:\n  - Config <- make Config <- function (at …): Error: boom');
  });

  it('reports releases that fail while it cleans up', () => {
    const A = DIKey.token<string>('A');
    const B = DIKey.token<string>('B');
    const module = new ModuleDef()
      .make(A).from().resource([], () => 'a', () => { throw new Error('A is stuck'); })
      .make(B).from().func([A], (): string => { throw new Error('B failed'); });
    const error = thrown(() => injector.produce(module, [B])) as ProvisioningError;
    expect(error.failures.map(failure => String(failure.key))).toEqual(['B']);
    expect(error.cleanup.map(failure => `${failure.key}: ${(failure.cause as Error).message}`)).toEqual(['A: A is stuck']);
    expect(error.message).toContain('while releasing A: Error: A is stuck');
  });
});

describe('the asynchronous executor', () => {
  const A = DIKey.token<string>('A');
  const B = DIKey.token<string>('B');
  const C = DIKey.token<string>('C');
  const D = DIKey.token<string>('D');

  it('awaits providers, modifications and lifecycles', async () => {
    const module = new ModuleDef()
      .make(A).from().func([], async () => 'a')
      .modify(A).by([], async a => `${a}!`)
      .make(B).from().lifecycle([A], async a => Lifecycle.make(async () => `${a}b`, async () => undefined))
      .many(String).from().func([B], async b => `${b}1`)
      .many(String).from().value('2');
    const locator = await injector.produceAsync(module, [DIKey.set(String)]);
    expect([...locator.get(DIKey.set(String))]).toEqual(['a!b1', '2']);
    await locator.close();
  });

  // 0.0.7 asserted this with elapsed time; here the order of events shows it
  it('runs components that do not depend on each other at once', async () => {
    const log: string[] = [];
    const gates = { A: deferred<string>(), B: deferred<string>() };
    const module = new ModuleDef()
      .make(A).from().func([], () => { log.push('start A'); return gates.A.promise; })
      .make(B).from().func([], () => { log.push('start B'); return gates.B.promise; })
      .make(C).from().func([A, B], (a, b) => { log.push('start C'); return a + b; })
      .make(D).from().func([B], b => { log.push('start D'); return b; });
    const producing = injector.produceAsync(module, [C, D]);
    await flush();
    expect(log).toEqual(['start A', 'start B']);
    gates.B.resolve('b');
    await flush();
    expect(log).toEqual(['start A', 'start B', 'start D']);
    gates.A.resolve('a');
    const locator = await producing;
    expect(log).toEqual(['start A', 'start B', 'start D', 'start C']);
    expect(locator.get(C)).toBe('ab');
  });

  it('makes the elements of a set at once and keeps their order', async () => {
    const log: string[] = [];
    const gates = [deferred<string>(), deferred<string>()];
    const module = new ModuleDef()
      .many(String).from().func([], () => { log.push('start 0'); return gates[0]!.promise; })
      .many(String).from().func([], () => { log.push('start 1'); return gates[1]!.promise; });
    const producing = injector.produceAsync(module, [DIKey.set(String)]);
    await flush();
    expect(log).toEqual(['start 0', 'start 1']);
    gates[1]!.resolve('second');
    gates[0]!.resolve('first');
    expect([...(await producing).get(DIKey.set(String))]).toEqual(['first', 'second']);
  });

  // 0.0.7 reported the first failure and left the rest running: their results were dropped
  it('after a failure starts nothing new, waits for what runs, releases it and reports every failure', async () => {
    const log: string[] = [];
    const gate = deferred<string>();
    const module = new ModuleDef()
      .make(A).from().func([], async (): Promise<string> => { log.push('start A'); throw new Error('A failed'); })
      .make(B).from().resource([], () => { log.push('start B'); return gate.promise; }, value => { log.push(`release ${value}`); })
      .make(C).from().func([B], b => { log.push('start C'); return b; })
      .make(D).from().func([A, C], (a, c) => a + c);
    let settled = false;
    const producing = injector.produceAsync(module, [D]).finally(() => { settled = true; });
    producing.catch(() => undefined);
    await flush();
    expect(log).toEqual(['start A', 'start B']);
    expect(settled).toBe(false);
    gate.resolve('b');
    const error = await rejection(() => producing) as ProvisioningError;
    expect(error).toBeInstanceOf(ProvisioningError);
    expect(log).toEqual(['start A', 'start B', 'release b']);
    expect(error.failures.map(failure => `${failure.key}: ${(failure.cause as Error).message}`)).toEqual(['A: A failed']);
  });

  it('reports the failures of several components in the order of the plan', async () => {
    const gate = deferred<string>();
    const module = new ModuleDef()
      .make(A).from().func([], () => gate.promise)
      .make(B).from().func([], async (): Promise<string> => { throw new Error('B failed'); })
      .many(String).from().func([], async (): Promise<string> => { throw new Error('first element failed'); })
      .many(String).from().func([], (): string => { throw new Error('second element failed'); })
      .make(C).from().func([A, B, DIKey.set(String)], a => a);
    const producing = injector.produceAsync(module, [C]);
    producing.catch(() => undefined);
    await flush();
    gate.reject(new Error('A failed'));
    const error = await rejection(() => producing) as ProvisioningError;
    expect(error.failures.map(failure => `${failure.key}: ${(failure.cause as Error).message}`)).toEqual([
      'A: A failed',
      'B: B failed',
      'Set<String>: first element failed',
      'Set<String>: second element failed',
    ]);
    expect(error.cause).toBe(error.failures[0]!.cause);
  });

  it('runs a plan without asynchronous providers as well', async () => {
    const module = new ModuleDef().make(Config).from().value(new Config('a')).make(Service).from().type(Service, [Config]);
    expect((await injector.produceAsync(module, [Service])).get(Service).config.name).toBe('a');
    expect((await injector.produceAsync(injector.plan(module, []))).keys()).toEqual([]);
  });
});

describe('a failure at every provider call', () => {
  // One graph with resources of every kind. A run makes one of its provider calls fail; whatever
  // was acquired before must be released exactly once, in the reverse order of the plan.
  const calls = ['R1', 'V', 'R2', 'e1', 'e2', 'M', 'M.modify', 'T'] as const;
  type Call = (typeof calls)[number];
  const R1 = DIKey.token<string>('R1');
  const V = DIKey.token<string>('V');
  const R2 = DIKey.token<string>('R2');
  const E = DIKey.token<string>('E');
  const M = DIKey.token<string>('M');
  const T = DIKey.token<string>('T');
  // the resources in the order of the plan: by step, then by call within the step
  const planOrder = ['R1', 'R2', 'e1', 'M'];

  function graph(log: string[], failAt: Call | undefined, asynchronous: boolean): ModuleDef {
    const call = <R>(name: Call, value: R): R | Promise<R> => {
      const run = (): R => {
        if (name === failAt) {
          throw new Error(`${name} failed`);
        }
        log.push(`acquire ${name}`);
        return value;
      };
      return asynchronous ? Promise.resolve().then(run) : run();
    };
    const release = (name: string) => (): void | Promise<void> => {
      log.push(`release ${name}`);
      return asynchronous ? Promise.resolve() : undefined;
    };
    return new ModuleDef()
      .make(T).from().func([M], m => call('T', `t(${m})`))
      .make(M).from().lifecycle([R2, DIKey.set(E)], (r2, set) => Lifecycle.make(() => call('M', `m(${r2},${[...set].join('+')})`), release('M')))
      .modify(M).by([V], (m, v) => call('M.modify', `${m}*${v}`))
      .many(E).from().resource([R1], r1 => call('e1', `e1(${r1})`), release('e1'))
      .many(E).from().func([V], v => call('e2', `e2(${v})`))
      .many(E).from().ref(R2)
      .make(R2).from().resource([R1, V], (r1, v) => call('R2', `r2(${r1},${v})`), release('R2'))
      .make(V).from().func([], () => call('V', 'v'))
      .make(R1).from().resource([], () => call('R1', 'r1'), release('R1'));
  }

  function check(log: string[], failAt: Call | undefined): void {
    const acquired = log.filter(event => event.startsWith('acquire ')).map(event => event.slice('acquire '.length));
    const released = log.filter(event => event.startsWith('release ')).map(event => event.slice('release '.length));
    const expected = planOrder.filter(name => acquired.includes(name)).reverse();
    expect({ failAt, released }).toEqual({ failAt, released: expected });
    // nothing is released before the last acquisition
    expect(log.findIndex(event => event.startsWith('release '))).toBeGreaterThanOrEqual(acquired.length === log.length ? -1 : acquired.length);
  }

  it('has the plan that the checks assume', () => {
    expect(injector.plan(graph([], undefined, false), [T]).keys().map(String)).toEqual(['V', 'R1', 'R2', 'Set<E>', 'M', 'T']);
  });

  it.each([undefined, ...calls])('synchronously: %s', failAt => {
    const log: string[] = [];
    const module = graph(log, failAt, false);
    if (failAt === undefined) {
      const locator = injector.produce(module, [T]);
      expect(locator.get(T)).toBe('t(m(r2(r1,v),e1(r1)+e2(v)+r2(r1,v))*v)');
      locator.closeSync();
    } else {
      const error = thrown(() => injector.produce(module, [T])) as ProvisioningError;
      expect(error).toBeInstanceOf(ProvisioningError);
      expect(error.failures.map(failure => (failure.cause as Error).message)).toEqual([`${failAt} failed`]);
      expect(error.cleanup).toEqual([]);
    }
    check(log, failAt);
  });

  it.each([undefined, ...calls])('asynchronously: %s', async failAt => {
    const log: string[] = [];
    const module = graph(log, failAt, true);
    if (failAt === undefined) {
      const locator = await injector.produceAsync(module, [T]);
      expect(locator.get(T)).toBe('t(m(r2(r1,v),e1(r1)+e2(v)+r2(r1,v))*v)');
      await locator.close();
    } else {
      const error = await rejection(() => injector.produceAsync(module, [T])) as ProvisioningError;
      expect(error).toBeInstanceOf(ProvisioningError);
      expect(error.failures.map(failure => (failure.cause as Error).message)).toEqual([`${failAt} failed`]);
      expect(error.cleanup).toEqual([]);
    }
    check(log, failAt);
  });

  it.each(calls)('asynchronously, with a release that fails as well: %s', async failAt => {
    const log: string[] = [];
    const module = graph(log, failAt, true).make(String).from().resource([], () => 's', async () => { throw new Error('stuck'); });
    const error = await rejection(() => injector.produceAsync(module, [T, String])) as ProvisioningError;
    expect(error.cleanup.map(failure => `${failure.key}: ${(failure.cause as Error).message}`)).toEqual(['String: stuck']);
    check(log, failAt);
  });
});

describe('run', () => {
  const log: string[] = [];
  const module = new ModuleDef()
    .make(Config).from().resource([], () => new Config('a'), () => { log.push('release Config'); })
    .make(Service).from().type(Service, [Config]);

  it('produces, calls the function and releases, whatever the function does', () => {
    log.length = 0;
    expect(injector.run(module, [Service, Config], (service, config) => { log.push('use'); return service.config === config; })).toBe(true);
    expect(log).toEqual(['use', 'release Config']);
    log.length = 0;
    const boom = new Error('boom');
    expect(thrown(() => injector.run(module, [Service], () => { throw boom; }))).toBe(boom);
    expect(log).toEqual(['release Config']);
  });

  it('refuses a function that returns a promise, and releases its components only when that promise has settled', async () => {
    log.length = 0;
    const error = thrown(() => injector.run(module, [Service], async () => 1));
    expect(error).toBeInstanceOf(DistageError);
    expect(String(error)).toMatch(/the function returned a promise: use runAsync/);
    expect(log).toEqual([]);
    await flush();
    expect(log).toEqual(['release Config']);
  });

  it('awaits the function and the releases in runAsync', async () => {
    log.length = 0;
    const gate = deferred<string>();
    const running = injector.runAsync(module, [Service], async service => { log.push('use'); return `${service.config.name}${await gate.promise}`; });
    await flush();
    expect(log).toEqual(['use']);
    gate.resolve('!');
    expect(await running).toBe('a!');
    expect(log).toEqual(['use', 'release Config']);
    const boom = new Error('boom');
    expect(await rejection(() => injector.runAsync(module, [Service], async () => { throw boom; }))).toBe(boom);
  });

  it('reports a failing release, with the failure of the function as its cause', async () => {
    const stuck = new ModuleDef().make(Config).from().resource([], () => new Config('a'), () => { throw new Error('stuck'); });
    const boom = new Error('boom');
    for (const error of [thrown(() => injector.run(stuck, [Config], () => { throw boom; })), await rejection(() => injector.runAsync(stuck, [Config], () => { throw boom; }))]) {
      expect(error).toBeInstanceOf(ReleaseError);
      expect((error as ReleaseError).cause).toBe(boom);
      expect((error as ReleaseError).failures.map(failure => String(failure.key))).toEqual(['Config']);
    }
    expect(thrown(() => injector.run(stuck, [Config], () => 1))).toBeInstanceOf(ReleaseError);
    expect(await rejection(() => injector.runAsync(stuck, [Config], () => 1))).toBeInstanceOf(ReleaseError);
  });
});
