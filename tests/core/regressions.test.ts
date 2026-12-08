/**
 * Defects that an independent review of the core found on 8 December 2026, each with the input
 * that showed it. Every test failed before its correction.
 */
import { describe, expect, it } from 'vitest';
import { Activation, Axis, DIKey, DefinitionError, DistageError, Functoid, Injector, Lifecycle, Marker, ModuleDef, PendingRelease, PlanningError, ProvisioningError, Reflected, ReleaseError } from '../../src/distage/index.js';
import { parseFrame } from '../../src/distage/model/origin.js';
import { definitions } from '../fixtures/(group)/definitions.js';
import { deferred, flush, rejection, thrown } from '../support/async.js';

const injector = new Injector();
const Mode = Axis.of('mode', ['live', 'test']);

describe('a component that is a promise, or has a method called then', () => {
  // produceAsync awaited the component itself: the two executors gave different components
  it('is the same component under both executors', async () => {
    const Ready = DIKey.token<Promise<number>>('Ready');
    const promise = Promise.resolve(42);
    let executed = 0;
    class Query {
      then(resolve: (rows: string[]) => void): void {
        executed++;
        resolve(['row']);
      }
    }
    const module = new ModuleDef()
      .make(Ready).from().value(promise)
      .make(Query).from().type(Query)
      .many(Query).from().ref(Query)
      .many(Query).from().type(Query);
    const sync = injector.produce(module, [Ready, Query, DIKey.set(Query)]);
    const async_ = await injector.produceAsync(module, [Ready, Query, DIKey.set(Query)]);
    for (const locator of [sync, async_]) {
      expect(locator.get(Ready)).toBe(promise);
      expect(locator.get(Query)).toBeInstanceOf(Query);
      expect([...locator.get(DIKey.set(Query))].every(query => query instanceof Query)).toBe(true);
    }
    expect(executed).toBe(0);
    // what a function provider returns is awaited as `await` would: a promise, and anything with a `then`
    const awaited = await injector.produceAsync(new ModuleDef().make(Number).from().func([], async () => 7), [Number]);
    expect(awaited.get(Number)).toBe(7);
    const Rows = DIKey.token<unknown>('Rows');
    const returned = new ModuleDef().make(Rows).from().func([], () => new Query());
    expect((await injector.produceAsync(returned, [Rows])).get(Rows)).toEqual(['row']);
    expect(() => injector.produce(returned, [Rows])).toThrow(/the provider of Rows returned a promise/);
    await flush();
  });
});

describe('verification of a module that serves several subcontexts', () => {
  const Transport = Axis.of('transport', ['http', 'grpc']);
  const Codec = DIKey.token<string>('Codec');
  const Server = DIKey.token<string>('Server');
  const Client = DIKey.token<string>('Client');
  // one module, bound into two subcontexts: every binding is in the problem twice
  const shared = new ModuleDef()
    .make(Codec).tagged(Transport, 'http').from().value('json')
    .make(Codec).tagged(Transport, 'grpc').from().value('protobuf');
  const serverModule = shared.make(Server).from().func([Codec], codec => `server ${codec}`);
  // the client is bound for http only, so its scope never selects the grpc codec
  const clientModule = shared.make(Client).tagged(Transport, 'http').from().func([Codec], codec => `client ${codec}`);

  // a binding counted as unused when one of the subcontexts did not select it
  it('does not call a binding unused that one of them selects', () => {
    const app = new ModuleDef()
      .makeSubcontext(Server).from().module(serverModule)
      .makeSubcontext(Client).tagged(Transport, 'http').from().module(clientModule);
    const roots = [DIKey.subcontext(Server), DIKey.subcontext(Client)];
    const result = injector.verify(app, roots, { exclude: [Activation.of(Transport.is('grpc'))] });
    expect(result.issues).toEqual([]);
    const all = injector.verify(new ModuleDef().makeSubcontext(Server).from().module(serverModule).makeSubcontext(Client).from().module(clientModule.make(Client).tagged(Transport, 'grpc').from().value('none')), roots);
    expect(all.unused).toEqual([]);
    expect(all.ok).toBe(true);
  });

  it('lists a binding that none of them selects once, and not the candidates of a conflict', () => {
    const Extra = DIKey.token<string>('Extra');
    const inner = new ModuleDef()
      .make(Extra).from().value('default')
      .make(Extra).tagged(Mode, 'live').from().value('live')
      .make(Extra).tagged(Mode, 'test').from().value('test')
      .make(Server).from().func([Extra], extra => extra);
    const twice = new ModuleDef()
      .makeSubcontext(Server).from().module(inner)
      .makeSubcontext(Client).from().module(inner.make(Client).from().func([Extra], extra => extra));
    const result = injector.verify(twice, [DIKey.subcontext(Server), DIKey.subcontext(Client)]);
    expect(result.unused).toEqual([inner.bindings[0]]);
    const conflict = new ModuleDef().make(Extra).from().value('a').make(Extra).from().value('b');
    const conflicting = injector.verify(conflict, [Extra]);
    expect(conflicting.issues.map(found => found.issue.kind)).toEqual(['conflicting-bindings']);
    expect(conflicting.unused).toEqual([]);
  });

  // the same defect was listed once per subcontext that the module serves
  it('reports a defect of the shared module once', () => {
    const Extra = DIKey.token<string>('Extra');
    const inner = new ModuleDef()
      .make(Extra).from().value('a')
      .make(Extra).from().value('b')
      .make(Server).from().func([Extra], extra => extra);
    const alternatives = new ModuleDef()
      .makeSubcontext(Server).tagged(Mode, 'live').from().module(inner)
      .makeSubcontext(Server).tagged(Mode, 'test').from().module(inner);
    const result = injector.verify(alternatives, [DIKey.subcontext(Server)]);
    expect(result.issues.map(found => [found.issue.kind, String(found.issue.key), found.regions])).toEqual([['conflicting-bindings', 'Extra', 2]]);
    expect(result.unused).toEqual([]);
  });

  it('needs roots', () => {
    expect(() => injector.verify(shared, [])).toThrow(DefinitionError);
    expect(() => injector.verify(shared, [])).toThrow(/verification needs at least one root/);
  });
});

