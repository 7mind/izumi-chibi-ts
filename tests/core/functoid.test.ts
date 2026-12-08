import { describe, expect, it } from 'vitest';
import { DIKey, DefinitionError, Functoid, Injector, Lifecycle, ModuleDef, ReleaseError } from '../../src/distage/index.js';
import { rejection, thrown } from '../support/async.js';

const injector = new Injector();
class Config {
  constructor(readonly name: string) {}
}
class Service {
  constructor(readonly config: Config, readonly suffix: string) {}
}
const Suffix = DIKey.of(String).named('suffix');
const base = new ModuleDef().make(Config).from().value(new Config('c')).make(Suffix).from().value('!');
const made = <T>(functoid: Functoid<T>): T => {
  const Out = DIKey.token<T>('Out');
  return injector.produce(base.make(Out).from().functoid(functoid), [Out]).get(Out);
};

describe('a functoid', () => {
  it('is a function with the keys of its parameters', () => {
    const functoid = Functoid.fromFunction([Config, Suffix], (config, suffix) => config.name + suffix);
    expect(functoid.dependencies.map(String)).toEqual(['Config', 'String@suffix']);
    expect(made(functoid)).toBe('c!');
    expect(Object.isFrozen(functoid)).toBe(true);
  });

  it('is a constructor with the keys of its parameters', () => {
    const service = made(Functoid.fromConstructor(Service, [Config, Suffix]));
    expect(service).toBeInstanceOf(Service);
    expect([service.config.name, service.suffix]).toEqual(['c', '!']);
  });

  it('is a value', () => {
    const config = new Config('pure');
    expect(Functoid.constant(config).dependencies).toEqual([]);
    expect(made(Functoid.constant(config))).toBe(config);
  });

  it('can be mapped, also when it is asynchronous or holds a resource', async () => {
    expect(made(Functoid.fromFunction([Config], config => config.name).map(name => name.length))).toBe(1);
    const log: string[] = [];
    const resource = Functoid.resource([Config], async config => `${config.name}-resource`, value => { log.push(`release ${value}`); }).map(async value => value.toUpperCase());
    const Out = DIKey.token<string>('Out');
    const locator = await injector.produceAsync(base.make(Out).from().functoid(resource), [Out]);
    expect(locator.get(Out)).toBe('C-RESOURCE');
    await locator.close();
    // the release receives what was acquired, not what it was mapped to
    expect(log).toEqual(['release c-resource']);
  });

  it('releases what it acquired when the mapping fails', async () => {
    const log: string[] = [];
    const Out = DIKey.token<string>('Out');
    const resource = Functoid.resource([], () => 'r', value => { log.push(`release ${value}`); });
    const failing = [
      resource.map((): string => { throw new Error('mapping failed'); }),
      resource.map(async (): Promise<string> => { throw new Error('mapping failed later'); }),
    ];
    for (const functoid of failing) {
      const error = await rejection(() => injector.produceAsync(new ModuleDef().make(Out).from().functoid(functoid), [Out]));
      expect(String((error as Error).cause)).toMatch(/mapping failed/);
    }
    expect(log).toEqual(['release r', 'release r']);
    expect(() => injector.produce(new ModuleDef().make(Out).from().functoid(failing[0]!), [Out])).toThrow(/cannot produce Out/);
    expect(log).toEqual(['release r', 'release r', 'release r']);
  });

  it('can be a lifecycle', () => {
    const log: string[] = [];
    const functoid = Functoid.lifecycle([Config], config => Lifecycle.make(() => config.name, name => { log.push(`release ${name}`); }));
    const Out = DIKey.token<string>('Out');
    injector.run(base.make(Out).from().functoid(functoid), [Out], value => log.push(`use ${value}`));
    expect(log).toEqual(['use c', 'release c']);
  });

  it('refuses a function that declares more parameters than it has keys', () => {
    expect(() => Functoid.fromFunction([] as unknown as [typeof Config], (config: Config) => config)).toThrow(DefinitionError);
    expect(() => Functoid.fromFunction([Config], 7 as never)).toThrow(/expected a function, got number/);
    // fewer are fine: rest and default parameters do not count
    expect(made(Functoid.fromFunction([Config, Suffix], (...args: [Config, string]) => args.length))).toBe(2);
  });
});

