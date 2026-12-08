/**
 * The execution of plans. There is one description of what a step does and two drivers of it:
 * the synchronous one runs the steps in order and refuses a provider that returns a promise; the
 * asynchronous one awaits providers and runs steps that do not depend on each other at once.
 *
 * Both record what a provider acquired before anything else can fail, and after a failure both
 * release everything that was acquired, in the reverse order of the plan.
 */
import { isPromiseLike } from '../model/async.js';
import type { Binding } from '../model/binding.js';
import { DistageError, ProvisioningError, type ProvisioningFailure, type ReleaseFailure, ReleaseError, thrownIs } from '../model/errors.js';
import type { DIKey, KeyMap } from '../model/key.js';
import { type Acquired, PendingRelease } from '../model/lifecycle.js';
import type { Provider } from '../model/provider.js';
import type { Plan, PlanStep } from '../planner/plan.js';
import { Locator, type LocatorState, newLocatorState, releaseAll, releaseAllSync } from './locator.js';
import { Subcontext } from './subcontext.js';

/** A provider of the synchronous driver that returned a promise, with the place of its call. */
interface LateArrival {
  readonly promise: PromiseLike<Acquired<unknown>>;
  readonly step: number;
  readonly call: number;
}

/** The failure of one provider call. */
class CallFailure {
  constructor(
    readonly binding: Binding | undefined,
    readonly cause: unknown,
    /** synchronous driver only: the provider is still running */
    readonly late: LateArrival | undefined,
    /** synchronous driver only: a release that the failure started is still running */
    readonly unawaited: boolean,
  ) {}
}

interface Execution {
  readonly plan: Plan;
  readonly locator: Locator;
  readonly state: LocatorState;
}

/** Checks what must hold before the first provider runs, and places what comes from outside. */
function prepare(plan: Plan, parent: Locator | undefined, preset: KeyMap<unknown>, owner: DIKey<unknown> | undefined): Execution {
  const who = owner === undefined ? 'distage' : `distage: ${owner}`;
  if (parent !== undefined && parent.closed) {
    throw new DistageError(`${who}: the parent locator is closed`);
  }
  const state = newLocatorState(plan.steps.length);
  plan.steps.forEach((step, index) => {
    if (step.kind === 'local') {
      if (!preset.has(step.key)) {
        throw new DistageError(`${who}: the local dependency ${step.key} is not given: use provide(...)`);
      }
      state.instances[index] = preset.get(step.key);
      state.present[index] = true;
    } else if (step.kind === 'import' && (parent === undefined || !parent.has(step.key))) {
      throw new DistageError(`${who}: the plan imports ${step.key}, which the parent locator does not have`);
    }
  });
  return { plan, locator: new Locator(plan, parent, state), state };
}

function lookup(execution: Execution, key: DIKey<unknown>): unknown {
  const index = execution.plan.indexOf(key);
  if (index !== undefined && execution.state.present[index] === true) {
    return execution.state.instances[index];
  }
  const parent = execution.locator.parent;
  if (parent !== undefined && parent.has(key)) {
    return parent.get(key);
  }
  throw new DistageError(`distage: internal error: ${key} is needed before it is made`);
}

/** The arguments of a provider. A modification receives the component so far in place of its own key. */
function argumentsOf(execution: Execution, binding: Binding, provider: Provider, current: { readonly value: unknown } | undefined): unknown[] {
  return provider.dependencies.map(dependency =>
    current !== undefined && dependency.equals(binding.key) ? current.value : lookup(execution, dependency));
}

function record(execution: Execution, step: number, call: number, key: DIKey<unknown>, acquired: Acquired<unknown>): unknown {
  if (acquired.release !== undefined) {
    execution.state.releases.push({ key, step, call, release: acquired.release });
  }
  return acquired.value;
}

function subcontextOf(execution: Execution, step: PlanStep): unknown {
  const binding = step.binding as Binding;
  if (binding.subcontext === undefined || step.subplan === undefined) {
    return undefined;
  }
  return new Subcontext({ key: step.key, definition: binding.subcontext, plan: step.subplan, parent: execution.locator }, []);
}

// ---- the synchronous driver ----

const NOT_AWAITED = 'is asynchronous and was not awaited: use produceAsync or runAsync';

/**
 * A provider that returned a promise where none can be awaited is still running, and may be using
 * what was acquired before it. Nothing is released under it: when it settles, what it acquired and
 * everything before it is released in the usual order. The failures of those releases have nowhere
 * to go: the call that could have reported them has returned.
 */