describe('a lifecycle that fails after it acquired something', () => {
  const K = DIKey.token<number>('K');
  const boom = new Error('cannot map');

  // the synchronous executor took the pending release for an asynchronous provider
  it('fails with its own error under the synchronous executor, also when the release is asynchronous', async () => {
    const order: string[] = [];
    const lifecycle = Lifecycle.make(() => 1, async () => { order.push('released'); }).map((): number => { throw boom; });
    const error = thrown(() => injector.produce(new ModuleDef().make(K).from().lifecycle([], () => lifecycle), [K])) as ProvisioningError;
    expect(error).toBeInstanceOf(ProvisioningError);
    expect(error.cause).toBe(boom);
    expect(error.failures.map(failure => failure.cause)).toEqual([boom]);
    expect(error.cleanup.map(failure => String(failure.cause))).toEqual([expect.stringMatching(/the release of K is asynchronous and was not awaited/)]);
    await flush();
    expect(order).toEqual(['released']);
    // the asynchronous executor waits for that release and reports the same error
    const later = await rejection(() => injector.produceAsync(new ModuleDef().make(K).from().lifecycle([], () => lifecycle), [K])) as ProvisioningError;
    expect(later.cause).toBe(boom);
    expect(later.cleanup).toEqual([]);
    expect(order).toEqual(['released', 'released']);
  });

  // the failure of the release was dropped
  it('reports the release that failed as well', async () => {
    const stuck = new Error('3 connections still open');
    const outer = Lifecycle.make(() => 1, () => { throw stuck; });
    const outerLater = Lifecycle.make(() => 1, async () => { throw stuck; });
    const cases = [
      outer.map((): number => { throw boom; }),
      outer.flatMap(() => Lifecycle.make((): number => { throw boom; }, () => undefined)),
      outerLater.map((): number => { throw boom; }),
      outerLater.flatMap(() => Lifecycle.make(async (): Promise<number> => { throw boom; }, () => undefined)),
      Lifecycle.make(() => 1, () => undefined).flatMap(() => outer).map((): number => { throw boom; }),
    ];
    for (const lifecycle of cases) {
      const error = await rejection(() => injector.produceAsync(new ModuleDef().make(K).from().lifecycle([], () => lifecycle), [K])) as ProvisioningError;
      const cause = error.cause as AggregateError;
      expect(cause).toBeInstanceOf(AggregateError);
      expect(cause.errors).toEqual([boom, stuck]);
      expect(error.message).toContain('cannot map');
      expect(error.message).toContain('3 connections still open');
    }
    const mapped = Functoid.resource([], () => 1, () => { throw stuck; }).map((): number => { throw boom; });
    const error = thrown(() => injector.produce(new ModuleDef().make(K).from().functoid(mapped), [K])) as ProvisioningError;
    expect((error.cause as AggregateError).errors).toEqual([boom, stuck]);
    // `use` reports both in the same way
    expect(((await rejection(() => outer.use(() => { throw boom; }))) as AggregateError).errors).toEqual([boom, stuck]);
  });
});