describe('a lifecycle', () => {
  it('can be used on its own: acquire, use, release', async () => {
    const log: string[] = [];
    const lifecycle = Lifecycle.make(async () => { log.push('acquire'); return 2; }, async value => { log.push(`release ${value}`); });
    expect(await lifecycle.use(async n => { log.push('use'); return n * 2; })).toBe(4);
    expect(log).toEqual(['acquire', 'use', 'release 2']);
    log.length = 0;
    const boom = new Error('boom');
    expect(await rejection(() => lifecycle.use(() => { throw boom; }))).toBe(boom);
    expect(log).toEqual(['acquire', 'release 2']);
    // when the release fails as well, both errors are thrown together
    const stuck = Lifecycle.make(() => 1, () => { throw new Error('stuck'); });
    expect(((await rejection(() => stuck.use(() => { throw boom; }))) as AggregateError).errors).toEqual([boom, new Error('stuck')]);
    expect(await rejection(() => stuck.use(() => 1))).toEqual(new Error('stuck'));
    expect(await Lifecycle.pure(5).use(n => n + 1)).toBe(6);
  });

  it('can be a value without a release', () => {
    const K = DIKey.token<number>('K');
    const locator = injector.produce(new ModuleDef().make(K).from().lifecycle([], () => Lifecycle.pure(7).map(n => n + 1)), [K]);
    expect(locator.get(K)).toBe(8);
    locator.closeSync();
  });

  it('chains with one that has nothing to release, in either position', () => {
    const log: string[] = [];
    const K = DIKey.token<number>('K');
    const outerOnly = Lifecycle.make(() => 1, () => { log.push('outer'); }).flatMap(n => Lifecycle.pure(n + 1));
    const innerOnly = Lifecycle.pure(1).flatMap(n => Lifecycle.make(() => n + 1, () => { log.push('inner'); }));
    for (const lifecycle of [outerOnly, innerOnly]) {
      const locator = injector.produce(new ModuleDef().make(K).from().lifecycle([], () => lifecycle), [K]);
      expect(locator.get(K)).toBe(2);
      locator.closeSync();
    }
    expect(log).toEqual(['outer', 'inner']);
  });

  it('runs both releases of a chain when the first fails, and reports what failed', async () => {
    const K = DIKey.token<number>('K');
    const order: string[] = [];
    const chain = (inner: () => unknown, outer: () => unknown): ModuleDef =>
      new ModuleDef().make(K).from().lifecycle([], () => Lifecycle.make(() => 1, outer).flatMap(n => Lifecycle.make(() => n, inner)));
    const fail = (name: string) => (): never => { order.push(name); throw new Error(`${name} failed`); };
    const failLater = (name: string) => async (): Promise<never> => { order.push(name); throw new Error(`${name} failed`); };
    const pass = (name: string) => (): void => { order.push(name); };

    const innerFails = thrown(() => injector.produce(chain(fail('inner'), pass('outer')), [K]).closeSync()) as ReleaseError;
    expect(order).toEqual(['inner', 'outer']);
    expect(innerFails.failures.map(failure => (failure.cause as Error).message)).toEqual(['inner failed']);

    order.length = 0;
    const bothFail = thrown(() => injector.produce(chain(fail('inner'), fail('outer')), [K]).closeSync()) as ReleaseError;
    expect(order).toEqual(['inner', 'outer']);
    const cause = bothFail.failures[0]!.cause as AggregateError;
    expect(cause).toBeInstanceOf(AggregateError);
    expect(cause.errors.map((error: Error) => error.message)).toEqual(['inner failed', 'outer failed']);

    order.length = 0;
    const bothFailLater = await rejection(() => injector.produce(chain(failLater('inner'), failLater('outer')), [K]).close()) as ReleaseError;
    expect(order).toEqual(['inner', 'outer']);
    expect((bothFailLater.failures[0]!.cause as AggregateError).errors).toHaveLength(2);

    order.length = 0;
    const outerFailsLater = await rejection(() => injector.produce(chain(pass('inner'), failLater('outer')), [K]).close()) as ReleaseError;
    expect(order).toEqual(['inner', 'outer']);
    expect((outerFailsLater.failures[0]!.cause as Error).message).toBe('outer failed');
  });
});
