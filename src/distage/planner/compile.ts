/**
 * The translation of a module into a problem of the solver and of the answer back. The structure
 * follows `planner.go` of github.com/7mind/gore.
 */
import { type Activation, type Axis, type AxisPoint, type AxisSpace } from '../model/axis.js';
import type { ModuleDef } from '../dsl/module.js';
import type { Binding } from '../model/binding.js';
import { DistageError, type PlanningIssue, type PlanningIssueKind } from '../model/errors.js';
import { type DIKey, KeyMap } from '../model/key.js';
import { IntHeap } from '../solver/heap.js';
import { type IndexedProblem, NONE, type Point, type SolverActivation, type SolverBinding, UNSET, indexProblem } from '../solver/problem.js';
import { type Solution, type SolverIssue, type SolverIssueKind, pathTo } from '../solver/solve.js';
import { Plan, type PlanStep } from './plan.js';

/** The scope of the module itself; every binding of a subcontext opens a further scope. */
const ROOT_SCOPE = 0;

interface ScopedKey {
  readonly scope: number;
  readonly key: DIKey<unknown>;
}

interface Scope {
  /** the scope in which the subcontext is bound; NONE for the module itself */
  readonly parent: number;
  /** the key of the subcontext, which is available inside it */
  readonly own: DIKey<unknown> | undefined;
  /** the keys that the caller of a run supplies */
  readonly locals: KeyMap<true>;
  /** what a run needs in the end */
  readonly roots: readonly DIKey<unknown>[];
  /** the keys of the scope, as indices */
  readonly keys: number[];
  readonly index: KeyMap<number>;
}

const ISSUE_KINDS: Record<SolverIssueKind, PlanningIssueKind> = {
  missing: 'missing-binding',
  conflict: 'conflicting-bindings',
  'undetermined-element': 'unset-axis',
  'undetermined-mutator': 'unset-axis',
  'mutator-without-definition': 'modification-without-binding',
  cycle: 'dependency-cycle',
};

/** A module as a problem of the solver, with what is needed to translate answers back. */
export class CompiledModule {
  readonly keys: ScopedKey[] = [];
  private readonly scopes: Scope[] = [];
  private readonly axisIndex = new Map<string, number>();
  private readonly choiceIndex: Map<string, number>[] = [];
  /** per binding of the problem: the binding of a module, its position there, the scope it opens */
  readonly bindings: Binding[] = [];
  private readonly position: number[] = [];
  private readonly opens: number[] = [];
  /** per key: the position of its first binding in its module */
  private readonly first: number[] = [];
  readonly indexed: IndexedProblem;

  /**
   * `provided` tells which keys are available from outside. The module of a subcontext becomes a
   * scope of its own inside the same problem: a key of such a scope that nothing binds there
   * falls back to the same key of the enclosing scope, and the local dependencies and the
   * subcontext itself are available without a binding. That is all it takes for planning and
   * verification to cover subcontexts.
   */
  constructor(module: ModuleDef, roots: readonly DIKey<unknown>[], private readonly axes: readonly Axis[], provided: (key: DIKey<unknown>) => boolean) {
    axes.forEach((axis, i) => {
      this.axisIndex.set(axis.name, i);
      this.choiceIndex.push(new Map(axis.choices.map((choice, c) => [choice, c])));
    });
    const solverBindings: SolverBinding[] = [];
    const isSet = new Set<number>();
    const first = new Map<number, number>();
    const add = (scope: number, definitions: ModuleDef): void => {
      definitions.bindings.forEach((binding, position) => {
        const key = this.key(scope, binding.key);
        if (!first.has(key)) {
          first.set(key, position);
        }
        if (binding.kind === 'set') {
          isSet.add(key);
          return;
        }
        if (binding.kind === 'element') {
          isSet.add(key);
        }
        const deps: number[] = [];
        let opens = NONE;
        const sub = binding.subcontext;
        if (sub !== undefined) {
          // the subcontext needs what its runs need
          opens = this.scopes.length;
          const locals = new KeyMap<true>();
          sub.locals.forEach(local => locals.set(local, true));
          this.scopes.push({ parent: scope, own: binding.key, locals, roots: [sub.result], keys: [], index: new KeyMap() });
          deps.push(this.key(opens, sub.result));
        } else if (binding.provider !== undefined) {
          for (const dependency of binding.provider.dependencies) {
            // a modification receives the component it modifies; that is not a dependency
            if (binding.kind === 'modify' && dependency.equals(binding.key)) {
              continue;
            }
            deps.push(this.key(scope, dependency));
          }
        }
        solverBindings.push({
          key,
          kind: binding.kind === 'element' ? 'element' : binding.kind === 'modify' ? 'mutate' : 'define',
          tags: this.points(binding.tags),
          deps,
          weak: binding.weak === undefined ? NONE : this.key(scope, binding.weak),
        });
        this.bindings.push(binding);
        this.position.push(position);
        this.opens.push(opens);
        if (sub !== undefined) {
          add(opens, sub.module);
        }
      });
    };
    this.scopes.push({ parent: NONE, own: undefined, locals: new KeyMap(), roots, keys: [], index: new KeyMap() });
    add(ROOT_SCOPE, module);
    const rootKeys = roots.map(root => this.key(ROOT_SCOPE, root));

    const isSetList: boolean[] = [];
    const providedList: boolean[] = [];
    const fallback: number[] = [];
    // a fallback may add a key to the enclosing scope, so the keys grow while they are visited
    for (let k = 0; k < this.keys.length; k++) {
      const { scope, key } = this.keys[k] as ScopedKey;
      const sc = this.scopes[scope] as Scope;
      let available = false;
      let standIn = NONE;
      if (scope === ROOT_SCOPE) {
        available = provided(key);
      } else if (sc.locals.has(key) || (sc.own !== undefined && sc.own.equals(key))) {
        available = true;
      } else {
        standIn = this.key(sc.parent, key);
      }
      isSetList.push(isSet.has(k));
      providedList.push(available);
      fallback.push(standIn);
      this.first.push(first.get(k) ?? Number.MAX_SAFE_INTEGER);
    }
    this.indexed = indexProblem({
      axes: axes.map(axis => axis.choices.length),
      keys: this.keys.length,
      bindings: solverBindings,
      isSet: isSetList,
      provided: providedList,
      fallback,
      roots: rootKeys,
    });
  }