describe('a failure that has no string form', () => {
  const unprintable = Object.create(null) as unknown;
  const A = DIKey.token<string>('A');
  const B = DIKey.token<string>('B');

  // the constructor of the error threw, and produceAsync never settled
  it('is reported by both executors and by both ways of closing', async () => {
    const released: string[] = [];
    const module = new ModuleDef()
      .make(A).from().resource([], () => 'a', () => { released.push('A'); })
      .make(B).from().func([A], (): string => { throw unprintable; });
    const sync = thrown(() => injector.produce(module, [B])) as ProvisioningError;
    expect(sync).toBeInstanceOf(ProvisioningError);
    expect(sync.cause).toBe(unprintable);
    const later = await rejection(() => injector.produceAsync(module, [B])) as ProvisioningError;
    expect(later).toBeInstanceOf(ProvisioningError);
    expect(later.failures[0]!.cause).toBe(unprintable);
    expect(released).toEqual(['A', 'A']);
    const stuck = new ModuleDef().make(A).from().resource([], () => 'a', () => { throw unprintable; });
    expect(thrown(() => injector.produce(stuck, [A]).closeSync())).toBeInstanceOf(ReleaseError);
    expect(await rejection(() => injector.produce(stuck, [A]).close())).toBeInstanceOf(ReleaseError);
    expect(sync.message).toContain('[object Object]');
  });
});

describe('the synchronous executor and a provider that returns a promise', () => {
  // it released the dependencies at once, while the provider was still using them
  it('releases what was acquired only after that provider has settled', async () => {
    const log: string[] = [];
    const gate = deferred<void>();
    const Pool = DIKey.token<string>('Pool');
    const Users = DIKey.token<string>('Users');
    const module = new ModuleDef()
      .make(Pool).from().resource([], () => { log.push('pool opened'); return 'pool'; }, () => { log.push('pool closed'); })
      .make(Users).from().resource([Pool], async pool => { log.push('migration started'); await gate.promise; log.push(`migration finished on ${pool}`); return 'users'; }, () => { log.push('users released'); });
    const error = thrown(() => injector.produce(module, [Users])) as ProvisioningError;
    expect(String(error.cause)).toMatch(/the provider of Users returned a promise: use produceAsync or runAsync/);
    expect(error.message).toMatch(/is released when that promise settles/);
    await flush();
    expect(log).toEqual(['pool opened', 'migration started']);
    gate.resolve();
    await flush();
    expect(log).toEqual(['pool opened', 'migration started', 'migration finished on pool', 'users released', 'pool closed']);
  });

  it('releases what was acquired when that provider fails later', async () => {
    const log: string[] = [];
    const Pool = DIKey.token<string>('Pool');
    const Users = DIKey.token<string>('Users');
    const module = new ModuleDef()
      .make(Pool).from().resource([], () => 'pool', () => { log.push('pool closed'); })
      .make(Users).from().func([Pool], async (): Promise<string> => { throw new Error('later'); });
    expect(() => injector.produce(module, [Users])).toThrow(ProvisioningError);
    expect(log).toEqual([]);
    await flush();
    expect(log).toEqual(['pool closed']);
  });
});

