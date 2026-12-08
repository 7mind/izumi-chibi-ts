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
