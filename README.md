# izumi-chibi-ts

[distage](https://izumi.7mind.io/distage/), the staged dependency injection of Scala's Izumi
project, for TypeScript.

A module says how components are made. An injector first decides which of them are needed and in
which order (a *plan*), without running anything, and only then executes the plan. Because the plan
is data, an application can be checked before it starts: for every combination of its
configuration switches, in a test, without constructing a single component.

- **Explicit wiring, checked by the compiler.** The keys a constructor or a function needs are
  listed next to it and checked against its parameters. No reflection metadata, no
  `reflect-metadata`, no runtime dependency at all.
- **Axes.** A binding can be tagged with a choice of an axis (`repo:prod`, `repo:dummy`); an
  activation picks the alternatives. The rule that selects a binding is that of Scala distage,
  replayed against 107,994 recorded answers of distage-core 1.2.25.
- **Verification.** `injector.verify` tells whether the roots can be planned under *every*
  activation, and gives a counterexample when they cannot. It is exact.
- **Resources.** A component can come with its release. A locator releases what it acquired in
  the reverse order of the plan, also after a failure half-way.
- **Synchronous and asynchronous.** `produce` runs in order and refuses promises; `produceAsync`
  awaits providers and runs independent components at once.
- **Sets, modifications, subcontexts.** Set bindings with references and weak references,
  changes to components that other modules define, and parts of the graph that are produced once
  per request.
- **Roles.** An application with several entrypoints, a command line that chooses among them,
  and a launcher that plans exactly what the chosen ones need.
- **Only what is needed.** Nothing is made that the roots do not reach.

The siblings of this port are [Gore](https://github.com/7mind/gore) for Go,
[DICS](https://github.com/PlayQ/dics) for C#, [dicxx](https://github.com/7mind/dicxx) for C++ and
[izumi-chibi-py](https://github.com/7mind/izumi-chibi-py) for Python.

## Install

```bash
npm install @izumi-framework/izumi-chibi-ts
```

The package is ESM only, needs Node 22 or later (or another runtime with ES2022; only `runMain` of
the role launcher needs a process), and TypeScript 5.4 or later for its types. It works with
standard decorators and with `experimentalDecorators`; decorators are optional.

## Quick start

```ts file=examples/quickstart.ts
import { Activation, Axis, DIKey, Injector, ModuleDef, Reflected } from '@izumi-framework/izumi-chibi-ts';

class Config {
  constructor(readonly dsn: string) {}
}

// an interface and its key share a name
interface Repository {
  describe(): string;
}
const Repository = DIKey.token<Repository>('Repository');

class Postgres implements Repository {
  constructor(readonly config: Config) {}
  describe(): string {
    return `postgres at ${this.config.dsn}`;
  }
  close(): void {
    console.log('postgres closed');
  }
}

class InMemory implements Repository {
  describe(): string {
    return 'memory';
  }
}

@Reflected(Repository) // checked against the constructor by the compiler
class Service {
  constructor(readonly repository: Repository) {}
}

const Repo = Axis.of('repo', ['prod', 'dummy']);

const app = new ModuleDef()
  .make(Repository).tagged(Repo, 'prod').from().resource([Config], config => new Postgres(config), postgres => postgres.close())
  .make(Repository).tagged(Repo, 'dummy').from().type(InMemory)
  .make(Service).from().type(Service);

const injector = new Injector();

// Every activation, without constructing anything: Config is missing under repo:prod.
console.log(injector.verify(app, [Service]).toString());

// `app` is a value: this is a new module
const fixed = app.make(Config).from().value(new Config('db.internal/shop'));
console.log(injector.verify(fixed, [Service]).ok);

// what will be made, and in which order
const prod = { activation: Activation.of(Repo.is('prod')) };
console.log(injector.plan(fixed, [Service], prod).toString());

// plan, produce, use, release in the reverse order
await injector.runAsync(fixed, [Service], service => console.log(service.repository.describe()), prod);
injector.run(fixed, [Service], service => console.log(service.repository.describe()), { activation: Activation.of(Repo.is('dummy')) });
```

It prints:

```text output=examples/quickstart.output.txt
distage: verification of [Service] failed
  1. missing binding: Config
     path: Service -> Repository -> Config
     required by: make Repository tagged repo:prod <- resource(Config) (at …)
     under: {repo:prod}; for example {repo:prod}
true
Plan of [Service] under {repo:prod}:
  1. Config := value
  2. Repository := resource(Config) [repo:prod]
  3. Service := class Service(Repository)
postgres at db.internal/shop
postgres closed
memory
```

## Keys

A key identifies a component: a class or a token, an optional name, and whether it is the component
itself, the set of such components, or a subcontext.

| Key | Component |
| --- | --- |
| `Database` or `DIKey.of(Database)` | the instance of the class |
| `DIKey.of(Database).named('replica')` | another instance, told apart by its name |
| `DIKey.token<Logger>('Logger')` | a component of a type that has no class, such as an interface |
| `DIKey.of(String).named('dsn')` | a `string`; likewise `Number`, `Boolean`, `BigInt` |
| `DIKey.set(Plugin)` | the `Set<Plugin>` of everything added with `many(Plugin)` |
| `DIKey.subcontext(Handler)` | the `Subcontext<Handler>` bound with `makeSubcontext(Handler)` |

Wherever a key is expected, a class can be given. Keys are compared by the class or token object
itself, never by its name: two classes that are both called `Service` are two keys, and every call
of `DIKey.token` makes a new key.

## Bindings

```ts file=examples/bindings.ts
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
```

```text output=examples/bindings.output.txt
hello world (UTC)
true
4
Config, String@zone, Clock, Greeter, Pool, Pool@alias, Number@pool-size, Report
pool closed
```

A module is an immutable value. Every step of the DSL returns a new module and leaves its receiver
as it was, so a module can be shared, extended for a test and combined without surprises:

- `a.append(b, c)` has the definitions of all three; a definition that arrives twice is there once.
- `a.overriddenBy(b)`: where `b` makes a key, every definition of that key in `a` is dropped, with
  all its tagged alternatives. Set elements and modifications are added, not replaced.

Mistakes that a definition shows by itself throw a `DefinitionError` where it is written: a class
whose constructor takes parameters and is not described, a function with more parameters than
keys, two choices of one axis. A definition that is not finished, such as `module.make(Config)`
without `from()...`, is not a module: the compiler says so, and where there is no compiler the
injector and `append` do. Each binding remembers the file and line where it was written, and
every later message says it.

### Describing a constructor

A class is bound with `.from().type(Class)`. The keys of its constructor parameters come from one
of three places, all checked against the constructor by the compiler:

- `@Reflected(A, DIKey.of(B).named('x'), DIKey.set(P))` on the class, as a standard decorator or a
  legacy one;
- `ApplyReflection(Class, A, B)` for a class that cannot be decorated;
- the binding itself: `.from().type(Class, [A, B])`.

Projects on legacy decorators can name a parameter with `@Id('name')` instead of naming the key in
`@Reflected`. A class without a description is accepted only if neither its constructor nor that
of an ancestor takes parameters; otherwise it is refused rather than constructed with `undefined`.
(The check sees what `Function.length` reports: a rest parameter, a parameter with a default value
and everything after it are invisible to it. Describe such a class.)

## Axes and activations

An axis is a dimension along which an application varies; a binding can be tagged with a choice
of an axis; an activation says which choices are in effect.

```ts file=examples/axes.ts
import { Activation, Axis, DIKey, Injector, ModuleDef, PlanningError } from '@izumi-framework/izumi-chibi-ts';

const Repo = Axis.of('repo', ['prod', 'dummy']);
const Mode = Axis.of('mode', ['live', 'test']);

const Repository = DIKey.token<string>('Repository');
const Mailer = DIKey.token<string>('Mailer');
const App = DIKey.token<string>('App');

const module = new ModuleDef()
  .make(Repository).tagged(Repo, 'prod').from().value('postgres')
  .make(Repository).tagged(Repo, 'dummy').from().value('in-memory')
  .make(Mailer).from().value('smtp') // the default
  .make(Mailer).tagged(Mode, 'test').from().value('recording') // more specific
  .make(App).from().func([Repository, Mailer], (repository, mailer) => `${repository} + ${mailer}`);

const injector = new Injector();
const app = (...points: Parameters<typeof Activation.of>): string => injector.run(module, [App], value => value, { activation: Activation.of(...points) });

console.log(app(Repo.is('prod'), Mode.is('live')));
console.log(app(Repo.is('dummy'), Mode.is('test')));

// While `mode` has no choice, nothing decides between the default and the tagged mailer.
try {
  app(Repo.is('prod'));
} catch (error) {
  console.log((error as PlanningError).message);
}

// Every complete activation plans, so verification passes ...
console.log(injector.verify(module, [App]).ok);

// ... until a binding needs something that only one choice provides.
const Smtp = DIKey.token<string>('SmtpHost');
const strict = module.overriddenBy(new ModuleDef()
  .make(Mailer).from().func([Smtp], host => `smtp via ${host}`)
  .make(Mailer).tagged(Mode, 'test').from().value('recording')
  .make(Smtp).tagged(Repo, 'prod').from().value('mail.internal'));
console.log(injector.verify(strict, [App]).toString());

// The combination that fails never occurs in practice: say so.
console.log(injector.verify(strict, [App], { exclude: [Activation.of(Repo.is('dummy'), Mode.is('live'))] }).ok);

// In a test: throws a VerificationError with the same text when something is wrong.
injector.verify(module, [App]).orThrow();
```

```text output=examples/axes.output.txt
postgres + smtp
in-memory + recording
distage: cannot plan [App] under {repo:prod}: 1 issue
  1. conflicting bindings: Mailer
     path: App -> Mailer
     candidate: make Mailer <- value (at …)
     candidate: make Mailer tagged mode:test <- value (at …)
true
distage: verification of [App] failed
  1. missing binding: SmtpHost
     path: App -> Mailer -> SmtpHost
     required by: make Mailer <- function(SmtpHost) (at …)
     under: {mode:live, repo:dummy}; for example {mode:live, repo:dummy}
true
```

For each key that the roots reach:

1. Bindings tagged with another choice of an axis that the activation sets are dropped.
2. If none is left, the key is unbound: a planning error, unless a parent locator has it.
3. If one is left, it is selected, even if one of its axes has no choice.
4. If several are left, one is selected only if its tags include the tags of every other one and
   all its axes have a choice. Otherwise planning fails with a conflict: a default does not win
   against a tagged alternative while the axis is open, and two tags do not beat one tag on
   another axis.

A set element or a modification applies when all its tags are selected; if one of its axes has no
choice, planning fails. [docs/activation-semantics.md](docs/activation-semantics.md) is the
specification, with the differences from Scala distage.

## Planning

`injector.plan(module, roots, { activation })` returns a `Plan` and runs nothing. A plan lists its
steps in an order of execution, prints itself (`toString()`), renders to Graphviz (`toDot()`) and
can be executed any number of times. A plan made while an axis is open marks the steps whose
binding was the only candidate and is tagged with that axis.

When the roots cannot be planned, the `PlanningError` lists *every* defect, each with the path
from a root and the definitions involved:

```text
distage: cannot plan [Service] under {}: 2 issues
  1. missing binding: Config
     path: Service -> Repository -> Config
     required by: make Repository tagged repo:prod <- resource(Config) (at src/app.ts:31:57)
  2. conflicting bindings: Mailer
     path: Service -> Mailer
     candidate: make Mailer <- class SmtpMailer (at src/app.ts:33:27)
     candidate: make Mailer tagged mode:test <- class RecordingMailer (at src/app.ts:34:47)
```

The kinds of defects are a missing binding, conflicting bindings, an unset axis of a set element
or modification, a modification without a binding, and a dependency cycle. Cycles are errors:
there are no proxies.

## Producing and releasing

| | |
| --- | --- |
| `injector.produce(module, roots, options)` | plans and executes; returns a `Locator` that the caller closes |
| `injector.produce(plan)` | executes a plan made earlier |
| `injector.produceAsync(...)` | the same for plans with asynchronous providers |
| `injector.run(module, [A, B], (a, b) => ..., options)` | plans, produces, calls the function, releases everything, returns the result |
| `injector.runAsync(...)` | the same; awaits providers, the function and the releases |

What a function returns is awaited by `produceAsync` if it is a promise or, as `await` does, has a
`then` method. A component that is bound with `value`, made by `type` or referred to is never
awaited, so a component may itself be a promise.

A locator gives components by key (`get`, `find`, `has`, `keys`) and owns them:
`await locator.close()` releases what was acquired in the reverse order of the plan and runs every
release even if some fail; the `ReleaseError` lists the failures. `closeSync()` does the same for
locators whose releases are all synchronous.

```ts file=examples/async.ts
import { DIKey, Injector, ModuleDef, ProvisioningError } from '@izumi-framework/izumi-chibi-ts';

const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

const Users = DIKey.token<string>('Users');
const Orders = DIKey.token<string>('Orders');
const Report = DIKey.token<string>('Report');

const connect = (name: string, ms: number) => async (): Promise<string> => {
  console.log(`connecting to ${name}`);
  await sleep(ms);
  console.log(`connected to ${name}`);
  return name;
};
const disconnect = async (name: string): Promise<void> => {
  console.log(`disconnected from ${name}`);
};

const module = new ModuleDef()
  .make(Users).from().resource([], connect('users', 20), disconnect)
  .make(Orders).from().resource([], connect('orders', 10), disconnect)
  .make(Report).from().func([Users, Orders], async (users, orders) => `report over ${users} and ${orders}`);

const injector = new Injector();

// Users and Orders do not depend on each other: they are connected at once.
// Releases run in the reverse order of the plan, whichever connection was ready first.
console.log(await injector.runAsync(module, [Report], report => report));

// a provider that fails: what was acquired is released, and the error says what failed
const broken = module.overriddenBy(new ModuleDef().make(Report).from().func([Users], async (): Promise<string> => {
  throw new Error('no data');
}));
try {
  await injector.produceAsync(broken, [Report]);
} catch (error) {
  if (error instanceof ProvisioningError) {
    console.log(error.failures.map(failure => `${failure.key}: ${(failure.cause as Error).message}`).join('; '));
  }
}

// the synchronous executor refuses a provider that returns a promise instead of storing the promise
try {
  injector.produce(module, [Users]);
} catch (error) {
  console.log(String((error as ProvisioningError).cause));
}
```

```text output=examples/async.output.txt
connecting to users
connecting to orders
connected to orders
connected to users
disconnected from orders
disconnected from users
report over users and orders
connecting to users
connected to users
disconnected from users
Report: no data
connecting to users
DistageError: the provider of Users returned a promise: use produceAsync or runAsync; what was acquired so far is released when that promise settles
connected to users
disconnected from users
```

When a provider fails, nothing new is started, what is still running is awaited, everything that
was acquired is released, and the `ProvisioningError` lists every failure with its key and
binding, and the releases that failed in turn.

## Sets and modifications

```ts file=examples/sets.ts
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
```

```text output=examples/sets.output.txt
plugins: metrics, tracing
plugins: metrics, tracing, audit
PLUGINS: METRICS, TRACING, EXTRA
0
```

## Subcontexts

A subcontext is a part of the graph that is produced, used and released many times, for example
once per request. It is planned and verified together with the module that binds it.

```ts file=examples/subcontext.ts
import { DIKey, Injector, ModuleDef, Reflected } from '@izumi-framework/izumi-chibi-ts';

class Database {
  query(sql: string): string {
    return `result of ${sql}`;
  }
}

class Request {
  constructor(readonly id: number, readonly sql: string) {}
}

@Reflected(Database, Request)
class Transaction {
  constructor(readonly database: Database, readonly request: Request) {
    console.log(`begin ${request.id}`);
  }
  run(): string {
    return this.database.query(this.request.sql);
  }
  commit(): void {
    console.log(`commit ${this.request.id}`);
  }
}

@Reflected(Transaction)
class Handler {
  constructor(readonly transaction: Transaction) {}
  handle(): string {
    return this.transaction.run();
  }
}

// what one request needs; Request itself comes with every run
const perRequest = new ModuleDef()
  .make(Transaction).from().resource([Database, Request], (database, request) => new Transaction(database, request), transaction => transaction.commit())
  .make(Handler).from().type(Handler);

const app = new ModuleDef()
  .make(Database).from().type(Database)
  .makeSubcontext(Handler).localDependency(Request).from().module(perRequest);

const injector = new Injector();
// the plan covers the runs of the subcontext: a mistake in `perRequest` fails here, not per request
console.log(injector.plan(app, [DIKey.subcontext(Handler)]).toString());

const locator = injector.produce(app, [DIKey.subcontext(Handler)]);
const handlers = locator.get(DIKey.subcontext(Handler));
for (const request of [new Request(1, 'select 1'), new Request(2, 'select 2')]) {
  console.log(handlers.provide(Request, request).run(handler => handler.handle()));
}
locator.closeSync();
```

```text output=examples/subcontext.output.txt
Plan of [Subcontext<Handler>] under {}:
  1. Database := class Database
  2. Subcontext<Handler> := subcontext
     1. import Database
     2. local Request
     3. Transaction := resource(Database, Request)
     4. Handler := class Handler(Transaction)
begin 1
commit 1
result of select 1
begin 2
commit 2
result of select 2
```

What the module of a subcontext does not bind is taken from the module around it. The keys named
with `localDependency` are supplied with every run through `provide`; the module of the subcontext
must not bind them. `runAsync` is `run` for subcontexts with asynchronous providers, functions or
releases. A component of a subcontext may depend on the subcontext itself; two subcontexts that
depend on each other are a dependency cycle.

## Verification

`injector.verify(module, roots, options)` examines every complete activation of the axes that the
module uses, without enumerating them, and reports exactly the defects that planning would report
under some of them, each with an activation that shows it. The example under
[Axes and activations](#axes-and-activations) uses it.

- `exclude` lists combinations of choices that never occur together; an activation that has all
  the choices of one of them is not examined.
- `provided` lists keys that come from outside without a binding, as the components of a parent
  locator do.
- The result also lists the bindings that no activation selects, such as a default beside
  alternatives for every choice. They make the result not ok unless `allowUnused: true`.
- A search that ran out of its `budget` is `incomplete` and not ok: it says nothing about what it
  did not examine.
- At least one root is needed: without roots nothing is reached.
- `result.orThrow()` throws a `VerificationError` unless the result is ok: one line in a test
  checks the wiring of an application for all its configurations.

## Parent locators

`Injector.inherit(locator)` makes the components of a locator available to everything the injector
plans: a key that the module does not bind is taken from the parent, and a key that neither has is
a planning error. The child locators must be closed before the parent.

## Roles and the launcher

An application often has several entrypoints: a server, a migration, a report. With
`@izumi-framework/izumi-chibi-ts/roles` each of them is a *role*: a component that is declared in
a module like any other, with the name it is launched by. A launch names the roles to run on the
command line; they become the roots of one plan, so what several roles need exists once and what
none of them needs is not constructed.

```ts
import { RoleApp, bundledRoles, makeService, makeTask, runMain } from '@izumi-framework/izumi-chibi-ts/roles';

const migrate = makeTask(new ModuleDef(), Migrate, { id: 'migrate' }).from().type(Migrate);
const api = makeService(new ModuleDef(), Api, { id: 'api', doc: 'serve the API', options: apiOptions }).from().type(Api);
const app = new RoleApp({ name: 'shop', module: components.append(migrate, api, bundledRoles) });

await runMain(app);                 // shop -u repo:prod :migrate :api --listen=:8080
app.check().orThrow();              // in a test: every role under every activation, nothing constructed
```

Tasks run first, in the order of the command line; then the services start. SIGINT or SIGTERM
stops the services in the reverse order and releases everything. The command line has the syntax
of the launcher of distage (`-u axis:choice`, `:role --option=value -- free arguments`); its
parser, `@izumi-framework/izumi-chibi-ts/cli`, gives the answers of the Scala parser on 34,425
recorded command lines. An option that nobody declares is an error.

[docs/roles.md](docs/roles.md) says what a launch does step by step and what happens when
something fails, with a complete example.

## Differences from Scala distage

- An unbound key is a planning error unless a parent locator has it; upstream plans an import.
- A set element or modification on an axis without a choice fails planning only if its key is
  reached; upstream checks the whole module.
- Dependency cycles are errors; there are no proxies and no by-name parameters.
- The choices of an axis are declared with the axis, not inferred from the tags in a module.
- Modifications apply in the order of their definition.
- Verification is exact; the upstream `PlanVerifier` is an approximation in both directions.
- Not included: automatic sets, `Roots.Everything`, configuration files, plugins, the test kit.

[docs/design-decisions.md](docs/design-decisions.md) gives the reasons, and
[docs/upstream-reference.md](docs/upstream-reference.md) says which upstream sources each part
follows.

## Coming from 0.0.7

Version 0.1.0 replaces the implementation. The words of the DSL are the same; several things
around them changed, and some were removed. [docs/migration.md](docs/migration.md) lists every
change with its replacement.

## Development

```bash
npm ci
npm run check        # type check, tests, build
npm run mutants      # the tests must notice a fixed list of deliberate defects
```

`nix develop` provides Node. The conformance corpora under `tests/conformance/corpus` are recorded
from the Scala implementation; see the README there. [docs/architecture.md](docs/architecture.md)
describes the layout of the sources.

## Licence

MIT. See [LICENSE](LICENSE).
