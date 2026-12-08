import { execFileSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { ApplyReflection, DIKey, DefinitionError, Functoid, Id, Injector, ModuleDef, Reflected } from '../../src/distage/index.js';

class Database {
  constructor(readonly name: string) {}
}
interface Logger {
  log(message: string): void;
}
const Logger = DIKey.token<Logger>('Logger');
abstract class Plugin {}
const injector = new Injector();
const base = new ModuleDef()
  .make(Database).from().value(new Database('main'))
  .make(Database).named('replica').from().value(new Database('replica'))
  .make(String).named('app-name').from().value('shop')
  .make(Logger).from().value({ log: () => undefined })
  .many(Plugin).declare();

// this file is transformed with legacy decorators; the standard ones are covered by the fixture below
describe('@Reflected as a legacy decorator', () => {
  it('describes the constructor with classes, named keys, tokens and sets', () => {
    @Reflected(Database, DIKey.of(Database).named('replica'), DIKey.of(String).named('app-name'), Logger, DIKey.set(Plugin))
    class Service {
      constructor(readonly db: Database, readonly replica: Database, readonly app: string, readonly logger: Logger, readonly plugins: Set<Plugin>) {}
    }
    const service = injector.produce(base.make(Service).from().type(Service), [Service]).get(Service);
    expect([service.db.name, service.replica.name, service.app, service.plugins.size]).toEqual(['main', 'replica', 'shop', 0]);
    expect(Functoid.fromConstructor(Service).dependencies.map(String)).toEqual(['Database', 'Database@replica', 'String@app-name', 'Logger', 'Set<Plugin>']);
  });

  it('works together with @Id on parameters', () => {
    @Reflected(Database, String)
    class Service {
      constructor(@Id('replica') readonly db: Database, @Id('app-name') readonly app: string) {}
    }
    const service = injector.produce(base.make(Service).from().type(Service), [Service]).get(Service);
    expect([service.db.name, service.app]).toEqual(['replica', 'shop']);
  });

  it('refuses @Id that contradicts the description, or has none to refer to', () => {
    @Reflected(DIKey.of(Database).named('replica'))
    class Twice {
      constructor(@Id('other') readonly db: Database) {}
    }
    class Bare {
      constructor(@Id('replica') readonly db: Database) {}
    }
    expect(() => Functoid.fromConstructor(Twice)).toThrow(/parameter 0 is named 'replica' by its description and 'other' by @Id/);
    expect(() => Functoid.fromConstructor(Bare as unknown as new () => Bare)).toThrow(/Bare uses @Id and its constructor is not described/);
    expect(() => Id('')).toThrow(DefinitionError);
    expect(() => Id('x')({}, 'method', 0)).toThrow(/parameters of a constructor only/);
  });

  it('refuses a second description and one that is too short', () => {
    @Reflected(Database)
    class Service {
      constructor(readonly db: Database) {}
    }
    expect(() => ApplyReflection(Service, Database)).toThrow(/the constructor of Service is described twice/);
    class Wide {
      constructor(readonly a: Database, readonly b: Database) {}
    }
    expect(() => ApplyReflection(Wide as unknown as new (a: Database) => Wide, Database)).toThrow(/declares 2 parameters and is described with 1 keys/);
  });
});

describe('ApplyReflection', () => {
  it('describes a class that cannot be decorated', () => {
    class ThirdParty {
      constructor(readonly db: Database, readonly app: string) {}
    }
    ApplyReflection(ThirdParty, Database, DIKey.of(String).named('app-name'));
    const made = injector.produce(base.make(ThirdParty).from().type(ThirdParty), [ThirdParty]).get(ThirdParty);
    expect([made.db.name, made.app]).toEqual(['main', 'shop']);
  });
});

describe('a class without a description', () => {
  it('is fine when its constructor takes nothing', () => {
    class Plain {
      readonly made = true;
    }
    expect(injector.produce(new ModuleDef().make(Plain).from().type(Plain), [Plain]).get(Plain).made).toBe(true);
  });

  // 0.0.7 constructed such a class with `undefined` for every parameter
  it('is refused when its constructor takes parameters', () => {
    class Needy {
      constructor(readonly db: Database) {}
    }
    expect(() => new ModuleDef().make(Needy).from().type(Needy as unknown as new () => Needy)).toThrow(/the constructor of Needy takes 1 parameters and is not described/);
  });

  // 0.0.7 gave a subclass the description of its parent, whatever its own constructor took
  it('is refused when it extends a class whose constructor takes parameters', () => {
    @Reflected(Database)
    class Base {
      constructor(readonly db: Database) {}
    }
    class Inherits extends Base {}
    class Replaces extends Base {
      constructor() {
        super(new Database('own'));
      }
    }
    for (const cls of [Inherits, Replaces]) {
      expect(() => Functoid.fromConstructor(cls as unknown as new () => Base)).toThrow(/extends Base, whose constructor takes parameters, and does not describe its own/);
    }
    // each says what its own constructor takes
    ApplyReflection(Inherits, Database);
    ApplyReflection(Replaces);
    const module = base.make(Inherits).from().type(Inherits).make(Replaces).from().type(Replaces);
    const locator = injector.produce(module, [Inherits, Replaces]);
    expect([locator.get(Inherits).db.name, locator.get(Replaces).db.name]).toEqual(['main', 'own']);
  });

  it('can be bound with the keys at the binding instead', () => {
    class Needy {
      constructor(readonly db: Database) {}
    }
    const module = base.make(Needy).from().type(Needy, [DIKey.of(Database).named('replica')]);
    expect(injector.produce(module, [Needy]).get(Needy).db.name).toBe('replica');
  });
});

describe('@Reflected as a standard decorator', () => {
  // The test runner transforms decorators the legacy way, so a program that uses the standard
  // ones is compiled by tsc and run by node. It is compiled into build/, as the examples are, and
  // not into a temporary directory: a run that is cut short while the compiler works (the
  // mutation check stops at the first failure) would leave a new directory behind every time.
  it('describes the constructor in a program compiled without experimentalDecorators', { timeout: 120_000 }, () => {
    const root = fileURLToPath(new URL('../..', import.meta.url));
    const out = join(root, 'build/standard-decorators');
    rmSync(out, { recursive: true, force: true });
    try {
      execFileSync(join(root, 'node_modules/.bin/tsc'), ['-p', join(root, 'tests/fixtures/standard-decorators'), '--outDir', out], { cwd: root, stdio: 'pipe' });
      const printed = execFileSync(process.execPath, [join(out, 'tests/fixtures/standard-decorators/main.js')], { encoding: 'utf8' });
      expect(JSON.parse(printed)).toEqual({ db: 'main', app: 'shop', plugins: ['metrics'], dependencies: ['Database', 'String@app-name', 'Set<Plugin>'] });
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  });
});
