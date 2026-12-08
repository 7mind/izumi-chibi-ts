// A program of a user of the published package. `tools/check-package.sh` installs the packed
// package and an old supported compiler into an empty directory, compiles this file there with
// library checking on and without the types of Node, and runs it.
import { Activation, Axis, DIKey, Functoid, Injector, Lifecycle, Marker, ModuleDef, Reflected, type Locator, type Subcontext } from '@izumi-framework/izumi-chibi-ts';
import { parse, ParserDef } from '@izumi-framework/izumi-chibi-ts/cli';
import { RoleApp, type RoleTask, bundledRoles, makeTask } from '@izumi-framework/izumi-chibi-ts/roles';

class Config { constructor(readonly dsn: string) {} }
interface Repository { describe(): string }
const Repository = DIKey.token<Repository>('Repository');
class Postgres implements Repository {
  constructor(readonly config: Config) {}
  describe(): string { return this.config.dsn; }
  close(): void {}
}
@Reflected(Repository)
class Service { constructor(readonly repository: Repository) {} }
class Request { constructor(readonly id: number) {} }
const Repo = Axis.of('repo', ['prod', 'dummy']);
const marker = new Marker<number>('n');
const module = new ModuleDef()
  .make(Config).from().value(new Config('x'))
  .make(Repository).tagged(Repo, 'prod').from().resource([Config], c => new Postgres(c), pg => pg.close())
  .make(Repository).tagged(Repo.is('dummy')).marked(marker, 1).from().lifecycle([Config], c => Lifecycle.make(() => new Postgres(c), pg => pg.close()))
  .make(Service).from().type(Service)
  .many(Service).from().ref(Service)
  .modify(Config).by([], c => c)
  .makeSubcontext(Service).localDependency(Request).from().module(new ModuleDef().make(Service).from().functoid(Functoid.fromConstructor(Service, [Repository])));
const injector = new Injector();
const locator: Locator = injector.produce(module, [Service, DIKey.subcontext(Service), DIKey.set(Service)], { activation: Activation.of(Repo.is('prod')) });
const service: Service = locator.get(Service);
const sub: Subcontext<Service> = locator.get(DIKey.subcontext(Service));
const n: number = sub.provide(Request, new Request(1)).run(s => s.repository.describe().length);
export function rejectedByTheCompiler(): void {
  // @ts-expect-error not a choice
  Repo.is('staging');
  // @ts-expect-error wrong type
  new ModuleDef().make(Config).from().value(1);
}
class Hello implements RoleTask {
  start(): void {}
}
const app = new RoleApp({ name: 'consumer', module: makeTask(new ModuleDef(), Hello, { id: 'hello' }).from().type(Hello).append(bundledRoles) });
const wired: boolean = app.check().ok;
const def = new ParserDef();
(globalThis as unknown as { console: { log(...a: unknown[]): void } }).console.log(service.repository.describe(), n, injector.verify(module, [Service]).ok, parse(['-x', ':r']).ok, def.isEmpty(), wired);
locator.closeSync();
