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
