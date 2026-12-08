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
