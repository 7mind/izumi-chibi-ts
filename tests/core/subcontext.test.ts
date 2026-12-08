import { describe, expect, it } from 'vitest';
import { Activation, Axis, DIKey, DistageError, Injector, ModuleDef, PlanningError, ProvisioningError, type Subcontext } from '../../src/distage/index.js';
import { rejection, thrown } from '../support/async.js';

const injector = new Injector();
const log: string[] = [];

class Database {
  constructor(readonly name: string) {}
}
class Request {
  constructor(readonly id: number) {}
}
class Transaction {
  constructor(readonly database: Database, readonly request: Request) {}
}
class Handler {
  constructor(readonly transaction: Transaction, readonly request: Request) {}
}
const Mode = Axis.of('mode', ['live', 'test']);

const requestModule = new ModuleDef()
  .make(Transaction).from().resource([Database, Request], (database, request) => { log.push(`begin ${request.id}`); return new Transaction(database, request); }, tx => { log.push(`end ${tx.request.id}`); })
  .make(Handler).from().type(Handler, [Transaction, Request]);
const app = new ModuleDef()
  .make(Database).from().resource([], () => { log.push('connect'); return new Database('main'); }, () => { log.push('disconnect'); })
  .makeSubcontext(Handler).localDependency(Request).from().module(requestModule);
const Handlers = DIKey.subcontext(Handler);

describe('a subcontext', () => {
  it('produces its components anew for every run, uses those around it and releases its own', () => {
    log.length = 0;
    const locator = injector.produce(app, [Handlers]);
    const handlers = locator.get(Handlers);
    expect(log).toEqual(['connect']);
    const seen: Handler[] = [];
    for (const id of [1, 2]) {
      expect(handlers.provide(Request, new Request(id)).run(handler => { seen.push(handler); log.push(`handle ${handler.request.id}`); return handler.transaction.request.id; })).toBe(id);
    }
    expect(log).toEqual(['connect', 'begin 1', 'handle 1', 'end 1', 'begin 2', 'handle 2', 'end 2']);
    expect(seen[0]).not.toBe(seen[1]);
    expect(seen[0]!.transaction.database).toBe(locator.get(Database));
    expect(seen[1]!.transaction.database).toBe(locator.get(Database));
    locator.closeSync();
    expect(log.slice(7)).toEqual(['disconnect']);
  });

  it('is planned with the module around it: what its runs need from outside is made first', () => {
    const plan = injector.plan(app, [Handlers]);
    expect(plan.steps.map(step => `${step.kind} ${step.key}`)).toEqual(['make Database', 'make Subcontext<Handler>']);
    expect(plan.steps[1]!.dependencies.map(String)).toEqual(['Database']);
    expect(plan.toString()).toBe([
      'Plan of [Subcontext<Handler>] under {}:',
      '  1. Database := resource',
      '  2. Subcontext<Handler> := subcontext',
      '     1. import Database',
      '     2. local Request',
      '     3. Transaction := resource(Database, Request)',
      '     4. Handler := class Handler(Transaction, Request)',
    ].join('\n'));
    expect(plan.toDot()).toContain('subgraph "cluster_s1"');
  });

  it('makes planning fail for what its runs lack, with the path through it', () => {
    const broken = new ModuleDef().makeSubcontext(Handler).localDependency(Request).from().module(requestModule);
    const error = thrown(() => injector.plan(broken, [Handlers])) as PlanningError;
    expect(error).toBeInstanceOf(PlanningError);
    expect(error.issues.map(issue => [issue.kind, String(issue.key), issue.path.map(String)])).toEqual([
      ['missing-binding', 'Database', ['Subcontext<Handler>', 'Handler', 'Transaction', 'Database']],
    ]);
    expect(error.issues[0]!.bindings).toEqual([requestModule.bindings[0]]);
    // a local dependency that is not declared is missing like anything else
    const undeclared = new ModuleDef().make(Database).from().value(new Database('d')).makeSubcontext(Handler).from().module(requestModule);
    expect((thrown(() => injector.plan(undeclared, [Handlers])) as PlanningError).issues.map(issue => String(issue.key))).toEqual(['Request']);
  });

  it('is verified with the module around it', () => {
    const tagged = new ModuleDef()
      .make(Database).tagged(Mode, 'live').from().value(new Database('live'))
      .makeSubcontext(Handler).localDependency(Request).from().module(requestModule);
    const result = injector.verify(tagged, [Handlers]);
    expect(result.ok).toBe(false);
    expect(result.issues.map(found => [found.issue.kind, String(found.issue.key), String(found.example)])).toEqual([['missing-binding', 'Database', '{mode:test}']]);
    expect(injector.verify(app, [Handlers]).ok).toBe(true);
  });

  it('follows the activation, and prefers its own bindings to those around it', () => {
    const inner = new ModuleDef()
      .make(Database).tagged(Mode, 'test').from().value(new Database('inner test'))
      .make(String).from().func([Database], database => database.name);
    const outer = new ModuleDef()
      .make(Database).from().value(new Database('outer'))
      .makeSubcontext(String).from().module(inner);
    const name = (mode: 'live' | 'test'): string =>
      injector.produce(outer, [DIKey.subcontext(String)], { activation: Activation.of(Mode.is(mode)) }).get(DIKey.subcontext(String)).run(value => value);
    expect(name('test')).toBe('inner test');
    expect(name('live')).toBe('outer');
  });

  it('can be bound in alternatives', () => {
    const module = new ModuleDef()
      .makeSubcontext(String).tagged(Mode, 'live').from().module(new ModuleDef().make(String).from().value('live'))
      .makeSubcontext(String).tagged(Mode, 'test').from().module(new ModuleDef().make(String).from().value('test'));
    const sub = injector.produce(module, [DIKey.subcontext(String)], { activation: Activation.of(Mode.is('test')) }).get(DIKey.subcontext(String));
    expect(sub.run(value => value)).toBe('test');
  });

  it('can contain subcontexts, and is available to its own components', () => {
    class Item {
      constructor(readonly index: number) {}
    }
    class Worker {
      constructor(readonly request: Request, readonly item: Item, readonly database: Database, readonly workers: Subcontext<Worker>) {}
    }
    const itemModule = new ModuleDef().make(Worker).from().type(Worker, [Request, Item, Database, DIKey.subcontext(Worker)]);
    const perRequest = new ModuleDef()
      .makeSubcontext(Worker).localDependency(Item).from().module(itemModule)
      .make(String).from().func([DIKey.subcontext(Worker), Request], (workers, request) =>
        [1, 2].map(index => workers.provide(Item, new Item(index)).run(worker => `${worker.request.id}.${worker.item.index}@${worker.database.name}:${worker.workers === workers}`)).join(' '));
    const module = new ModuleDef()
      .make(Database).from().value(new Database('db'))
      .makeSubcontext(String).localDependency(Request).from().module(perRequest);
    const requests = injector.produce(module, [DIKey.subcontext(String)]).get(DIKey.subcontext(String));
    expect(requests.provide(Request, new Request(7)).run(value => value)).toBe('7.1@db:true 7.2@db:true');
  });
});