function releaseAfter(execution: Execution, key: DIKey<unknown>, late: LateArrival): void {
  Promise.resolve(late.promise)
    .then(
      acquired => {
        record(execution, late.step, late.call, key, acquired);
      },
      (error: unknown) => (thrownIs(error, PendingRelease) ? error.failures : undefined),
    )
    .then(() => releaseAll(execution.state))
    .then(undefined, () => undefined);
}

function callSync(execution: Execution, step: number, call: number, key: DIKey<unknown>, binding: Binding, current: { readonly value: unknown } | undefined): unknown {
  const provider = binding.provider as Provider;
  let acquired: Acquired<unknown> | PromiseLike<Acquired<unknown>>;
  try {
    acquired = provider.acquire(argumentsOf(execution, binding, provider, current));
  } catch (cause) {
    // a release that the failure started and that is asynchronous cannot be awaited here
    throw thrownIs(cause, PendingRelease) ? new CallFailure(binding, cause.cause, undefined, true) : new CallFailure(binding, cause, undefined, false);
  }
  if (isPromiseLike(acquired)) {
    const cause = new DistageError(`the provider of ${key} returned a promise: use produceAsync or runAsync; what was acquired so far is released when that promise settles`);
    throw new CallFailure(binding, cause, { promise: acquired, step, call }, false);
  }
  return record(execution, step, call, key, acquired);
}

function runStepSync(execution: Execution, index: number, step: PlanStep): void {
  let value: unknown;
  if (step.kind === 'make') {
    const binding = step.binding as Binding;
    value = binding.subcontext === undefined ? callSync(execution, index, 0, step.key, binding, undefined) : subcontextOf(execution, step);
    step.modifications.forEach((modification, m) => {
      value = callSync(execution, index, m + 1, step.key, modification, { value });
    });
  } else if (step.kind === 'set') {
    value = new Set(step.elements.map((element, e) =>
      element.weak === undefined ? callSync(execution, index, e, step.key, element, undefined) : lookup(execution, element.weak)));
  } else {
    return;
  }
  execution.state.instances[index] = value;
  execution.state.present[index] = true;
}

/** Executes a plan in the order of its steps. `owner` names a subcontext in messages. */
export function executeSync(plan: Plan, parent: Locator | undefined, preset: KeyMap<unknown>, owner: DIKey<unknown> | undefined): Locator {
  const execution = prepare(plan, parent, preset, owner);
  for (const [index, step] of plan.steps.entries()) {
    try {
      runStepSync(execution, index, step);
    } catch (thrown) {
      const failure: ProvisioningFailure = thrownIs(thrown, CallFailure)
        ? { key: step.key, binding: thrown.binding, cause: thrown.cause }
        : { key: step.key, binding: undefined, cause: thrown };
      if (thrownIs(thrown, CallFailure) && thrown.late !== undefined) {
        releaseAfter(execution, step.key, thrown.late);
        throw new ProvisioningError([failure], []);
      }
      const unawaited: ReleaseFailure[] = thrownIs(thrown, CallFailure) && thrown.unawaited
        ? [{ key: step.key, cause: new DistageError(`the release of ${step.key} ${NOT_AWAITED}`) }]
        : [];
      throw new ProvisioningError([failure], [...unawaited, ...releaseAllSync(execution.state)]);
    }
  }
  return execution.locator;
}

// ---- the asynchronous driver ----

/** A component on its way through asynchronous code: a promise would adopt a component that has a `then`. */
interface Made {
  readonly value: unknown;
}

async function callAsync(execution: Execution, step: number, call: number, key: DIKey<unknown>, binding: Binding, current: Made | undefined): Promise<Made> {
  const provider = binding.provider as Provider;
  let acquired: Acquired<unknown>;
  try {
    acquired = await provider.acquire(argumentsOf(execution, binding, provider, current));
  } catch (cause) {
    throw new CallFailure(binding, thrownIs(cause, PendingRelease) ? await cause.outcome() : cause, undefined, false);
  }
  return { value: record(execution, step, call, key, acquired) };
}