describe('the position of a definition', () => {
  // a path with a parenthesis was skipped, and the position of the next frame was taken
  it('is found in a file whose path has parentheses', () => {
    expect(definitions.bindings[0]!.origin!.file).toMatch(/tests\/fixtures\/\(group\)\/definitions\.ts$/);
    expect(definitions.bindings[0]!.origin!.line).toBe(5);
  });

  it.each([
    ['    at fn (/app/(admin)/modules.ts:7:3)', { file: '/app/(admin)/modules.ts', line: 7, column: 3 }],
    ['    at file:///debug/(group)/modules.mjs:7:16', { file: 'file:///debug/(group)/modules.mjs', line: 7, column: 16 }],
    ['    at new Foo (C:\\Program Files (x86)\\app.js:10:5)', { file: 'C:\\Program Files (x86)\\app.js', line: 10, column: 5 }],
    ['    at async Loader.load (node:internal/modules/esm/loader:1:2)', { file: 'node:internal/modules/esm/loader', line: 1, column: 2 }],
    ['    at /plain/path.js:1:2', { file: '/plain/path.js', line: 1, column: 2 }],
    ['    at async Promise.all (index 0)', undefined],
    ['Error', undefined],
    ['    at <anonymous>', undefined],
  ])('reads the frame %j', (frame, origin) => {
    expect(parseFrame(frame)).toEqual(origin);
  });

  it('is unknown, not a crash, when the engine gives a stack that is not text', () => {
    const errors = Error as unknown as { prepareStackTrace?: unknown };
    const before = errors.prepareStackTrace;
    errors.prepareStackTrace = (_: unknown, frames: unknown) => frames;
    try {
      expect(new ModuleDef().make(String).from().value('x').bindings[0]!.origin).toBeUndefined();
    } finally {
      errors.prepareStackTrace = before;
    }
  });
});

describe('values that are immutable', () => {
  it('include the empty activation, providers, and the markers of each binding', () => {
    expect(Object.isFrozen(Activation.empty.points)).toBe(true);
    const module = new ModuleDef().make(String).from().value('x').make(Number).from().func([String], text => text.length);
    const [first, second] = module.bindings;
    expect(Object.isFrozen(first!.provider)).toBe(true);
    expect(Object.isFrozen(second!.provider!.dependencies)).toBe(true);
    // what a binding gives of its markers and of its position cannot be used to change it
    const marker = new Marker<number>('n');
    (first!.markers as Map<Marker<unknown>, unknown>).set(marker, 1);
    expect([first!.marker(marker), first!.markers.size, second!.markers.size]).toEqual([undefined, 0, 0]);
    expect(Object.isFrozen(first!.origin)).toBe(true);
  });
});

describe('the description of a constructor', () => {
  // the message said that the parent takes parameters when it only was described
  it('of a parent without parameters does not stop a subclass from being bound', () => {
    @Reflected()
    class Base {}
    class Derived extends Base {}
    expect(injector.produce(new ModuleDef().make(Derived).from().type(Derived), [Derived]).get(Derived)).toBeInstanceOf(Derived);
  });
});

describe('a subcontext', () => {
  class Request {
    constructor(readonly id: number) {}
  }

  // the binding won silently and the value given with provide was ignored
  it('refuses a module that binds one of its local dependencies', () => {
    const inner = new ModuleDef().make(Request).tagged(Mode, 'test').from().value(new Request(-1)).make(Number).from().func([Request], request => request.id);
    const define = (): ModuleDef => new ModuleDef().makeSubcontext(Number).localDependency(Request).from().module(inner);
    expect(define).toThrow(DefinitionError);
    expect(define).toThrow(/Subcontext<Number>: the local dependency Request is also bound by the module of the subcontext/);
  });

  // the key that closes the circle was named twice
  it('names every key of a cycle through it once', () => {
    const Server = DIKey.token<string>('Server');
    const Handler = DIKey.token<string>('Handler');
    const module = new ModuleDef()
      .make(Server).from().func([DIKey.subcontext(Handler)], () => 'server')
      .makeSubcontext(Handler).from().module(new ModuleDef().make(Handler).from().func([Server], server => server));
    const error = thrown(() => injector.plan(module, [Server])) as PlanningError;
    expect(error.issues.map(issue => issue.cycle.map(String))).toEqual([['Server', 'Subcontext<Handler>', 'Handler']]);
    expect(error.message).toContain('dependency cycle: Server -> Subcontext<Handler> -> Handler -> Server\n');
  });
});

describe('a locator that is being closed', () => {
  // closeSync returned normally while the releases of close() were still running
  it('says so when it is closed synchronously meanwhile', async () => {
    const gate = deferred<void>();
    const A = DIKey.token<string>('A');
    const locator = injector.produce(new ModuleDef().make(A).from().resource([], () => 'a', () => gate.promise), [A]);
    const closing = locator.close();
    expect(() => locator.closeSync()).toThrow(DistageError);
    expect(() => locator.closeSync()).toThrow(/is being closed asynchronously: await close\(\)/);
    gate.resolve();
    await closing;
    expect(() => locator.closeSync()).not.toThrow();
  });
});

