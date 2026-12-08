import { isPromiseLike } from '../model/async.js';
import { DistageError, LocatorError, ReleaseError, type ReleaseFailure } from '../model/errors.js';
import { type AnyKey, DIKey, type TypeOf } from '../model/key.js';
import type { Plan } from '../planner/plan.js';

/** Something to release, with its place in the plan: releases run in the reverse order of the plan. */
export interface Release {
  readonly key: DIKey<unknown>;
  /** the position of the step in the plan, and of the call within the step */
  readonly step: number;
  readonly call: number;
  readonly release: () => unknown;
}

/** What a locator holds. The executor of a plan fills it; the locator reads it and releases. */
export interface LocatorState {
  /** per step of the plan: the component, where `present` says there is one */
  readonly instances: unknown[];
  readonly present: boolean[];
  readonly releases: Release[];
  closing: Promise<void> | undefined;
  closed: boolean;
  /** every release has run */
  released: boolean;
}

export function newLocatorState(steps: number): LocatorState {
  return { instances: new Array<unknown>(steps), present: new Array<boolean>(steps).fill(false), releases: [], closing: undefined, closed: false, released: false };
}

/** The releases of a state, last acquired first by the order of the plan; the state is left without them. */
function takeReleases(state: LocatorState): Release[] {
  const releases = state.releases.splice(0);
  return releases.sort((a, b) => (a.step !== b.step ? b.step - a.step : b.call - a.call));
}

/** Runs every release in order and waits for each; returns the ones that failed. */
export async function releaseAll(state: LocatorState): Promise<ReleaseFailure[]> {
  state.closed = true;
  const failures: ReleaseFailure[] = [];
  for (const { key, release } of takeReleases(state)) {
    try {
      await release();
    } catch (cause) {
      failures.push({ key, cause });
    }
  }
  state.released = true;
  return failures;
}

/** Runs every release in order without waiting; a release that turns out to be asynchronous counts as failed. */
export function releaseAllSync(state: LocatorState): ReleaseFailure[] {
  state.closed = true;
  const failures: ReleaseFailure[] = [];
  for (const { key, release } of takeReleases(state)) {
    try {
      const released = release();
      if (isPromiseLike(released)) {
        // it runs to its end unobserved; its failure has nowhere to go
        Promise.resolve(released).then(undefined, () => undefined);
        failures.push({ key, cause: new DistageError(`the release of ${key} is asynchronous and was not awaited: use close() or runAsync()`) });
      }
    } catch (cause) {
      failures.push({ key, cause });
    }
  }
  state.released = true;
  return failures;
}

/**
 * The components that executing a plan produced. A locator owns them: closing it releases what
 * was acquired, in the reverse order of the plan.
 */
export class Locator {
  /** @internal locators are made by an injector */
  constructor(
    readonly plan: Plan,
    /** The locator that the components may depend on, if any. It must outlive this one. */
    readonly parent: Locator | undefined,
    private readonly state: LocatorState,
  ) {
    Object.freeze(this);
  }

  get closed(): boolean {
    return this.state.closed;
  }

  private own(key: DIKey<unknown>): number | undefined {
    const index = this.plan.indexOf(key);
    return index !== undefined && this.state.present[index] === true ? index : undefined;
  }

  /** Reports whether the locator or one of its parents has the component of a key. */
  has(key: AnyKey): boolean {
    const k = DIKey.from(key);
    return this.own(k) !== undefined || (this.parent !== undefined && this.parent.has(k));
  }

  /** The component of a key, from this locator or from a parent. Throws when there is none. */
  get<K extends AnyKey>(key: K): TypeOf<K> {
    const k = DIKey.from(key);
    if (this.state.closed) {
      throw new LocatorError(`distage: the locator is closed; ${k} was released with it`);
    }
    const index = this.own(k);
    if (index !== undefined) {
      return this.state.instances[index] as TypeOf<K>;
    }
    if (this.parent !== undefined && this.parent.has(k)) {
      return this.parent.get(key);
    }
    throw new LocatorError(`distage: the locator has no ${k}; it has [${this.keys().join(', ')}]. Only the roots of a plan and what they need are produced`);
  }

  /** The component of a key, or undefined when there is none. Use {@link has} to tell an absent key from an undefined component. */
  find<K extends AnyKey>(key: K): TypeOf<K> | undefined {
    return this.has(key) ? this.get(key) : undefined;
  }

  /** The keys of the components that this locator itself holds, in the order of the plan. */
  keys(): readonly DIKey<unknown>[] {
    return this.plan.steps.filter((_, index) => this.state.present[index] === true).map(step => step.key);
  }

  /**
   * Releases what was acquired, in the reverse order of the plan, waiting for each release. Every
   * release runs; if some fail, a {@link ReleaseError} lists them. Closing twice releases once.
   */
  close(): Promise<void> {
    this.state.closing ??= releaseAll(this.state).then(failures => {
      if (failures.length > 0) {
        throw new ReleaseError(failures);
      }
    });
    return this.state.closing;
  }

  /** {@link close} for locators whose releases are all synchronous. */
  closeSync(): void {
    if (this.state.closing !== undefined && !this.state.released) {
      throw new DistageError('distage: the locator is being closed asynchronously: await close()');
    }
    const failures = releaseAllSync(this.state);
    if (failures.length > 0) {
      throw new ReleaseError(failures);
    }
  }
}
