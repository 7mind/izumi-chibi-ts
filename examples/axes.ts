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
