// A program with standard (TC39) decorators: compiled by tsc without experimentalDecorators and run
// by node from tests/core/reflection.test.ts.
import { DIKey, Functoid, Injector, ModuleDef, Reflected } from '../../../src/distage/index.js';

class Database {
  constructor(readonly name: string) {}
}

abstract class Plugin {
  abstract readonly name: string;
}

class Metrics extends Plugin {
  readonly name = 'metrics';
}

@Reflected(Database, DIKey.of(String).named('app-name'), DIKey.set(Plugin))
class Service {
  constructor(
    readonly db: Database,
    readonly app: string,
    readonly plugins: Set<Plugin>,
  ) {}
}

const module = new ModuleDef()
  .make(Database).from().value(new Database('main'))
  .make(String).named('app-name').from().value('shop')
  .many(Plugin).from().type(Metrics)
  .make(Service).from().type(Service);

const service = new Injector().produce(module, [Service]).get(Service);
console.log(JSON.stringify({
  db: service.db.name,
  app: service.app,
  plugins: [...service.plugins].map(plugin => plugin.name),
  dependencies: Functoid.fromConstructor(Service).dependencies.map(String),
}));
