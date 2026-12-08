import { DIKey, Injector, ModuleDef } from '@izumi-framework/izumi-chibi-ts';

abstract class Plugin {
  abstract readonly name: string;
}
class Metrics extends Plugin {
  readonly name = 'metrics';
}
class Tracing extends Plugin {
  readonly name = 'tracing';
}
class Audit extends Plugin {
  readonly name = 'audit';
}

const Banner = DIKey.token<string>('Banner');

const core = new ModuleDef()
  // every `many` adds one element; the order of definition is the order in the set
  .many(Plugin).from().type(Metrics)
  // the component of a key as an element: the set and the key share one instance
  .make(Tracing).from().type(Tracing)
  .many(Plugin).from().ref(Tracing)
  // a weak reference: an element only if something else needs the key
  .make(Audit).from().type(Audit)
  .many(Plugin).from().weak(Audit)
  .make(Banner).from().func([DIKey.set(Plugin)], plugins => `plugins: ${[...plugins].map(plugin => plugin.name).join(', ')}`);

// modules are values: another module adds to the set and changes the banner
const extras = new ModuleDef()
  .many(Plugin).from().value({ name: 'extra' })
  .modify(Banner).by([], banner => banner.toUpperCase());

const injector = new Injector();
console.log(injector.produce(core, [Banner]).get(Banner));
// Audit is needed as a root here, so the weak reference is a member
console.log(injector.produce(core, [Banner, Audit]).get(Banner));
console.log(injector.produce(core.append(extras), [Banner]).get(Banner));

// a set that may be empty is declared
abstract class Hook {}
const hooks = new ModuleDef().many(Hook).declare();
console.log(injector.produce(hooks, [DIKey.set(Hook)]).get(DIKey.set(Hook)).size);
