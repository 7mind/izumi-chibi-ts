import { type ModuleDef, requireModule } from './dsl/module.js';
import { Activation } from './model/axis.js';
import type { Binding } from './model/binding.js';
import { DefinitionError, DistageError, PlanningError, describeArgument } from './model/errors.js';
import { type AnyKey, DIKey, KeyMap, type TypesOf } from './model/key.js';
import { CompiledModule, axesOf } from './planner/compile.js';
import { Plan } from './planner/plan.js';
import { type VerificationIssue, VerificationResult } from './planner/verification.js';
import { executeAsync, executeSync, useAsync, useSync } from './runtime/execute.js';
import { Locator } from './runtime/locator.js';
import { solve } from './solver/solve.js';
import { DEFAULT_BUDGET, verify } from './solver/verify.js';

export interface PlanOptions {
  /** The choices to plan under. Without it no axis has a choice. */
  readonly activation?: Activation;
}

export interface VerifyOptions {
  /**
   * Combinations of choices that never occur together, such as a production repository in test
   * mode. An activation that has all the choices of one of them is not examined.
   */
  readonly exclude?: readonly Activation[];
  /** The number of cases the search may examine before it gives up. */
  readonly budget?: number;
  /** Accept bindings that no activation selects. */
  readonly allowUnused?: boolean;
  /**
   * Keys that are available from outside without a binding, as the components of a parent locator
   * are: for verifying a module that is produced under a parent, where there is no parent yet.
   */
  readonly provided?: readonly AnyKey[];
}

function sameKeys(a: readonly DIKey<unknown>[], b: readonly DIKey<unknown>[]): boolean {
  return a.length === b.length && a.every((key, i) => key.equals(b[i] as DIKey<unknown>));
}

/** Reports whether two issues of a verification are one defect: the same kind, key, path and definitions. */
function sameIssue(a: VerificationIssue, b: VerificationIssue): boolean {
  return a.issue.kind === b.issue.kind
    && a.issue.key.equals(b.issue.key)
    && a.issue.axis === b.issue.axis
    && sameKeys(a.issue.path, b.issue.path)
    && sameKeys(a.issue.cycle, b.issue.cycle)
    && a.issue.bindings.length === b.issue.bindings.length
    && a.issue.bindings.every((binding, i) => binding === b.issue.bindings[i]);
}

/** Refuses roots that are not a list: a program without types can pass anything. */
function requireKeys(keys: unknown, where: string): asserts keys is readonly AnyKey[] {
  if (!Array.isArray(keys)) {
    throw new DistageError(`distage: ${where} expects the list of the keys that are needed, got ${describeArgument(keys)}`);
  }
}

function requireOptions(options: unknown, where: string): void {
  if (options !== undefined && (typeof options !== 'object' || options === null)) {
    throw new DistageError(`distage: ${where}: the options must be an object, got ${describeArgument(options)}`);
  }
}

function requireFunction(fn: unknown, where: string): void {
  if (typeof fn !== 'function') {
    throw new DistageError(`distage: ${where} expects a function, got ${describeArgument(fn)}`);
  }
}

function uniqueKeys(keys: readonly AnyKey[]): DIKey<unknown>[] {
  const seen = new KeyMap<true>();
  for (const key of keys) {
    seen.set(DIKey.from(key), true);
  }
  return seen.keys();
}

/**
 * Makes plans from modules and executes them.
 *
 * An injector is immutable. `new Injector()` has no parent; `Injector.inherit(locator)` makes the
 * components of a locator available to everything the injector plans.
 */
export class Injector {
  private readonly parent: Locator | undefined;

  /** An injector without a parent, or with one: `new Injector(locator)` is `Injector.inherit(locator)`. */
  constructor(parent?: Locator) {
    if (parent !== undefined && !(parent instanceof Locator)) {
      throw new DistageError('distage: the parent of an injector must be a Locator');
    }
    this.parent = parent;
    Object.freeze(this);
  }

  /**
   * An injector whose plans may use the components of a locator: a key that the module does not
   * bind is taken from the parent, and a key that neither has is a planning error. The locators
   * that the injector produces must be closed before the parent.
   */
  static inherit(parent: Locator): Injector {
    return new Injector(parent);
  }

  private provided(): (key: DIKey<unknown>) => boolean {
    const parent = this.parent;
    if (parent === undefined) {
      return () => false;
    }
    if (parent.closed) {
      throw new DistageError('distage: the parent locator is closed');
    }
    return key => parent.has(key);
  }

