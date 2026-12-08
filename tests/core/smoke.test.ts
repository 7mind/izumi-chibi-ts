import { describe, expect, it } from 'vitest';
import { Activation, Axis, DIKey, Injector, Lifecycle, ModuleDef, PlanningError, Reflected } from '../../src/distage/index.js';

class Config {
  constructor(readonly dsn: string) {}
}
interface Repository {
  describe(): string;
}
const Repository = DIKey.token<Repository>('Repository');
const events: string[] = [];
class Postgres implements Repository {
  constructor(readonly config: Config) {}
  describe(): string {
    return `postgres at ${this.config.dsn}`;
  }
  close(): void {
    events.push('closed');
  }
}
class InMemory implements Repository {
  describe(): string {
    return 'memory';
  }
}
@Reflected(Repository)
class Service {
  constructor(readonly repo: Repository) {}
}
const Repo = Axis.of('repo', ['prod', 'dummy']);

const app = new ModuleDef()
  .make(Repository).tagged(Repo, 'prod').from().resource([Config], c => new Postgres(c), pg => pg.close())
  .make(Repository).tagged(Repo, 'dummy').from().type(InMemory)
  .make(Service).from().type(Service);

describe('the example of the plan', () => {
  const injector = new Injector();

  it('verifies, plans, produces and releases', async () => {
    const verdict = injector.verify(app, [Service]);
    expect(verdict.ok).toBe(false);
    expect(verdict.toString()).toContain('missing binding: Config');
    expect(verdict.toString()).toContain('path: Service -> Repository -> Config');
    expect(verdict.issues[0]?.example.toString()).toBe('{repo:prod}');

    const fixed = app.make(Config).from().value(new Config('db.internal/shop'));
    expect(app.bindings).toHaveLength(3);
    expect(injector.verify(fixed, [Service]).ok).toBe(true);

    const plan = injector.plan(fixed, [Service], { activation: Activation.of(Repo.is('prod')) });
    expect(plan.keys().map(String)).toEqual(['Config', 'Repository', 'Service']);
    expect(plan.toString()).toContain('Repository := resource(Config) [repo:prod]');

    const seen = await injector.runAsync(fixed, [Service], service => service.repo.describe(), { activation: Activation.of(Repo.is('prod')) });
    expect(seen).toBe('postgres at db.internal/shop');
    expect(events).toEqual(['closed']);

    expect(injector.run(fixed, [Service], service => service.repo.describe(), { activation: Activation.of(Repo.is('dummy')) })).toBe('memory');
    expect(() => injector.plan(fixed, [Service])).toThrow(PlanningError);
    expect(() => injector.plan(fixed, [Service])).toThrow(/conflicting bindings: Repository/);
  });

  it('runs lifecycles, sets, modifications and subcontexts', () => {
    class Request {
      constructor(readonly id: number) {}
    }
    class Handler {
      constructor(readonly request: Request, readonly service: Service) {}
    }
    const log: string[] = [];
    const Plugin = DIKey.token<string>('Plugin');
    const requestModule = new ModuleDef().make(Handler).from().type(Handler, [Request, Service]);
    const module = app
      .make(Config).from().value(new Config('x'))
      .many(Plugin).from().value('a')
      .many(Plugin).from().lifecycle([], () => Lifecycle.make(() => 'b', () => log.push('release b')))
      .many(Plugin).from().weak(DIKey.of(String).named('unused'))
      .make(String).named('unused').from().value('never')
      .modify(Config).by([DIKey.set(Plugin)], (config, plugins) => new Config(`${config.dsn}+${[...plugins].join('')}`))
      .makeSubcontext(Handler).localDependency(Request).from().module(requestModule);
    const locator = injector.produce(module, [DIKey.subcontext(Handler), DIKey.set(Plugin), Config], { activation: Activation.of(Repo.is('prod')) });
    expect([...locator.get(DIKey.set(Plugin))]).toEqual(['a', 'b']);
    expect(locator.get(Config).dsn).toBe('x+ab');
    expect(locator.has(DIKey.of(String).named('unused'))).toBe(false);
    const handlers = locator.get(DIKey.subcontext(Handler));
    const one = handlers.provide(Request, new Request(1)).run(handler => `${handler.request.id}:${handler.service.repo.describe()}`);
    expect(one).toBe('1:postgres at x+ab');
    expect(() => handlers.run(() => 0)).toThrow(/the local dependency Request is not given/);
    locator.closeSync();
    expect(log).toEqual(['release b']);
    expect(events).toEqual(['closed', 'closed']);
  });
});
