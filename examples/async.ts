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
