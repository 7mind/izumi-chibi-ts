import type { SubcontextDefinition } from '../model/binding.js';
import { DistageError } from '../model/errors.js';
import { type AnyKey, DIKey, KeyMap, type TypeOf } from '../model/key.js';
import type { Plan } from '../planner/plan.js';
import { executeAsync, executeSync, useAsync, useSync } from './execute.js';
import type { Locator } from './locator.js';

/** What every run of a subcontext shares. */
export interface SubcontextCore {
  readonly key: DIKey<unknown>;
  readonly definition: SubcontextDefinition;
  readonly plan: Plan;
  /** the locator in which the subcontext was made */
  readonly parent: Locator;
}

/**
 * A part of an object graph that is produced, used and released many times: once per request,
 * per job, per session. Every run has components of its own and can use those of the locator in
 * which the subcontext was made.
 *
 *     const handlers = locator.get(DIKey.subcontext(Handler));
 *     await handlers.provide(Request, request).runAsync(handler => handler.handle());
 *
 * The plan of the runs was made, and can be verified, together with the plan of everything else.
 */
export class Subcontext<out T> {
  /** @internal subcontexts are made by executing a plan */
  constructor(
    private readonly core: SubcontextCore,
    private readonly given: readonly (readonly [DIKey<unknown>, unknown])[],
  ) {
    Object.freeze(this);
  }

  /** The subcontext with the component of a local dependency for its runs. This one is unchanged. */
  provide<K extends AnyKey>(key: K, value: TypeOf<K>): Subcontext<T> {
    const local = DIKey.from(key);
    if (!this.core.definition.locals.some(declared => declared.equals(local))) {
      throw new DistageError(`distage: ${this.core.key}: ${local} is not declared as a local dependency; declared: [${this.core.definition.locals.join(', ')}]`);
    }
    if (this.given.some(([given]) => given.equals(local))) {
      throw new DistageError(`distage: ${this.core.key}: the local dependency ${local} is given twice`);
    }
    return new Subcontext(this.core, [...this.given, [local, value]]);
  }

  private preset(): KeyMap<unknown> {
    const preset = new KeyMap<unknown>();
    for (const [key, value] of this.given) {
      preset.set(key, value);
    }
    return preset;
  }

  /**
   * Produces the component with the synchronous executor, passes it to the function, releases
   * what the run acquired and returns what the function returned.
   */
  run<R>(fn: (value: T) => R): R {
    const child = executeSync(this.core.plan, this.core.parent, this.preset(), this.core.key);
    return useSync(child, () => fn(child.get(this.core.definition.result) as T));
  }

  /** {@link run} for subcontexts with asynchronous providers or releases, and for asynchronous functions. */
  async runAsync<R>(fn: (value: T) => R): Promise<Awaited<R>> {
    const child = await executeAsync(this.core.plan, this.core.parent, this.preset(), this.core.key);
    return useAsync(child, () => fn(child.get(this.core.definition.result) as T));
  }
}