async function runStepAsync(execution: Execution, index: number, step: PlanStep): Promise<void> {
  let made: Made;
  if (step.kind === 'make') {
    const binding = step.binding as Binding;
    made = binding.subcontext === undefined ? await callAsync(execution, index, 0, step.key, binding, undefined) : { value: subcontextOf(execution, step) };
    for (const [m, modification] of step.modifications.entries()) {
      made = await callAsync(execution, index, m + 1, step.key, modification, made);
    }
  } else if (step.kind === 'set') {
    // the elements do not depend on each other: they are made at once and collected in their order
    const settled = await Promise.allSettled(step.elements.map(async (element, e): Promise<Made> =>
      element.weak === undefined ? callAsync(execution, index, e, step.key, element, undefined) : { value: lookup(execution, element.weak) }));
    const failures = settled.flatMap(result => (result.status === 'rejected' ? [result.reason as unknown] : []));
    if (failures.length > 0) {
      throw failures;
    }
    made = { value: new Set(settled.map(result => (result as PromiseFulfilledResult<Made>).value.value)) };
  } else {
    return;
  }
  execution.state.instances[index] = made.value;
  execution.state.present[index] = true;
}

/**
 * Executes a plan, running the steps whose dependencies are complete at once. After a failure it
 * starts nothing new, waits for what is running, releases what was acquired and reports every
 * failure.
 */
export function executeAsync(plan: Plan, parent: Locator | undefined, preset: KeyMap<unknown>, owner: DIKey<unknown> | undefined): Promise<Locator> {
  return new Promise<Locator>((resolve, reject) => {
    const execution = prepare(plan, parent, preset, owner);
    const steps = plan.steps;
    const waiting = steps.map(step => step.dependencies.length);
    const dependents: number[][] = steps.map(() => []);
    steps.forEach((step, index) => {
      for (const dependency of step.dependencies) {
        (dependents[plan.indexOf(dependency) as number] as number[]).push(index);
      }
    });
    const failures: (ProvisioningFailure & { readonly step: number })[] = [];
    let running = 0;
    let remaining = steps.length;

    const settle = (): void => {
      if (running > 0) {
        return;
      }
      if (failures.length === 0) {
        if (remaining === 0) {
          resolve(execution.locator);
        } else {
          reject(new DistageError('distage: internal error: the plan has steps that nothing can start'));
        }
        return;
      }
      failures.sort((a, b) => a.step - b.step);
      releaseAll(execution.state).then(cleanup => {
        reject(new ProvisioningError(failures.map(({ key, binding, cause }) => ({ key, binding, cause })), cleanup));
      }).then(undefined, reject);
    };
    const start = (index: number): void => {
      const step = steps[index] as PlanStep;
      running++;
      runStepAsync(execution, index, step).then(
        () => {
          running--;
          remaining--;
          if (failures.length === 0) {
            for (const dependent of dependents[index] as number[]) {
              waiting[dependent] = (waiting[dependent] as number) - 1;
              if (waiting[dependent] === 0) {
                start(dependent);
              }
            }
          }
          settle();
        },
        (thrown: unknown) => {
          running--;
          for (const one of Array.isArray(thrown) ? (thrown as unknown[]) : [thrown]) {
            failures.push(thrownIs(one, CallFailure)
              ? { step: index, key: step.key, binding: one.binding, cause: one.cause }
              : { step: index, key: step.key, binding: undefined, cause: one });
          }
          settle();
        },
      );
    };
    const initial = steps.flatMap((_, index) => (waiting[index] === 0 ? [index] : []));
    initial.forEach(start);
    settle();
  });
}

// ---- using a locator once ----

/** Calls the function and closes the locator, whatever the function does. */
export function useSync<R>(locator: Locator, fn: () => R): R {
  let result: R;
  try {
    result = fn();
  } catch (error) {
    closeSyncAfter(locator, error);
    throw error;
  }
  if (isPromiseLike(result)) {
    // The function is still running and may be using the components. As with a provider that
    // returns a promise, they are released when it has settled; those releases cannot be reported.
    Promise.resolve(result)
      .then(undefined, () => undefined)
      .then(() => locator.close())
      .then(undefined, () => undefined);
    throw new DistageError('distage: the function returned a promise: use runAsync; its components are released when that promise settles');
  }
  locator.closeSync();
  return result;
}

function closeSyncAfter(locator: Locator, error: unknown): void {
  try {
    locator.closeSync();
  } catch (releaseError) {
    throw thrownIs(releaseError, ReleaseError) ? new ReleaseError(releaseError.failures, { cause: error }) : releaseError;
  }
}

/** Calls the function, waits for it and closes the locator, whatever the function does. */
export async function useAsync<R>(locator: Locator, fn: () => R): Promise<Awaited<R>> {
  let result: Awaited<R>;
  try {
    result = await fn();
  } catch (error) {
    try {
      await locator.close();
    } catch (releaseError) {
      throw thrownIs(releaseError, ReleaseError) ? new ReleaseError(releaseError.failures, { cause: error }) : releaseError;
    }
    throw error;
  }
  await locator.close();
  return result;
}