  private key(scope: number, key: DIKey<unknown>): number {
    const sc = this.scopes[scope] as Scope;
    const known = sc.index.get(key);
    if (known !== undefined) {
      return known;
    }
    const index = this.keys.length;
    sc.index.set(key, index);
    this.keys.push({ scope, key });
    sc.keys.push(index);
    return index;
  }

  /** Translates a valid conjunction of choices whose axes are among those of the problem. */
  points(points: readonly AxisPoint[]): Point[] {
    return points.map(point => {
      const axis = this.axisIndex.get(point.axis.name);
      const choice = axis === undefined ? undefined : (this.choiceIndex[axis] as Map<string, number>).get(point.choice);
      if (axis === undefined || choice === undefined) {
        throw new DistageError(`distage: internal error: the point ${point} is outside the axes of the problem`);
      }
      return { axis, choice };
    });
  }

  activation(activation: Activation): SolverActivation {
    const out = new Array<number>(this.axes.length).fill(UNSET);
    for (const point of this.points(activation.points)) {
      out[point.axis] = point.choice;
    }
    return out;
  }

  /** Translates an activation of the solver back; axes without a choice are left out. */
  pointsOf(activation: SolverActivation): AxisPoint[] {
    const out: AxisPoint[] = [];
    activation.forEach((choice, axis) => {
      if (choice !== UNSET) {
        const declared = this.axes[axis] as Axis;
        out.push(declared.is(declared.choices[choice] as string));
      }
    });
    return out;
  }

  /**
   * Translates a path through the scopes. Where a key of a subcontext falls back to the same key
   * of the enclosing module, the key is named once.
   */
  private pathOf(keys: readonly number[]): DIKey<unknown>[] {
    const out: DIKey<unknown>[] = [];
    for (const k of keys) {
      const { key } = this.keys[k] as ScopedKey;
      const last = out[out.length - 1];
      if (last === undefined || !last.equals(key)) {
        out.push(key);
      }
    }
    return out;
  }

  /** Translates a cycle: a key that a subcontext passes on to the module around it is named once, also where the circle closes. */
  private cycleOf(keys: readonly number[]): DIKey<unknown>[] {
    const out = this.pathOf(keys);
    const first = out[0];
    const last = out[out.length - 1];
    if (out.length > 1 && first !== undefined && last !== undefined && first.equals(last)) {
      out.pop();
    }
    return out;
  }

  /** The bindings that a solution uses for a key: its definition, its modifications and its elements. */
  private selected(solution: Solution, key: number): number[] {
    const def = solution.def[key] as number;
    return [...(def === NONE ? [] : [def]), ...(solution.mutators[key] as readonly number[]), ...(solution.members[key] as readonly number[])];
  }

  /** Translates one failure of a solution. */
  issue(solution: Solution, issue: SolverIssue): PlanningIssue {
    const problem = this.indexed.problem;
    const bindings = issue.bindings.map(binding => this.bindings[binding] as Binding);
    // the bindings of a key that ask for another key
    const asking = (key: number, dep: number): void => {
      for (const b of this.selected(solution, key)) {
        const binding = problem.bindings[b] as SolverBinding;
        if (binding.deps.includes(dep) || binding.weak === dep) {
          bindings.push(this.bindings[b] as Binding);
        }
      }
    };
    if (issue.kind === 'missing') {
      // who asks for it: past the keys of subcontexts that only pass the question on
      let child = issue.key;
      let parent = solution.parent[child] as number;
      while (parent !== NONE && solution.status[parent] === 'delegated') {
        child = parent;
        parent = solution.parent[parent] as number;
      }
      if (parent !== NONE) {
        asking(parent, child);
      }
    } else if (issue.kind === 'cycle') {
      issue.cycle.forEach((key, i) => asking(key, issue.cycle[(i + 1) % issue.cycle.length] as number));
    }
    return {
      kind: ISSUE_KINDS[issue.kind],
      key: (this.keys[issue.key] as ScopedKey).key,
      path: this.pathOf(pathTo(solution, issue.key)),
      bindings,
      axis: issue.axis === NONE ? undefined : (this.axes[issue.axis] as Axis).name,
      cycle: this.cycleOf(issue.cycle),
    };
  }

