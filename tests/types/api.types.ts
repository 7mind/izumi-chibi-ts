/**
 * Type-level tests: this file is compiled by `npm run lint` and never run. Every line under
 * `@ts-expect-error` must be rejected by the compiler; an expectation that is not met is itself a
 * compile error.
 */
import { Activation, ApplyReflection, Axis, DIKey, Functoid, Injector, Lifecycle, type Locator, ModuleDef, Reflected, type Subcontext } from '../../src/distage/index.js';

class Config {
  constructor(readonly env: string) {}
}
abstract class Database {
  abstract query(sql: string): string;
}
class Postgres extends Database {
  constructor(readonly config: Config) {
    super();
  }
  query(sql: string): string {
    return sql;
  }
  close(): void {}
}
class Hidden {
  private constructor(readonly x: number) {}
  static create(): Hidden {
    return new Hidden(1);
  }
}
interface Logger {
  log(message: string): void;
}
const Logger = DIKey.token<Logger>('Logger');
abstract class Plugin {
  abstract name: string;
}
class Request {
  readonly id = 1;
}
class Handler {
  constructor(readonly request: Request) {}
}
const Repo = Axis.of('repo', ['prod', 'dummy']);

// ---- what must compile ----

@Reflected(Database, DIKey.of(String).named('app-name'), Logger, DIKey.set(Plugin))
class UserService {
  constructor(readonly db: Database, readonly appName: string, readonly log: Logger, readonly plugins: Set<Plugin>) {}
}

declare const locator: Locator;
export const module: ModuleDef = new ModuleDef()
  .make(Config).from().value(new Config('prod'))
  .make(Database).tagged(Repo, 'prod').from().type(Postgres, [Config])
  .make(Database).tagged(Repo.is('dummy')).from().func([Config], config => new Postgres(config))
  .make(Database).named('pooled').from().resource([Config], config => new Postgres(config), postgres => postgres.close())
  .make(Database).named('managed').from().lifecycle([Config], config => Lifecycle.make(() => new Postgres(config), postgres => postgres.close()))
  .make(Database).named('async').from().func([Config], async config => new Postgres(config))
  .make(Database).named('alias').from().alias(Postgres)
  .make(Database).named('alias2').from().alias(DIKey.of(Postgres).named('x'))
  .make(Database).named('functoid').from().functoid(Functoid.fromConstructor(Postgres, [Config]))
  .make(String).named('app-name').from().value('MyApp')
  .make(Number).named('port').from().value(8080)
  .make(Logger).from().value({ log() {} })
  .make(Hidden).from().func([], () => Hidden.create())
  .make(DIKey.token<(n: number) => string>('Format')).from().func([Config], config => (n: number) => config.env + n)
  .many(Plugin).from().func([Logger], () => ({ name: 'p' }))
  .many(Plugin).from().ref(DIKey.of(Plugin).named('one'))
  .many(Plugin).from().weak(DIKey.of(Plugin).named('two'))
  .many(Plugin).declare()
  .modify(Config).tagged(Repo, 'dummy').by([Logger], (config, logger) => { logger.log(config.env); return config; })
  .makeSubcontext(Handler).localDependency(Request).from().module(new ModuleDef().make(Handler).from().type(Handler, [Request]))
  .make(UserService).from().type(UserService);

export const service: UserService = locator.get(UserService);
export const logger: Logger = locator.get(Logger);
export const appName: string = locator.get(DIKey.of(String).named('app-name'));
export const plugins: Set<Plugin> = locator.get(DIKey.set(Plugin));
export const database: Database = locator.get(Database);
export const maybe: Database | undefined = locator.find(Database);
export const handlers: Subcontext<Handler> = locator.get(DIKey.subcontext(Handler));
export const handled: number = handlers.provide(Request, new Request()).run(handler => (handler.request === undefined ? 0 : 1));
export const handledLater: Promise<number> = handlers.runAsync(async () => 1);
export const upcast: DIKey<Database> = DIKey.of(Postgres);
export const functoid: Functoid<number> = Functoid.fromFunction([Database, Logger, DIKey.set(Plugin)], (db, log, all) => {
  const first: Database = db;
  const second: Logger = log;
  const third: Set<Plugin> = all;
  return [first, second, third].length;
});
export const awaited: Functoid<Postgres> = Functoid.fromFunction([Config], async config => new Postgres(config));
export const mapped: Functoid<string> = functoid.map(n => String(n));
ApplyReflection(Postgres, Config);