describe('a plan under a partial activation', () => {
  it('says which bindings were the only candidates while one of their axes was open', () => {
    const Config = DIKey.token<string>('Config');
    const module = new ModuleDef().make(Config).tagged(Mode, 'test').from().value('test').make(String).from().func([Config], config => config);
    const open = injector.plan(module, [String]);
    expect(open.steps.map(step => [String(step.key), step.undetermined])).toEqual([['Config', true], ['String', false]]);
    expect(open.toString()).toContain('1. Config := value [mode:test] (the only candidate; mode has no choice)');
    const set = injector.plan(module, [String], { activation: Activation.of(Mode.is('test')) });
    expect(set.steps.map(step => step.undetermined)).toEqual([false, false]);
  });
});

describe('something that can be awaited without being a promise', () => {
  /** Awaitable as `await` understands it: `then` calls back later and returns nothing. */
  class Later<T> {
    constructor(private readonly value: T, private readonly log: string[], private readonly name: string) {}
    then(resolve: (value: T) => void): void {
      setImmediate(() => {
        this.log.push(this.name);
        resolve(this.value);
      });
    }
  }
  const K = DIKey.token<unknown>('K');

  // `then` was called on it directly, and what `then` returned was taken for a promise
  it('is awaited when a mapping function returns it, and the resource is released', async () => {
    const log: string[] = [];
    const mapped = Functoid.resource([], () => 'connection', value => { log.push(`released ${value}`); }).map(connection => new Later(`rows of ${connection}`, log, 'mapped'));
    const module = new ModuleDef().make(K).from().functoid(mapped);
    const locator = await injector.produceAsync(module, [K]);
    expect(locator.get(K)).toBe('rows of connection');
    await locator.close();
    expect(log).toEqual(['mapped', 'released connection']);
    // the synchronous executor refuses it like any promise, and releases when it has settled
    log.length = 0;
    expect(() => injector.produce(module, [K])).toThrow(/the provider of K returned a promise/);
    expect(log).toEqual([]);
    await flush();
    await flush();
    expect(log).toEqual(['mapped', 'released connection']);
  });

  it('is refused as the result of the function of run, and the components are released when it has settled', async () => {
    const log: string[] = [];
    const module = new ModuleDef().make(K).from().resource([], () => 'pool', () => { log.push('pool closed'); });
    const error = thrown(() => injector.run(module, [K], () => new Later(1, log, 'result')));
    expect(error).toBeInstanceOf(DistageError);
    expect(String(error)).toMatch(/the function returned a promise: use runAsync/);
    expect(log).toEqual([]);
    await flush();
    await flush();
    expect(log).toEqual(['result', 'pool closed']);
  });

  it('is awaited as a release: of a chain, the inner one before the outer one', async () => {
    const log: string[] = [];
    const chain = Lifecycle.make(() => 1, () => { log.push('outer released'); })
      .flatMap(n => Lifecycle.make(() => n + 1, () => new Later(undefined, log, 'inner released')));
    const locator = injector.produce(new ModuleDef().make(K).from().lifecycle([], () => chain), [K]);
    await locator.close();
    expect(log).toEqual(['inner released', 'outer released']);
    // and closeSync says that it could not wait
    const again = injector.produce(new ModuleDef().make(K).from().resource([], () => 1, () => new Later(undefined, log, 'late')), [K]);
    const error = thrown(() => again.closeSync()) as ReleaseError;
    expect(String(error.failures[0]!.cause)).toMatch(/is asynchronous and was not awaited/);
    await flush();
  });
});

describe('the function of run that returns a promise', () => {
  // the components were released at once, under the function that was still running
  it('fails the call at once and keeps its components until the promise has settled', async () => {
    const log: string[] = [];
    interface Pool { query(sql: string): void }
    const Pool = DIKey.token<Pool>('Pool');
    let open = true;
    const module = new ModuleDef().make(Pool).from().resource(
      [],
      (): Pool => ({ query: sql => { log.push(open ? `query ${sql}` : `query ${sql} ON A CLOSED POOL`); } }),
      () => { open = false; log.push('pool closed'); },
    );
    for (const outcome of ['fulfilled', 'rejected']) {
      open = true;
      log.length = 0;
      const work = deferred<void>();
      const error = thrown(() => injector.run(module, [Pool], async pool => {
        await work.promise;
        pool.query('select 1');
        if (outcome === 'rejected') {
          throw new Error('late failure');
        }
      }));
      expect(String(error)).toBe('DistageError: distage: the function returned a promise: use runAsync; its components are released when that promise settles');
      expect(log).toEqual([]);
      work.resolve();
      await flush();
      expect(log).toEqual(['query select 1', 'pool closed']);
    }
  });
});