  /**
   * Lists the reached keys among the given ones of a successful solution so that every key comes
   * after its dependencies. Among the keys that could come next, the one that the module defines
   * first is taken; what comes from outside precedes everything.
   */
  private order(keys: readonly number[], solution: Solution, deps: (key: number) => readonly number[]): number[] {
    const n = this.keys.length;
    const waiting = new Array<number>(n).fill(0);
    const dependents: number[][] = Array.from({ length: n }, () => []);
    const priority = new Array<number>(n).fill(0);
    const ready = new IntHeap((a, b) => (priority[a] !== priority[b] ? (priority[a] as number) < (priority[b] as number) : a < b));
    for (const key of keys) {
      if (solution.status[key] === 'unreached') {
        continue;
      }
      priority[key] = -1;
      if (solution.status[key] === 'bound') {
        const def = solution.def[key] as number;
        priority[key] = def === NONE ? (this.first[key] as number) : (this.position[def] as number);
      }
      const needs = deps(key);
      waiting[key] = needs.length;
      for (const dep of needs) {
        (dependents[dep] as number[]).push(key);
      }
      if (needs.length === 0) {
        ready.push(key);
      }
    }
    const out: number[] = [];
    while (ready.size > 0) {
      const key = ready.pop();
      out.push(key);
      for (const dependent of dependents[key] as number[]) {
        waiting[dependent] = (waiting[dependent] as number) - 1;
        if (waiting[dependent] === 0) {
          ready.push(dependent);
        }
      }
    }
    return out;
  }

  /** Builds the plan of a successful solution. */
  plan(activation: Activation, solution: Solution): Plan {
    return this.scopePlan(ROOT_SCOPE, activation, solution);
  }

  /** Builds the plan of one scope: of the module itself, or of the runs of a subcontext. */
  private scopePlan(scope: number, activation: Activation, solution: Solution): Plan {
    const problem = this.indexed.problem;
    const sc = this.scopes[scope] as Scope;
    // the dependencies of a key of the scope, as far as they are keys of the scope
    const deps = (key: number): number[] => {
      const out: number[] = [];
      const add = (dep: number): void => {
        if ((this.keys[dep] as ScopedKey).scope === scope && !out.includes(dep)) {
          out.push(dep);
        }
      };
      for (const b of this.selected(solution, key)) {
        const nested = this.opens[b] as number;
        if (nested !== NONE) {
          // a subcontext needs, in this scope, what its runs take from it
          for (const k of (this.scopes[nested] as Scope).keys) {
            if (solution.status[k] === 'delegated') {
              add(problem.fallback[k] as number);
            }
          }
          continue;
        }
        const binding = problem.bindings[b] as SolverBinding;
        binding.deps.forEach(add);
        if (binding.weak !== NONE) {
          add(binding.weak);
        }
      }
      return out;
    };
    const steps: PlanStep[] = [];
    for (const k of this.order(sc.keys, solution, deps)) {
      const { key } = this.keys[k] as ScopedKey;
      const status = solution.status[k];
      const base = { key, dependencies: deps(k).map(dep => (this.keys[dep] as ScopedKey).key), binding: undefined, modifications: [], elements: [], subplan: undefined, undetermined: false };
      if (status === 'imported' || status === 'delegated') {
        steps.push({ ...base, kind: status === 'imported' && sc.locals.has(key) ? 'local' : 'import' });
      } else if (problem.isSet[k] === true) {
        steps.push({ ...base, kind: 'set', elements: (solution.members[k] as readonly number[]).map(element => this.bindings[element] as Binding) });
      } else {
        const def = solution.def[k] as number;
        const nested = this.opens[def] as number;
        steps.push({
          ...base,
          kind: 'make',
          binding: this.bindings[def] as Binding,
          modifications: (solution.mutators[k] as readonly number[]).map(mutator => this.bindings[mutator] as Binding),
          subplan: nested === NONE ? undefined : this.scopePlan(nested, activation, solution),
          undetermined: solution.undetermined.includes(def),
        });
      }
    }
    return new Plan(activation, sc.roots, steps);
  }
}

/** Collects the axes of a module and of what is used with it, and the mistakes among them. */
export function axesOf(module: ModuleDef, ...more: readonly (readonly AxisPoint[])[]): AxisSpace {
  const space = module.axisSpace();
  for (const points of more) {
    space.add(points, undefined);
  }
  return space;
}
