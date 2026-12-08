# Roles and the launcher

The entry point `@izumi-framework/izumi-chibi-ts/roles` runs an application that has several
entrypoints and lets every launch choose which of them to run. The entry point
`@izumi-framework/izumi-chibi-ts/cli` parses the command line that makes the choice. Together they
are the counterpart of the role launcher of distage-framework (`RoleAppMain`). Both were ported
from [Gore](https://github.com/7mind/gore), the Go port; the differences from upstream and from
Gore are listed at the end.

This file says what a launch does.

## Roles

A role is a component that is started from the command line. There are two kinds.

```ts
// A task does its work and ends: a migration, a report.
interface RoleTask {
  start(args: EntrypointArgs, signal: LaunchSignal): void | PromiseLike<void>;
}

// A service keeps running until the application is stopped: a server, a consumer.
type StopService = () => unknown; // what it returns is awaited if it is a promise
interface RoleService {
  start(args: EntrypointArgs, signal: LaunchSignal): void | StopService | PromiseLike<void | StopService>;
}
```

`start` of a task returns, or the promise it returns is fulfilled, when the work is done. `start`
of a service returns, or its promise is fulfilled, once the service runs; what takes long goes on
in the background. The function that it gives back stops the service, and the launcher waits for
that function too. A service that has nothing to stop gives nothing back.

A role receives the arguments that followed its name on the command line and the signal of the
launch, which is the `AbortSignal` of the environment that compiles the program: a role is written
as `start(args: EntrypointArgs, signal: AbortSignal)`, and `LaunchSignal` is the name by which
this package refers to that type, because the package itself is compiled without the DOM library
and without the types of Node. The signal is aborted when the launch is asked to end from outside;
a request from the inside, through the `ShutdownInitiator`, does not abort it.

A role is declared in a module, next to the components it uses, with a descriptor that names it:

```ts
const migrate = makeTask(new ModuleDef(), Migrate, { id: 'migrate', freeArgs: true }).from().type(Migrate);
const api = makeService(new ModuleDef(), Api, { id: 'api', doc: 'serve the API', options: apiOptions }).from().type(Api);
const app = new RoleApp({ name: 'shop', module: components.append(migrate, api) });
```

`makeTask(module, key, descriptor)` and `makeService(module, key, descriptor)` start the ordinary
definition of the component in the module they are given, so `named`, `tagged`, `from()` and
everything after it apply, and the result of the chain is the module with the role in it. The
compiler rejects a key whose component is not a task or a service; a component whose `start`
returns nothing passes as either, since a service may have nothing to stop. The launcher finds the
roles of an application by reading the bindings of its module, where a role carries the marker
`roleMarker`; nothing is registered elsewhere.

- A role is a name and a component. Two components under one name are a mistake that every launch
  and every check reports, and so are two names for one component.
- A role may be bound under several conditions, like any component. It is then one role, and the
  activation decides which binding makes it. The bindings of one role must declare it alike: the
  same kind, and descriptors with equal fields and the same `options`. Every definition of the
  component of a role declares the role: a plain `make` of the same key beside it is a mistake,
  as the name would launch, under some activation, a component that was not declared as the role.
- A binding that overrides the binding of a role with `overriddenBy` replaces it as a whole. If the
  new binding is not declared with `makeTask` or `makeService`, the component is no longer a role.
- What `start` of a task gives back is not looked at, and of what `start` of a service gives back
  only a function counts. This is what the compiler does with a function that is declared to
  return `void`: it may return something, and nobody may rely on it. A stop function may return
  anything, `() => server.close()` for example; the launcher waits for it if it is a promise.
- Roles are read from the module of the application. A binding in the module of a subcontext is
  not a role.

## The application

An application is described to the launcher by a `RoleApp`, an immutable value:

```ts
const app = new RoleApp({ name: 'shop', version: '1.0', module, defaultActivation, requiredRoles, options });
```

| Field | Meaning |
| --- | --- |
| `module` | the components and the roles of the application; the only field that is required |
| `name`, `version` | shown in the log at startup and in the help |
| `defaultActivation` | the choices on the axes that the command line leaves open |
| `requiredRoles` | roles that every launch runs, each with its arguments: `{ role: 'metrics', roleParameters: EMPTY_ARGS }` |
| `options` | a `ParserDef` with further options of the application itself |

`app.definition` is what the application was made of, and `app.with({ ... })` is the application
with some of these fields replaced. An application has three operations: `run` launches it,
`check` verifies its wiring without running anything, and `runMain(app)` runs it as a program.

## The command line

```text
program [options of the application] :role [options of the role] [-- free arguments] :role ...
```

| Token | Meaning |
| --- | --- |
| `:name` | starts the section of the role `name`; before the first one come the options of the application |
| `--name=value`, `-name value` | an option with a value |
| `--name`, `-name` | a flag |
| `--` | what follows, up to the next `:name`, are free arguments |
| anything else | a free argument, or the value of the option before it |

The grammar and the parser are those of upstream: 34,425 command lines are parsed as the released
Scala parser parses them (`tests/cli/corpus.test.ts`). Two consequences of the grammar deserve to
be known: `:name` starts a role even after `--`, and a flag that is followed by a plain word takes
the word as its value, so a flag before free arguments needs `--` after it.

The launcher has three options:

| Option | Meaning |
| --- | --- |
| `-u axis:choice`, `--use=axis:choice` | selects a choice on an axis of the application; repeatable |
| `-ll level`, `--log-level-root=level` | the level of the log: `trace`, `debug`, `info` (the default), `warn`, `error`, `critical`, in any case |
| `-lf format`, `--log-format=format` | the format of the log: `text` (the default) or `json`, in any case |

An application adds options of its own with `options` in its definition, and a role declares its
options and whether it takes free arguments in its descriptor. Options are declared with a
`ParserDef` of the entry point `cli`, and the definition that declares an option also reads it:

```ts
const apiOptions = new ParserDef();
const listen = apiOptions.arg('listen', 'l', 'the address to listen on', '<host:port>');

class Api implements RoleService {
  start(args: EntrypointArgs): StopService {
    const address = findValue(args, listen)?.value ?? '127.0.0.1:8080';
    // ...
  }
}
```

The options of the application are in the parsed command line, which is a component:
`findValue(args.globalParameters, tenant)` with `args` of the key `RoleAppArgs`.

A command line is refused, before anything is planned or constructed, when

- it names a role twice, or a role that the application does not have;
- it names no role, and the application requires none;
- it has an option that nobody declared, a value for a flag, an option without its value, or free
  arguments for a role that takes none;
- a choice of `-u` is malformed, names an unknown axis or an unknown choice, or contradicts another
  choice on the same axis;
- the level or the format of the log is unknown, or is given twice with different values.

The promise of `run` is then rejected with a `CommandLineError`. It lists every reason, not the
first one only: `problems` has a role that is named twice, then what is wrong before the first
role, then what is wrong with the roles. `hints` has what helps to correct the command line: the
roles of the application where a role is the problem, the format of a command line where a role is
named twice, and the advice to try `:help` where an option is the problem and the application has
that role. The message has both, and names the role that a problem concerns and the choices that
an axis has.

## What a launch does

`app.run(commandLine, options)` does the following, in this order. `commandLine` is the command
line without the name of the program, as a list.

1. It reads what the application declares: its roles, its options, its axes and its required
   roles. A mistake in a declaration ends every launch with a `DefinitionError` that lists all of
   them, those about a role with the position of its binding: a role without a name or with a
   malformed one, two components under one name or two names for one component, bindings of one
   role that declare it differently or not at all, options that are declared wrongly or twice,
   axes of one name with different choices (in the module, or between the module and the default
   activation), a required role that the application does not have or whose arguments the role
   does not take.
2. It parses the command line and checks it as described above. The roles that `requiredRoles`
   lists are added after those of the command line; a role that the command line names too is
   launched once, with the arguments from there.
3. It builds the activation: `defaultActivation`, with every choice of `-u` replacing the default
   on its axis. The axes of the application are those that its definitions are tagged with and
   those of the default activation.
4. It plans the roles of the launch as the roots of one plan, under that activation. What several
   roles need exists once; what none of them needs is not planned and not constructed. A plan that
   cannot be made ends the launch with the `PlanningError` of the core, which lists every defect.
5. It constructs the components of the plan, the roles among them, with `produceAsync`: components
   that do not depend on each other are made at once.
6. It runs the tasks, one after another, in the order of the command line.
7. It starts the services, in the order of the command line, each when the one before it runs. A
   launch without services ends here.
8. It waits until its signal is aborted or a component asks for the end through the
   `ShutdownInitiator`.
9. It stops the services in the reverse order of their start, one after another.
10. It releases what was acquired, in the reverse order of the plan (`locator.close()`).

Tasks come before services whatever the order on the command line: `:api :migrate` migrates first.

What happens when something fails:

| Failure | What the launcher does | `run` is rejected with |
| --- | --- | --- |
| The signal is aborted already when step 5 is due | constructs nothing | `interrupted before the components were constructed: ...` |
| A provider throws or its promise is rejected (step 5) | the core releases what was acquired | the `ProvisioningError` of the core, with the key and the binding |
| `start` of a task throws or its promise is rejected (step 6) | runs no further task, starts no service, releases | `the task :name failed: ...` |
| The signal is aborted when the next task is due | the same | `interrupted before the task :name: ...` |
| `start` of a service throws or its promise is rejected (step 7) | starts no further service, stops those that run, releases | `the service :name failed to start: ...` |
| The signal is aborted while services start | starts no further service, stops those that run, releases | nothing: the promise is fulfilled |
| A stop function throws or its promise is rejected (step 9) | stops the others all the same, releases | `the service :name failed to stop: ...`, for every such service |
| A release fails (step 10) | runs the other releases all the same | the `ReleaseError` of the core, which lists the releases |
| `initiate(cause)` with a cause | steps 9 and 10 | `shutdown initiated by the application: ...` |
| The log cannot be written: the function that receives it, the clock, or the logger that the application binds throws | goes on as if nothing had happened | `the log of the launch could not be written: ...`, for the first such failure |

Planning and provisioning errors are those of the core, as they are. Everything else in the table
is a `LaunchError`. One launch has one error: `failures` lists everything that failed, in the
order in which it happened, each as `{ phase, role, cause }`, and `cause` is the cause of the
first. The phases are `interrupt`, `task`, `start`, `stop`, `release`, `shutdown` and `log`; `role`
is the name of the role, or `undefined` where the failure is not that of a role. At the level
`debug` the log has every failure with the stack of its cause, which the message of the error
lacks.

Two of the failures can happen at any moment of a launch. The cause that a component gives to
`initiate` is a failure from the moment it is given, also when that is while a task runs, while
the services are stopped or while the components are released; what the launch does next is as
described under steps 8 to 10. And the log is best effort: what its sink throws, or the promise it returns is
rejected with, never changes what the launcher does, so no service is left running and no failure
of a role is lost because a line could not be written; the first such failure of a launch is
reported at its end, whichever logger it came from, and the later ones are dropped.

When a launch ends with the `PlanningError` or the `ProvisioningError` of the core, that error is
all there is: a cause that was given, or a log that failed, before the components were constructed
is not reported beside it.

Services are stopped and components released whatever happened to the signal: stop functions and
releases do not receive it. A signal that is aborted while the last task runs or after it, with no
service to start, changes nothing: the work was done.

`run` reads and writes nothing of the process. What it is not given is absent:

| Option of `run` | Meaning | Without it |
| --- | --- | --- |
| `signal` | aborted to ask the launch to end; the roles receive it | nothing from outside ends the launch; the roles receive a signal that is never aborted, made with the `AbortController` of the environment |
| `output` | a function that receives what the roles print | that is discarded |
| `colors` | tells the roles that the output shows ANSI colours | no colours |
| `log` | a function that receives the log of the launcher, a line with its end per call; if it returns a promise, a rejection counts like an exception | the log is discarded |
| `clock` | tells the time of a log record | the time of the system |
| `exitImmediately` | stops the services as soon as all of them have started | the launch waits as in step 8 |

`runMain(app)` is `run` for a program of Node: the command line is that of the process, and SIGINT
and SIGTERM abort the signal. A signal that follows the first within half a second
(`SIGNAL_REPETITION_MS`) repeats that request and is ignored: a terminal sends Ctrl-C to every
process of the foreground group, and a parent such as npm passes it on once more, so one request
arrives as two signals. A later signal ends the process at once, with the status 130 for SIGINT
and 143 for SIGTERM; `runMain` exits itself and does not leave this to the default effect of the
signal, which the first process of a container does not have. Whoever wants to force the end
presses Ctrl-C again after that half second. What the roles print goes to the standard output and the log to the
standard error; colours are on when the standard output is a terminal, `NO_COLOR` is empty or
absent and `TERM` is not `dumb`. The process stays alive while the launch runs, whatever its roles
hold: a promise that waits does not keep a process of Node alive. When the launch is over and what
was written has left the process, the process exits with status 0, or with status 1 after the
message of the error was printed to the standard error. `runMain` is the only part of the package
that uses the process; it fails with a `DistageError` where there is none.

## What the launcher provides

The launcher adds these components to the module of the application. A binding of the application
for the same key replaces the launcher's.

| Key | Content |
| --- | --- |
| `RoleAppArgs` | the parsed command line, with the options of the application in `globalParameters` and the required roles after those that were named |
| `RolesInfo` | the roles of the application (`available`, sorted by name) and those of this launch (`required`) |
| `ActivationInfo` | the axes of the application with their choices |
| `AppInfo` | the name and the version of the application |
| `ShutdownInitiator` | ends the application from the inside: `initiate(cause?)`. Only the first call counts; a cause other than `undefined` makes the launch fail with it, whenever it is given |
| `Logger` | the logger that `-ll` and `-lf` configure, which the launcher itself logs with. It does not throw: what its sink throws is a failure of the launch |
| `Output` | where roles print what they are asked for: `write(text)`, `line(text)`, and `colors` |
| `ParserSchema` | the description of the command line that `:help` prints |

`RoleAppArgs` and `ParserSchema` are the types of the entry point `cli`; this entry point exports
them again together with their keys, so one import gives both. `Logger`, `Output` and
`ShutdownInitiator` are interfaces with keys of the same names.

The log and the output of the roles are apart, so the output of a task can be piped. An
application that binds a `Logger` of its own gets that one in its components; the launcher keeps
logging with its own.

`Logger` is an interface of this package and not a logging library: `log(level, message, fields?)`,
a method per level, and `enabled(level)`. `createLogger({ level, clock, write })` makes one from a
function that receives the records, which is also how an application adapts the library it uses.
The two formats are functions of a record:

```text
time=2026-12-06T12:00:00.000Z level=INFO msg="Task finished" task=seed
{"time":"2026-12-06T12:00:00.000Z","level":"INFO","msg":"Task finished","task":"seed"}
```

In the text format a string is written as it is; numbers, booleans, `null` and `undefined` by
their names; an error as its name and message, and an error of this library as its message alone,
which says what it is; an array as its elements between brackets; anything else as JSON. A key or a value that is empty or has a space, a quote, an equals sign or a control
character is quoted as a JSON string. In the JSON format a field that is named like one of the
three parts of a record is written after them, and the line then has the name twice.

## Bundled roles

The module `bundledRoles` holds three roles for an application to include
(`module.append(bundledRoles)`).

| Role | What it does |
| --- | --- |
| `:help` | prints the options of the launcher and of the application, every role with its options, and the axes with their choices |
| `:all-tasks` | runs every task of the application, in the order of their declaration |
| `:all-roles` | starts every service of the application, in the order of their declaration, and stops them in reverse |

`:all-tasks` and `:all-roles` hand their own arguments to every role they run, without comparing
them with what the role declares. As they declare no options themselves, only free arguments can be
handed on. A role that the command line names as well runs twice. The bundled roles are not among
the roles that `:all-tasks` and `:all-roles` run. A role with several conditional bindings runs
once, and a role that has no binding under the activation is left out. While an axis that a
binding of a task is tagged with has no choice, `:all-tasks` cannot be planned, and likewise
`:all-roles` with the services: it cannot be said which roles there are.

They run their roles as the launcher runs the roles of a command line: a task that fails ends
`:all-tasks`, a service that fails to start ends `:all-roles` after those that run were stopped,
and an aborted signal keeps both from starting the next role. The failure of a role is the cause
of the failure of `:all-tasks` or `:all-roles`, as a `LaunchError` of its own. Both log the roles
they run with the `Logger` of the application.

## Checking the wiring

`app.check(config)` verifies in a test that the roles can be assembled under every activation. It
constructs nothing and starts nothing.

```ts
it('is wired', () => {
  app.check({
    roles: '* -experimental',                  // all roles but one
    excludeActivations: 'repo:dummy world:real', // a combination that is not supported
  }).orThrow();
});
```

| Field | Syntax |
| --- | --- |
| `roles` | `*` or nothing: all roles. `role1 role2`: these; a name may have its colon. `* -role1 -role2`: all but these. |
| `excludeActivations` | combinations separated by `\|`; the choices of one combination separated by spaces. A combination of several choices forbids them together, not each of them. |
| `allowUnused`, `budget`, `provided` | passed on to `Injector.verify`. A key that is `provided` counts as bound for the check only: a launch has it when the module binds it. |

The selected roles are the roots of one verification, with the meaning and the result of
`Injector.verify`: every distinct defect with an activation that shows it, and the bindings that no
permitted activation selects. The module that is verified is the one that a launch plans, with
what the launcher provides in it. The default activation and the required roles play no part in
what is verified: every activation is checked, for the roles that the configuration selects.

`check` throws a `DefinitionError` for a selection or an exclusion that it cannot understand, with
the roles or the axes there are, and for the mistakes in declarations that a launch reports in its
first step.

The syntax of the two fields is that of upstream's `PlanCheckConfig`.

## Testing a role application

`run` takes the command line as a list and everything else as options, so a test launches the
application as a user does:

```ts
let output = '';
await app.run(['-u', 'repo:dummy', ':seed', 'alice:100'], {
  output: text => { output += text; }, // what the roles print
  exitImmediately: true,               // stop the services as soon as they have started
});
```

Without `exitImmediately` a launch with services ends when its signal is aborted. With `log` and a
`clock` that stands still the log of a launch is a text that a test can compare. A `RoleApp` is an
immutable value; `app.with({ module: app.definition.module.overriddenBy(fakes) })` is the
application with some components replaced, and the original is unchanged. The same value runs any
number of times, also at the same time.

## An example

```ts file=examples/roles.ts
import { Activation, Axis, ModuleDef, Reflected } from '@izumi-framework/izumi-chibi-ts';
import { type EntrypointArgs, ParserDef, findValue } from '@izumi-framework/izumi-chibi-ts/cli';
import { type CommandLineError, Output, RoleApp, type RoleService, type RoleTask, type StopService, bundledRoles, makeService, makeTask, runMain } from '@izumi-framework/izumi-chibi-ts/roles';

// ---- the components: orders, kept in a database or in memory ----

class Orders {
  private readonly placed: string[] = [];
  constructor(readonly store: string) {}
  place(customer: string, amount: number): string {
    this.placed.push(customer);
    return `order ${this.placed.length} for ${customer}: ${amount}, kept in ${this.store}`;
  }
  get count(): number {
    return this.placed.length;
  }
}

const Repo = Axis.of('repo', ['prod', 'dummy']);

const components = new ModuleDef()
  .make(Orders).tagged(Repo, 'prod').from().resource(
    [],
    () => {
      console.log('connect to the database');
      return new Orders('the database');
    },
    () => console.log('disconnect from the database'),
  )
  .make(Orders).tagged(Repo, 'dummy').from().func([], () => new Orders('memory'));

// ---- :seed, a task: it does its work and ends ----

@Reflected(Orders, Output)
class Seed implements RoleTask {
  constructor(private readonly orders: Orders, private readonly out: Output) {}

  // the free arguments of the role are orders, each as customer:amount
  start(args: EntrypointArgs): void {
    for (const order of args.freeArgs) {
      const [customer, amount] = order.split(':');
      if (customer === undefined || !Number.isInteger(Number(amount))) {
        throw new Error(`${JSON.stringify(order)} is not an order: customer:amount expected`);
      }
      this.out.line(this.orders.place(customer, Number(amount)));
    }
  }
}

// ---- :api, a service: it runs until the application is stopped ----

const apiOptions = new ParserDef();
const listen = apiOptions.arg('listen', 'l', 'the address to listen on (127.0.0.1:8080 by default)', '<host:port>');

@Reflected(Orders, Output)
class Api implements RoleService {
  constructor(private readonly orders: Orders, private readonly out: Output) {}

  // returns once the service runs, with the function that stops it
  start(args: EntrypointArgs): StopService {
    const address = findValue(args, listen)?.value ?? '127.0.0.1:8080';
    this.out.line(`serving ${this.orders.count} orders on ${address}`);
    return () => this.out.line('stopped serving');
  }
}

// ---- the application: a role is declared like the component it is, with the name it is launched by ----

const seed = makeTask(new ModuleDef(), Seed, { id: 'seed', doc: 'place the orders given as customer:amount', freeArgs: true }).from().type(Seed);
const api = makeService(new ModuleDef(), Api, { id: 'api', doc: 'serve the orders until the application is stopped', options: apiOptions }).from().type(Api);

const shop = new RoleApp({
  name: 'shop',
  version: '1.0',
  module: components.append(seed, api, bundledRoles), // bundledRoles: :help, :all-tasks, :all-roles
  defaultActivation: Activation.of(Repo.is('dummy')),
});

if (process.argv.length > 2) {
  // As a program: the command line is that of the process, SIGINT and SIGTERM stop the services,
  // and the exit status tells whether the launch went well.
  //
  //   node roles.js -u repo:prod :seed alice:100 :api --listen=:8080
  await runMain(shop);
} else {
  const print = (text: string): void => {
    process.stdout.write(text);
  };

  // every role under every activation, without constructing anything
  console.log(shop.check().toString());

  // One launch. The task runs before the service, whatever the order on the command line, and
  // both use one database. `exitImmediately` stops the services as soon as they have started.
  await shop.run(['-u', 'repo:prod', ':api', '--listen=:8080', ':seed', 'alice:100', 'bob:200'], { output: print, exitImmediately: true });

  // the log of the launcher, with a clock that stands still
  await shop.run([':seed', 'carol:5'], { output: print, log: print, clock: () => new Date(Date.UTC(2026, 11, 6, 12)) });

  // a command line that is refused: every reason is listed, and nothing was constructed
  try {
    await shop.run(['-u', 'repo:staging', ':seed', '--force', ':migrate']);
  } catch (error) {
    console.log((error as CommandLineError).message);
  }

  await shop.run([':help'], { output: print });
}
```

It prints:

```text output=examples/roles.output.txt
distage: [RunAllRoles, RunAllTasks, Api, Help, Seed] can be planned under every activation (14 cases examined)
connect to the database
order 1 for alice: 100, kept in the database
order 2 for bob: 200, kept in the database
serving 2 orders on :8080
stopped serving
disconnect from the database
time=2026-12-06T12:00:00.000Z level=INFO msg="Application is about to start" name=shop version=1.0
time=2026-12-06T12:00:00.000Z level=INFO msg=Roles launching=[seed] available="[all-roles all-tasks api help seed]"
time=2026-12-06T12:00:00.000Z level=INFO msg="Planning finished" activation={repo:dummy} steps=3
time=2026-12-06T12:00:00.000Z level=INFO msg="Going to run tasks" tasks=1
time=2026-12-06T12:00:00.000Z level=INFO msg="Task is about to start" task=seed
order 1 for carol: 5, kept in memory
time=2026-12-06T12:00:00.000Z level=INFO msg="Task finished" task=seed
time=2026-12-06T12:00:00.000Z level=INFO msg="No services to run, exiting..."
time=2026-12-06T12:00:00.000Z level=INFO msg="Application finished"
the command line has 3 problems:
  1. unknown choice "staging" of the axis "repo" (choices: prod, dummy)
  2. unknown roles: migrate
  3. the arguments of the role :seed: unknown option "force"

Available roles:
[ ] all-roles, service RunAllRoles (at …)
[ ] all-tasks, task RunAllTasks (at …)
[ ] api, service Api (at …)
[ ] help, task Help (at …)
[ ] seed, task Seed (at …)

Try ':help' to get application specific help
shop 1.0

General commandline format:

  * shop [launcher options] [:role-name [role options] -- <role-args>]

  Options:
  
    -ll {trace|debug|info|warn|error|critical}, --log-level-root={trace|debug|info|warn|error|critical}
        root log level
    
    -lf {text|json}, --log-format={text|json}
        log format
    
    -u <axis>:<choice>, --use=<axis>:<choice>
        activate a choice on functionality axis

Notes:

  * Example:

    shop :help :my-role -- my-role-arg :role2

Available functionality choices:

  - repo: prod, dummy

:all-roles <args>

  run all services of the application (but not the bundled ones), each with these arguments

:all-tasks <args>

  run all tasks of the application (but not the bundled ones), each with these arguments

:api [options]

  serve the orders until the application is stopped

  Options:
  
    -l <host:port>, --listen=<host:port>
        the address to listen on (127.0.0.1:8080 by default)

:help

  show commandline help

:seed <args>

  place the orders given as customer:amount

```

## Differences from upstream

| | Upstream | Here | Why |
| --- | --- | --- | --- |
| Where roles come from | plugins found by scanning the classpath | the module that the application composes | there is no classpath to scan, and an explicit module is what the rest of the library works with |
| Declaring a role | `makeRole[T]` | `makeTask` and `makeService` | the kind of a role is part of its declaration, and the compiler checks it |
| A service | a resource in the effect type of the application | `start` returns a stop function | there are no effect types; a stop function is what a resource is in this library |
| Configuration | `-c`, a configuration per role, `:configwriter` | none; an application declares options of its own | configuration binding is not ported; it needs a decision on the format first |
| Undeclared options, unaccepted free arguments | ignored (listed as to do in `ParserSchema.scala`) | errors | a mistyped option should not pass silently |
| Unknown log level or format | falls back to the default | error | the same reason |
| Unknown axis or choice of `-u` | error, unless a system property says to ignore it | error | no switch was asked for |
| Logging | logstage | an interface with a text and a JSON format | a launcher should not choose the logging library of an application |
| Standard axes | `Mode`, `Repo`, `World`, `Scene`, with production defaults | none; `defaultActivation` | the axes of an application are its own |
| Ending from the inside | an initiator without arguments | `initiate(cause?)`, and a cause makes the launch fail | a component that gives up needs a way to say why |
| Customising the launcher | overriding the bindings it is built from | the definition of a `RoleApp` and the options of `run` | the launcher is small enough to be a value |
| The wiring check | `PlanCheck`, with the semantics of the upstream verifier | `app.check`, with the exact verification of this library | see [activation-semantics.md](activation-semantics.md) |

The same as upstream: the grammar of the command line and its parse results, the layout of the help
text, the three options of the launcher, the bundled roles and their names, tasks before services,
each in the order of the command line, the reverse order of stopping, and the exit status 1 after
a failure.

## Differences from Gore

The behaviour is that of Gore's `docs/roles.md` except for what this table lists.

| | Gore | Here | Why |
| --- | --- | --- | --- |
| Declaring a role | `roles.MakeTask[T](descriptor)`, a definition for `ModuleOf` | `makeTask(module, key, descriptor)`, a step of the definition DSL of a module | modules are built by chained calls here, and a key may be a token |
| What a role is given | a `context.Context`, also when it is stopped | an `AbortSignal` when it starts; stop functions and releases take nothing | Gore stops and releases with a context that has not ended, which carries nothing that would have to be handed over here |
| What `start` gives back | `(stop, err)`; `nil` for nothing to stop | a function or nothing, and what else it gives is not looked at | the meaning of `void` in TypeScript |
| A request to end during construction | `Produce` looks at the context between two steps | the launcher looks at the signal before construction and before the first task | `produceAsync` takes no signal |
| A refused command line | the first problem, as an error value | a `CommandLineError` with every problem | the core lists everything too |
| What fails in a launch | errors joined into one | a `LaunchError` with a list of `{ phase, role, cause }` | a test and a caller can tell what failed without reading a message |
| Mistakes in declarations | the error of `Run`, or an invalid report of `Check` | a `DefinitionError` thrown by `run` and by `check`, with every mistake | it is the error of the core for mistakes in definitions, and `VerificationResult` has no invalid state |
| A required role that does not exist, or with arguments that it does not take | reported like a mistake of the command line | a `DefinitionError` | the user of the program did not type it |
| Bindings of one role with different kinds or descriptors | the first one counts | a mistake | which command line the role has must not depend on the order of bindings |
| `-ll` or `-lf` twice with different values | the first one counts | refused | as two choices on one axis are |
| The advice to try `:help` | under every problem with options | only where the application has that role | the advice should lead somewhere |
| The list of roles in a message | `name, kind key, defined at file:line` | `name, kind key (at file:line:column)` | the form of a position in the messages of the core |
| The logger | `*slog.Logger` | the interface `Logger` of this package, made by `createLogger` | there is no structured logger in the standard library |
| A log that cannot be written | `slog` drops the write | the first failure is a failure of the launch, reported at its end; the launch goes on meanwhile | the log goes to a function of the caller, and what that throws must not go unnoticed |
| A second signal | has its default effect | within half a second of the first it is ignored; later `runMain` exits with the status 130 or 143 | one Ctrl-C arrives twice under npm; the first process of a container has no default effect |
| One component under two role names, or with a definition that does not declare the role | not examined | a mistake | the name would launch a component that was declared as something else |
| Where roles print | an `io.Writer` with `Colors` | `Output` with `write`, `line` and `colors`; `run` hands the text to a function | the language has no writer that is not one of a runtime |
| A panic in a role | a `PanicError` with the stack | the thrown value is the cause as it is; the log has its stack at the level `debug` | exceptions are the errors of the language |
| `:all-tasks` and `:all-roles` | start their roles without a word and whatever the context says | log each role, and start no further one after the signal was aborted | they run roles with the code that the launcher runs them with |
| The entry point of a program | `roles.Main(app)` | `runMain(app)`, which also keeps the process alive and waits for the streams before it exits | a process of Node ends when nothing is pending, and may exit before its output was written |

## Limits

- The launcher could not be compared with the Scala implementation by recording, as the parser
  was: upstream needs an effect type, configuration and its logger to run. The tests that Gore
  transcribed from upstream's `RoleAppTest` are carried over instead, with Gore's own.
- There are no configuration files.
- An option cannot be declared as required or as repeatable: a role reads the first value with
  `findValue` or all of them with `findValues`.
- `:all-tasks` and `:all-roles` do not check the arguments they hand on.
- Construction is not interrupted: a signal that is aborted while components are made takes effect
  when they are all made.
- Nothing bounds the time of `start`, of a stop function or of a release. A role that does not
  return keeps the launch from going on, and a service that does not stop keeps it from ending; in
  a program a signal that comes more than half a second after the first ends the process.
- `run` does not keep a process of Node alive while it waits; `runMain` does.
- `runMain` does not handle a standard output or a standard error that was closed by its reader or
  cannot be written to: Node reports the failed write (`EPIPE`, `ENOSPC`) as an uncaught error and
  the process ends with the services not stopped.
- With `-lf json` the message of a failed launch is still printed as plain text after the log, and
  the JSON records have the failures only at the level `debug`.
- The options of an application and of a role are `ParserDef` objects, which can still be changed
  after they were handed over. They are read anew by every launch and every check.