  /**
   * Decides which bindings of the module make the roots under the activation, and in which order.
   * No provider runs. Only what the roots need takes part: a binding that nothing reaches cannot
   * make planning fail.
   *
   * Throws a {@link DefinitionError} for mistakes in definitions and a {@link PlanningError} that
   * lists every defect found, each with the path from a root to the key at fault.
   */
  plan(module: ModuleDef, roots: readonly AnyKey[], options?: PlanOptions): Plan {
    return this.planFor('plan', 'a module', this.plan, module, roots, options);
  }

  /** `where` and `entry` are the method that the user called, for the messages about arguments that are not as declared. */
  private planFor(where: string, what: string, entry: Function, module: ModuleDef, roots: readonly AnyKey[], options: PlanOptions | undefined): Plan {
    requireModule(module, `${where} expects ${what}`, entry);
    requireKeys(roots, where);
    requireOptions(options, where);
    const activation = options?.activation ?? Activation.empty;
    if (!(activation instanceof Activation)) {
      throw new DistageError(`distage: ${where}: the activation must be an Activation, got ${describeArgument(activation)}`);
    }
    const space = axesOf(module, activation.points);
    if (space.problems.length > 0) {
      throw new DefinitionError(space.problems);
    }
    const rootKeys = uniqueKeys(roots);
    const compiled = new CompiledModule(module, rootKeys, space.axes, this.provided());
    const solution = solve(compiled.indexed, compiled.activation(activation));
    if (solution.issues.length > 0) {
      throw new PlanningError(activation, rootKeys, solution.issues.map(issue => compiled.issue(solution, issue)));
    }
    return compiled.plan(activation, solution);
  }

  private planOf(where: string, entry: Function, planOrModule: Plan | ModuleDef, roots: readonly AnyKey[] | undefined, options: PlanOptions | undefined): Plan {
    if (planOrModule instanceof Plan) {
      return planOrModule;
    }
    requireModule(planOrModule, `${where} expects a plan or a module`, entry);
    if (roots === undefined) {
      throw new DistageError('distage: a module is produced for roots: pass the keys that are needed');
    }
    return this.planFor(where, 'a plan or a module', entry, planOrModule, roots, options);
  }

  /**
   * Executes a plan, or plans a module and executes the plan. Providers run in the order of the
   * plan; a provider that returns a promise is an error here: use {@link produceAsync}.
   *
   * The caller owns the locator and closes it. When a provider fails, what was acquired before is
   * released and a {@link ProvisioningError} is thrown. A provider that returns a promise fails the
   * call at once, but it is still running: what was acquired is released when its promise settles.
   */
  produce(plan: Plan): Locator;
  produce(module: ModuleDef, roots: readonly AnyKey[], options?: PlanOptions): Locator;
  produce(planOrModule: Plan | ModuleDef, roots?: readonly AnyKey[], options?: PlanOptions): Locator {
    return executeSync(this.planOf('produce', this.produce, planOrModule, roots, options), this.parent, new KeyMap(), undefined);
  }

  /**
   * {@link produce} for plans with asynchronous providers. Components that do not depend on each
   * other are made at once. After a failure nothing new is started; what is running is awaited,
   * what was acquired is released, and the {@link ProvisioningError} lists every failure.
   */
  produceAsync(plan: Plan): Promise<Locator>;
  produceAsync(module: ModuleDef, roots: readonly AnyKey[], options?: PlanOptions): Promise<Locator>;
  async produceAsync(planOrModule: Plan | ModuleDef, roots?: readonly AnyKey[], options?: PlanOptions): Promise<Locator> {
    return executeAsync(this.planOf('produceAsync', this.produceAsync, planOrModule, roots, options), this.parent, new KeyMap(), undefined);
  }

  /**
   * Plans the keys, produces them, calls the function with their components and releases
   * everything, whatever the function does. Returns what the function returned.
   */
  run<const Deps extends readonly AnyKey[], R>(module: ModuleDef, deps: Deps, fn: (...args: TypesOf<Deps>) => R, options?: PlanOptions): R {
    requireKeys(deps, 'run');
    requireFunction(fn, 'run');
    const keys = deps.map(dep => DIKey.from(dep));
    const locator = executeSync(this.planFor('run', 'a module', this.run, module, keys, options), this.parent, new KeyMap(), undefined);
    return useSync(locator, () => fn(...(keys.map(key => locator.get(key)) as TypesOf<Deps>)));
  }

