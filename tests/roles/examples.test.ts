/**
 * The examples of package `roles` of Gore (`example_test.go`, `example_check_test.go`), as tests.
 */
import { describe, expect, it } from 'vitest';
import { type EntrypointArgs, ParserDef, findValue } from '../../src/cli/index.js';
import { Activation, Axis, DIKey, ModuleDef, Reflected } from '../../src/distage/index.js';
import { RoleApp, type RoleService, type RoleTask, ShutdownInitiator, type StopService, bundledRoles, makeService, makeTask } from '../../src/roles/index.js';
import { deferred } from '../support/async.js';

describe('the shop', () => {
  const printed: string[] = [];

  // a component that both roles use
  class Database {
    constructor(readonly name: string) {}
  }

  // a task: it does its work and ends
  @Reflected(Database)
  class Migrate implements RoleTask {
    constructor(private readonly db: Database) {}

    start(args: EntrypointArgs): void {
      printed.push(`migrate ${this.db.name} to version ${args.freeArgs.join(' ')}`);
    }
  }

  const apiOptions = new ParserDef();
  const listen = apiOptions.arg('listen', 'l', 'the address to listen on', '<host:port>');

  // a service: it runs until the application is stopped
  @Reflected(Database)
  class Api implements RoleService {
    constructor(private readonly db: Database) {}

    start(args: EntrypointArgs): StopService {
      printed.push(`serve ${this.db.name} on ${findValue(args, listen)?.value}`);
      return () => {
        printed.push('stop serving');
      };
    }
  }

  const Repo = Axis.of('repo', ['prod', 'dummy']);

  // the roles are declared next to the components they use
  const components = new ModuleDef()
    .make(Database).tagged(Repo, 'prod').from().resource(
      [],
      () => {
        printed.push('connect to postgres');
        return new Database('postgres');
      },
      () => {
        printed.push('disconnect from postgres');
      },
    )
    .make(Database).tagged(Repo, 'dummy').from().value(new Database('memory'));
  const migrate = makeTask(new ModuleDef(), Migrate, { id: 'migrate', doc: 'bring the schema to a version', freeArgs: true }).from().type(Migrate);
  const api = makeService(new ModuleDef(), Api, { id: 'api', doc: 'serve the API', options: apiOptions }).from().type(Api);
  const shop = new RoleApp({ name: 'shop', module: components.append(migrate, api, bundledRoles), defaultActivation: Activation.of(Repo.is('dummy')) });

  it('runs the roles that a command line names, with one database for both', async () => {
    printed.length = 0;
    await shop.run(['-u', 'repo:prod', ':migrate', '42', ':api', '--listen=:8080'], { exitImmediately: true });
    expect(printed).toEqual(['connect to postgres', 'migrate postgres to version 42', 'serve postgres on :8080', 'stop serving', 'disconnect from postgres']);
  });

  it('uses the default activation where the command line says nothing', async () => {
    printed.length = 0;
    await shop.run([':migrate', '7'], { exitImmediately: true });
    expect(printed).toEqual(['migrate memory to version 7']);
  });

  // TestTheExampleIsWired of Gore
  it('is wired: every role can be assembled under every activation', () => {
    printed.length = 0;
    expect(shop.check().orThrow().ok).toBe(true);
    expect(printed).toEqual([]);
  });
});

describe('the wiring check, as an example', () => {
  // a task that needs a mail server, which only one choice of an axis binds
  class Report implements RoleTask {
    constructor(readonly smtp: string) {}

    start(): void {}
  }

  it('finds a role that cannot be assembled under some activation, without running anything', () => {
    const Mail = Axis.of('mail', ['real', 'none']);
    const smtp = DIKey.of(String).named('smtp');
    const app = new RoleApp({
      module: makeTask(new ModuleDef(), Report, { id: 'report' }).from().type(Report, [smtp])
        .make(smtp).tagged(Mail, 'real').from().value('smtp.internal:25'),
    });
    const result = app.check();
    expect(result.ok).toBe(false);
    expect(result.issues.map(found => `${found.issue.kind} ${found.issue.key} under ${found.where}`)).toEqual(['missing-binding String@smtp under {mail:none}']);
    // the application is not meant to run without mail
    expect(app.check({ excludeActivations: 'mail:none' }).ok).toBe(true);
  });
});

describe('the shutdown initiator, as an example', () => {
  it('ends an application whose service says that its work is done', async () => {
    const printed: string[] = [];

    // a component ends the application through the ShutdownInitiator
    @Reflected(ShutdownInitiator)
    class Worker implements RoleService {
      constructor(private readonly shutdown: ShutdownInitiator) {}

      start(): StopService {
        const done = deferred<void>();
        setImmediate(() => {
          printed.push('work');
          this.shutdown.initiate(); // done: the application may end
          done.resolve();
        });
        return async () => {
          await done.promise;
          printed.push('stop');
        };
      }
    }

    const app = new RoleApp({ module: makeService(new ModuleDef(), Worker, { id: 'worker' }).from().type(Worker) });
    // the launcher waits until the worker says it is done
    await app.run([':worker']);
    expect(printed).toEqual(['work', 'stop']);
  });
});
