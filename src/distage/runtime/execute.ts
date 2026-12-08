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
import { DistageError, ProvisioningError, type ProvisioningFailure, ReleaseError } from '../model/errors.js';
import type { DIKey, KeyMap } from '../model/key.js';
import type { Acquired } from '../model/lifecycle.js';
import type { Provider } from '../model/provider.js';
import type { Plan, PlanStep } from '../planner/plan.js';
import { Locator, type LocatorState, newLocatorState, releaseAll, releaseAllSync } from './locator.js';
import { Subcontext } from './subcontext.js';

/** The failure of one provider call. */
class CallFailure {
  constructor(
    readonly binding: Binding | undefined,
    readonly cause: unknown,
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

/** A promise where none can be awaited: whatever it acquires is released when it arrives. */
function discard(late: PromiseLike<Acquired<unknown>>): void {
  late.then(
    acquired => {
      if (acquired.release !== undefined) {
        Promise.resolve().then(acquired.release).then(undefined, () => undefined);
      }
    },
    () => undefined,
  );
}

function callSync(execution: Execution, step: number, call: number, key: DIKey<unknown>, binding: Binding, current: { readonly value: unknown } | undefined): unknown {
  const provider = binding.provider as Provider;
  let acquired: Acquired<unknown> | PromiseLike<Acquired<unknown>>;
  try {
    acquired = provider.acquire(argumentsOf(execution, binding, provider, current));
  } catch (cause) {
    throw new CallFailure(binding, cause);
  }
  if (isPromiseLike(acquired)) {
    discard(acquired);
    throw new CallFailure(binding, new DistageError(`the provider of ${key} returned a promise: use produceAsync or runAsync`));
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
      const failure: ProvisioningFailure = thrown instanceof CallFailure
        ? { key: step.key, binding: thrown.binding, cause: thrown.cause }
        : { key: step.key, binding: undefined, cause: thrown };
      throw new ProvisioningError([failure], releaseAllSync(execution.state));
    }
  }
  return execution.locator;
}

// ---- the asynchronous driver ----

async function callAsync(execution: Execution, step: number, call: number, key: DIKey<unknown>, binding: Binding, current: { readonly value: unknown } | undefined): Promise<unknown> {
  const provider = binding.provider as Provider;
  let acquired: Acquired<unknown>;
  try {
    acquired = await provider.acquire(argumentsOf(execution, binding, provider, current));
  } catch (cause) {
    throw new CallFailure(binding, cause);
  }
  return record(execution, step, call, key, acquired);
}

async function runStepAsync(execution: Execution, index: number, step: PlanStep): Promise<void> {
  let value: unknown;
  if (step.kind === 'make') {
    const binding = step.binding as Binding;
    value = binding.subcontext === undefined ? await callAsync(execution, index, 0, step.key, binding, undefined) : subcontextOf(execution, step);
    for (const [m, modification] of step.modifications.entries()) {
      value = await callAsync(execution, index, m + 1, step.key, modification, { value });
    }
  } else if (step.kind === 'set') {
    // the elements do not depend on each other: they are made at once and collected in their order
    const settled = await Promise.allSettled(step.elements.map(async (element, e) =>
      element.weak === undefined ? callAsync(execution, index, e, step.key, element, undefined) : lookup(execution, element.weak)));
    const failures = settled.flatMap(result => (result.status === 'rejected' ? [result.reason as unknown] : []));
    if (failures.length > 0) {
      throw failures;
    }
    value = new Set(settled.map(result => (result as PromiseFulfilledResult<unknown>).value));
  } else {
    return;
  }
  execution.state.instances[index] = value;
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
      });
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
            failures.push(one instanceof CallFailure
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
    result.then(undefined, () => undefined);
    const error = new DistageError('distage: the function returned a promise, and its components are released already: use runAsync');
    closeSyncAfter(locator, error);
    throw error;
  }
  locator.closeSync();
  return result;
}

function closeSyncAfter(locator: Locator, error: unknown): void {
  try {
    locator.closeSync();
  } catch (releaseError) {
    throw releaseError instanceof ReleaseError ? new ReleaseError(releaseError.failures, { cause: error }) : releaseError;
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
      throw releaseError instanceof ReleaseError ? new ReleaseError(releaseError.failures, { cause: error }) : releaseError;
    }
    throw error;
  }
  await locator.close();
  return result;
}