  /** {@link run} for modules with asynchronous providers or releases, and for asynchronous functions. */
  async runAsync<const Deps extends readonly AnyKey[], R>(module: ModuleDef, deps: Deps, fn: (...args: TypesOf<Deps>) => R, options?: PlanOptions): Promise<Awaited<R>> {
    requireKeys(deps, 'runAsync');
    requireFunction(fn, 'runAsync');
    const keys = deps.map(dep => DIKey.from(dep));
    const locator = await executeAsync(this.planFor('runAsync', 'a module', this.runAsync, module, keys, options), this.parent, new KeyMap(), undefined);
    return useAsync(locator, () => fn(...(keys.map(key => locator.get(key)) as TypesOf<Deps>)));
  }

  /**
   * Checks, without running a provider, that the roots can be planned under every activation of
   * the axes that the module uses. The check is exact: it reports a defect exactly when some
   * complete activation that is not excluded fails to plan, and gives such an activation.
   *
   * Throws a {@link DefinitionError} for mistakes in definitions; everything else is in the result.
   */
  verify(module: ModuleDef, roots: readonly AnyKey[], options?: VerifyOptions): VerificationResult {
    requireModule(module, 'verify expects a module', this.verify);
    requireKeys(roots, 'verify');
    requireOptions(options, 'verify');
    const exclude = options?.exclude ?? [];
    const provided = options?.provided ?? [];
    if (!Array.isArray(exclude) || !exclude.every(excluded => excluded instanceof Activation)) {
      throw new DefinitionError([{ message: "verify: exclude must be a list of activations, such as [Activation.of(Repo.is('dummy'), Mode.is('live'))]", origin: undefined }]);
    }
    if (!Array.isArray(provided)) {
      throw new DefinitionError([{ message: `verify: provided must be a list of keys, got ${describeArgument(provided)}`, origin: undefined }]);
    }
    const budget = options?.budget ?? DEFAULT_BUDGET;
    if (!Number.isInteger(budget) || budget < 1) {
      throw new DefinitionError([{ message: `verify: the budget must be a positive integer, got ${budget}`, origin: undefined }]);
    }
    if (exclude.some(excluded => excluded.points.length === 0)) {
      throw new DefinitionError([{ message: 'verify: an excluded combination needs at least one choice; the empty one would exclude everything', origin: undefined }]);
    }
    const space = axesOf(module, ...exclude.map(excluded => excluded.points));
    if (space.problems.length > 0) {
      throw new DefinitionError(space.problems);
    }
    const rootKeys = uniqueKeys(roots);
    if (rootKeys.length === 0) {
      throw new DefinitionError([{ message: 'verify: verification needs at least one root: without roots nothing is reached and nothing is checked', origin: undefined }]);
    }
    const fromParent = this.provided();
    const declared = new KeyMap<true>();
    for (const key of provided) {
      declared.set(DIKey.from(key), true);
    }
    const compiled = new CompiledModule(module, rootKeys, space.axes, key => declared.has(key) || fromParent(key));
    const verdict = verify(compiled.indexed, { excluded: exclude.map(excluded => compiled.points(excluded.points)), budget, onFinding: undefined });
    const issues: VerificationIssue[] = [];
    const named = new Set<number>();
    for (const finding of verdict.findings) {
      finding.bindings.forEach(binding => named.add(binding));
      const found: VerificationIssue = {
        // planning under the example gives the path to the key and the bindings that ask for it
        issue: compiled.issue(solve(compiled.indexed, finding.example), finding),
        example: Activation.of(...compiled.pointsOf(finding.example)),
        where: Activation.of(...compiled.pointsOf(finding.cube)),
        regions: finding.regions,
      };
      // one module can serve several subcontexts, and then one defect is found once per subcontext: it is one issue
      const known = issues.findIndex(other => sameIssue(other, found));
      if (known < 0) {
        issues.push(found);
      } else {
        const first = issues[known] as VerificationIssue;
        issues[known] = { ...first, regions: first.regions + found.regions };
      }
    }
    // such a module has every binding in the problem several times: a binding is unused when no
    // copy of it is selected, and a binding that a failure names is not listed a second time
    const used = new Set<Binding>();
    verdict.used.forEach((yes, binding) => {
      if (yes) {
        used.add(compiled.bindings[binding] as Binding);
      }
    });
    const unused = new Set<Binding>();
    for (const binding of verdict.unused) {
      const definition = compiled.bindings[binding] as Binding;
      if (!named.has(binding) && !used.has(definition)) {
        unused.add(definition);
      }
    }
    return new VerificationResult(rootKeys, issues, [...unused], verdict.incomplete, verdict.examined, options?.allowUnused === true);
  }
}