describe('the local dependencies of a subcontext', () => {
  const handlers = injector.produce(app, [Handlers]).get(Handlers);

  it('must be given with every run', () => {
    const error = thrown(() => handlers.run(() => 0));
    expect(error).toBeInstanceOf(DistageError);
    expect(String(error)).toMatch(/Subcontext<Handler>: the local dependency Request is not given: use provide/);
  });

  it('must be declared, and are given once', () => {
    expect(() => handlers.provide(Database, new Database('x'))).toThrow(/Subcontext<Handler>: Database is not declared as a local dependency; declared: \[Request\]/);
    const given = handlers.provide(Request, new Request(1));
    expect(() => given.provide(Request, new Request(2))).toThrow(/the local dependency Request is given twice/);
  });

  it('are given to a copy: the subcontext itself is unchanged', () => {
    const given = handlers.provide(Request, new Request(1));
    expect(given).not.toBe(handlers);
    expect(given.run(handler => handler.request.id)).toBe(1);
    expect(() => handlers.run(() => 0)).toThrow(/is not given/);
  });

  it('may be left out when no run needs them', () => {
    const module = new ModuleDef().makeSubcontext(String).localDependency(Request).from().module(new ModuleDef().make(String).from().value('constant'));
    expect(injector.produce(module, [DIKey.subcontext(String)]).get(DIKey.subcontext(String)).run(value => value)).toBe('constant');
  });

  it('must be keys of single components', () => {
    expect(() => new ModuleDef().makeSubcontext(Handler).localDependency(DIKey.set(Request))).toThrow(/localDependency\(Set<Request>\)/);
  });
});

describe('the runs of a subcontext', () => {
  it('release what they acquired when the function fails, and when a provider fails', () => {
    log.length = 0;
    const handlers = injector.produce(app, [Handlers]).get(Handlers);
    const boom = new Error('boom');
    expect(thrown(() => handlers.provide(Request, new Request(1)).run(() => { throw boom; }))).toBe(boom);
    expect(log).toEqual(['connect', 'begin 1', 'end 1']);
    const failing = new ModuleDef()
      .make(Database).from().value(new Database('d'))
      .makeSubcontext(Handler).localDependency(Request).from().module(requestModule.make(Handler).tagged(Mode, 'test').from().func([Transaction], (): Handler => { throw boom; }));
    log.length = 0;
    const sub = injector.produce(failing, [Handlers], { activation: Activation.of(Mode.is('test')) }).get(Handlers);
    const error = thrown(() => sub.provide(Request, new Request(2)).run(() => 0)) as ProvisioningError;
    expect(error).toBeInstanceOf(ProvisioningError);
    expect(error.cause).toBe(boom);
    expect(log).toEqual(['begin 2', 'end 2']);
  });

  it('await asynchronous providers, functions and releases in runAsync, and refuse them in run', async () => {
    const order: string[] = [];
    const inner = new ModuleDef().make(String).from().resource([Request], async request => { order.push('acquire'); return `r${request.id}`; }, async () => { order.push('release'); });
    const module = new ModuleDef().makeSubcontext(String).localDependency(Request).from().module(inner);
    const sub = (await injector.produceAsync(module, [DIKey.subcontext(String)])).get(DIKey.subcontext(String)).provide(Request, new Request(3));
    expect(await sub.runAsync(async value => { order.push('use'); return value.toUpperCase(); })).toBe('R3');
    expect(order).toEqual(['acquire', 'use', 'release']);
    const error = thrown(() => sub.run(value => value)) as ProvisioningError;
    expect(String(error.cause)).toMatch(/returned a promise: use produceAsync or runAsync/);
    expect(await rejection(() => sub.runAsync(async () => { throw new Error('later'); }))).toEqual(new Error('later'));
  });

  it('are refused after the locator around them was closed', () => {
    const locator = injector.produce(app, [Handlers]);
    const handlers = locator.get(Handlers).provide(Request, new Request(1));
    locator.closeSync();
    expect(() => handlers.run(() => 0)).toThrow(/Subcontext<Handler>: the parent locator is closed/);
  });
});
