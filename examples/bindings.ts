import { ApplyReflection, DIKey, Functoid, Injector, Lifecycle, ModuleDef, Reflected } from '@izumi-framework/izumi-chibi-ts';

class Config {
  constructor(readonly dsn: string, readonly poolSize: number) {}
}

class Pool {
  constructor(readonly config: Config) {}
  close(): void {
    console.log('pool closed');
  }
}

// a class of another package cannot be decorated: describe its constructor from outside
class Clock {
  constructor(readonly zone: string) {}
}
ApplyReflection(Clock, DIKey.of(String).named('zone'));

interface Greeter {
  greet(name: string): string;
}
const Greeter = DIKey.token<Greeter>('Greeter');

@Reflected(Pool, Clock, Greeter)
class Report {
  constructor(readonly pool: Pool, readonly clock: Clock, readonly greeter: Greeter) {}
}

const module = new ModuleDef()
  // a value that exists already; a name tells two keys of one type apart
  .make(Config).from().value(new Config('db.internal/shop', 4))
  .make(String).named('zone').from().value('UTC')
  // a class whose constructor is described
  .make(Clock).from().type(Clock)
  // a class with the keys of its constructor given here
  .make(Pool).named('plain').from().type(Pool, [Config])
  // a function of other components
  .make(Greeter).from().func([DIKey.of(String).named('zone')], zone => ({ greet: name => `hello ${name} (${zone})` }))
  // a component that must be released, and a second way to say the same
  .make(Pool).from().resource([Config], config => new Pool(config), pool => pool.close())
  .make(Pool).named('managed').from().lifecycle([Config], config => Lifecycle.make(() => new Pool(config), pool => pool.close()))
  // another key for the same instance
  .make(Pool).named('alias').from().alias(Pool)
  // a functoid: a function with the keys of its parameters, as a value
  .make(Number).named('pool-size').from().functoid(Functoid.fromFunction([Config], config => config.poolSize))
  .make(Report).from().type(Report);

const locator = new Injector().produce(module, [Report, DIKey.of(Pool).named('alias'), DIKey.of(Number).named('pool-size')]);
const report = locator.get(Report);
console.log(report.greeter.greet('world'));
console.log(report.pool === locator.get(DIKey.of(Pool).named('alias')));
console.log(locator.get(DIKey.of(Number).named('pool-size')));
// only what the roots need was made
console.log(locator.keys().map(String).join(', '));
locator.closeSync();