describe('a failure whose cleanup fails more than once', () => {
  // two failing releases gave an error inside an error when they were synchronous
  it('lists the failure and the failures of the releases side by side', async () => {
    const K = DIKey.token<number>('K');
    const boom = new Error('cannot map');
    const first = new Error('inner is stuck');
    const second = new Error('outer is stuck');
    const chains = [
      Lifecycle.make(() => 1, () => { throw second; }).flatMap(() => Lifecycle.make(() => 2, () => { throw first; }).map((): number => { throw boom; })),
      Lifecycle.make(() => 1, async () => { throw second; }).flatMap(() => Lifecycle.make(() => 2, async () => { throw first; }).map((): number => { throw boom; })),
    ];
    for (const chain of chains) {
      const error = await rejection(() => injector.produceAsync(new ModuleDef().make(K).from().lifecycle([], () => chain), [K])) as ProvisioningError;
      expect((error.cause as AggregateError).errors).toEqual([boom, first, second]);
    }
  });

  it('reaches a direct caller of acquire as an error that can be awaited', async () => {
    const boom = new Error('cannot map');
    const lifecycle = Lifecycle.make(() => 1, async () => undefined).map((): number => { throw boom; });
    const error = thrown(() => lifecycle.acquire());
    expect(error).toBeInstanceOf(PendingRelease);
    expect((error as PendingRelease).cause).toBe(boom);
    expect(await (error as PendingRelease).outcome()).toBe(boom);
  });
});

describe('a thrown value that refuses to be inspected', () => {
  // `instanceof` on a revoked proxy throws: the question "is this one of our errors?" was asked before the release ran
  const hostile = (): unknown => {
    const { proxy, revoke } = Proxy.revocable({}, {});
    revoke();
    return proxy;
  };
  const A = DIKey.token<string>('A');
  const B = DIKey.token<string>('B');

  it('does not keep a lifecycle from releasing what it acquired', async () => {
    const log: string[] = [];
    const thrownValue = hostile();
    const module = new ModuleDef().make(B).from().lifecycle([], () => Lifecycle.make(() => 'a', () => { log.push('released a'); }).map((): string => { throw thrownValue; }));
    const sync = thrown(() => injector.produce(module, [B])) as ProvisioningError;
    const async_ = await rejection(() => injector.produceAsync(module, [B])) as ProvisioningError;
    expect(log).toEqual(['released a', 'released a']);
    for (const error of [sync, async_]) {
      expect(error).toBeInstanceOf(ProvisioningError);
      expect(error.message).toMatch(/- B <- make B <- lifecycle \(at .*\): a value that cannot be described$/);
      expect(error.cause).toBe(thrownValue);
    }
    // not through a helper that returns it from an asynchronous function: resolving a promise with such a value asks it for `then`
    let caught: unknown;
    try {
      await Lifecycle.make(() => 'a', () => { log.push('released by use'); }).use(() => { throw thrownValue; });
    } catch (error) {
      caught = error;
    }
    expect(caught === thrownValue).toBe(true);
    expect(log).toEqual(['released a', 'released a', 'released by use']);
  });

  it('is reported as the failure of the provider that threw it, with what was acquired released', async () => {
    const log: string[] = [];
    const thrownValue = hostile();
    const resource = new ModuleDef().make(A).from().resource([], () => 'a', () => { log.push('released a'); });
    const sync = thrown(() => injector.produce(resource.make(B).from().func([A], (): string => { throw thrownValue; }), [B])) as ProvisioningError;
    const async_ = await rejection(() => injector.produceAsync(resource.make(B).from().func([A], async (): Promise<string> => { throw thrownValue; }), [B])) as ProvisioningError;
    expect(log).toEqual(['released a', 'released a']);
    for (const error of [sync, async_]) {
      expect(error.failures.map(failure => [String(failure.key), failure.binding === undefined, failure.cause === thrownValue])).toEqual([['B', false, true]]);
      expect(error.message).toMatch(/- B <- make B <- function\(A\) \(at .*\): a value that cannot be described$/);
    }
  });
});