const injector = new Injector();
export const ran: string = injector.run(module, [Database, Logger], (db, log) => { log.log('x'); return db.query('1'); });
export const ranLater: Promise<string> = injector.runAsync(module, [Database], async db => db.query('1'), { activation: Activation.of(Repo.is('prod')) });

// a class that merely looks like the wrapper of a primitive is itself
class Flag {
  constructor(readonly on: boolean) {}
  valueOf(): boolean {
    return this.on;
  }
}
class Label extends String {}
export const flagKey: DIKey<Flag> = DIKey.of(Flag);
export const labelKey: DIKey<Label> = DIKey.of(Label);
export const flags: ModuleDef = new ModuleDef().make(Flag).from().value(new Flag(true)).make(Label).from().type(Label);
export const text: DIKey<string> = DIKey.of(String);
export const big: DIKey<bigint> = DIKey.of(BigInt);
export const sym: DIKey<symbol> = DIKey.of(Symbol);

// ---- what must not compile ----

// @ts-expect-error a Flag is not a boolean
new ModuleDef().make(Flag).from().value(true);

// @ts-expect-error the keys are in the wrong order
@Reflected(Logger, Database)
class WrongOrder {
  constructor(readonly db: Database, readonly log: Logger) {}
}

// @ts-expect-error a key is missing
@Reflected(Database)
class TooFew {
  constructor(readonly db: Database, readonly log: Logger) {}
}

// @ts-expect-error not a choice of the axis
new ModuleDef().make(Database).tagged(Repo, 'staging');
// @ts-expect-error not a choice of the axis
Repo.is('staging');
// @ts-expect-error the value is not a Config
new ModuleDef().make(Config).from().value('nope');
// @ts-expect-error Config is not a Database
new ModuleDef().make(Database).from().type(Config);
// @ts-expect-error the constructor of Postgres takes a Config
new ModuleDef().make(Database).from().type(Postgres, [Logger]);
// @ts-expect-error the constructor of Postgres takes one parameter
new ModuleDef().make(Database).from().type(Postgres, []);
// @ts-expect-error the function returns a Config
new ModuleDef().make(Database).from().func([Config], config => config);
// @ts-expect-error Config is not a Database
new ModuleDef().make(Database).from().alias(Config);
// @ts-expect-error a private constructor cannot be called
new ModuleDef().make(Hidden).from().type(Hidden);
// @ts-expect-error the element is not a Plugin
new ModuleDef().many(Plugin).from().value(new Config('x'));
// @ts-expect-error the referred key is not a Plugin
new ModuleDef().many(Plugin).from().weak(Config);
// @ts-expect-error a modification returns the type it modifies
new ModuleDef().modify(Config).by([], config => config.env);
// @ts-expect-error the release receives a Postgres
new ModuleDef().make(Database).from().resource([Config], config => new Postgres(config), (released: Config) => released);
// @ts-expect-error the dependencies of the class are a Config
Functoid.fromConstructor(Postgres, [Database]);
// @ts-expect-error a set of plugins is not a Database
export const wrongGet: Database = locator.get(DIKey.set(Plugin));
// @ts-expect-error the local dependency is a Request
handlers.provide(Request, new Config('x'));
// @ts-expect-error the function receives a Database
injector.run(module, [Database], (db: Config) => db);
// @ts-expect-error a key of a supertype is not a key of the subtype
export const downcast: DIKey<Postgres> = DIKey.of(Database);

export const unused = [WrongOrder, TooFew];
