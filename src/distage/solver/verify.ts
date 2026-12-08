import { IntHeap } from './heap.js';
import {
  CONTRADICTED,
  type IndexedProblem,
  NONE,
  type Point,
  SATISFIED,
  type SolverActivation,
  SolverInputError,
  UNSET,
  evalTags,
  withChoice,
} from './problem.js';
import { type Resolution, type SolverIssue, dependenciesOf, resolve } from './solve.js';

/**
 * The number of pairs of a key and a partial activation that {@link verify} examines before it
 * gives up, for callers that have no better number.
 */
export const DEFAULT_BUDGET = 4_000_000;

/** Configures {@link verify}. */
export interface VerifyOptions {
  /**
   * Forbidden conjunctions of axis points. A complete activation that has all the points of one
   * of them is not permitted and is not examined.
   */
  readonly excluded: readonly (readonly Point[])[];
  /** Bounds the pairs of a key and a partial activation that are examined; a positive integer. */
  readonly budget: number;
  /** Receives every finding as it is made, before duplicates are dropped. */
  readonly onFinding: ((finding: Finding) => void) | undefined;
}

/** A failure of planning together with the activations under which it occurs. */
export interface Finding extends SolverIssue {
  /**
   * A partial activation: under every permitted complete activation that agrees with it, planning
   * the roots fails with this issue. It has a choice only on the axes that matter.
   */
  readonly cube: SolverActivation;
  /** One such complete activation. */
  readonly example: SolverActivation;
  /**
   * The number of partial activations under which the issue was found; `cube` is the first. They
   * may overlap.
   */
  readonly regions: number;
}

/** The outcome of {@link verify}. */
export interface Verdict {
  /** The failures, one per distinct issue. */
  readonly findings: readonly Finding[];
  /** Marks the keys that planning reaches under some permitted complete activation. */
  readonly reached: readonly boolean[];
  /** Marks the bindings that planning selects under some permitted complete activation. */
  readonly used: readonly boolean[];
  /**
   * The bindings that are never selected although they could be: the key is reached under some
   * permitted complete activation, and some permitted complete activation satisfies the tags of
   * the binding. A binding whose tags the exclusions forbid altogether is not listed, and neither
   * is a weak reference: not to become a member is what it is for. Empty when the verdict is
   * incomplete.
   */
  readonly unused: readonly number[];
  /** Set when the budget was exhausted. The absence of findings then proves nothing. */
  readonly incomplete: boolean;
  /** The pairs of a key and a partial activation that were examined. */
  readonly examined: number;
  /** Verification finished and found no failure. */
  readonly ok: boolean;
}

/** Reports that every complete activation that agrees with `specific` also agrees with `general`. */
function subsumes(general: SolverActivation, specific: SolverActivation): boolean {
  for (let axis = 0; axis < general.length; axis++) {
    const choice = general[axis]!;
    if (choice !== UNSET && choice !== specific[axis]) {
      return false;
    }
  }
  return true;
}

/** The partial activation that agrees with both, or undefined when they contradict each other. */
function intersect(a: SolverActivation, b: SolverActivation): SolverActivation | undefined {
  const out = a.slice();
  for (let axis = 0; axis < b.length; axis++) {
    const choice = b[axis]!;
    if (choice === UNSET) {
      continue;
    }
    if (out[axis] !== UNSET && out[axis] !== choice) {
      return undefined;
    }
    out[axis] = choice;
  }
  return out;
}

/** One partial activation under which a key is reached. */
interface Entry {
  readonly cube: SolverActivation;
  examined: boolean;
}

interface MutableFinding {
  issue: SolverIssue;
  cube: SolverActivation;
  example: SolverActivation;
  regions: number;
}

/** Describes a cycle with its smallest key first, so that one cycle found from different keys is one issue. */
function cycleIssue(keys: readonly number[]): SolverIssue {
  let start = 0;
  keys.forEach((key, i) => {
    if (key < keys[start]!) {
      start = i;
    }
  });
  const rotated = [...keys.slice(start), ...keys.slice(0, start)];
  return { kind: 'cycle', key: rotated[0]!, bindings: [], axis: NONE, cycle: rotated };
}

class Verifier {
  private readonly keys: number;
  private readonly axes: readonly number[];
  private examined = 0;
  private stopped = false;
  private readonly reached: boolean[];
  private readonly used: boolean[];
  private readonly findings: MutableFinding[] = [];
  /** the identity of an issue -> its position in the findings */
  private readonly seen = new Map<string, number>();
  /**
   * per key, the partial activations under which the key is reached, as an antichain: none of them
   * subsumes another
   */
  private readonly reach: Entry[][];
  /** orders the keys so that, cycles apart, a key comes before what it may depend on */
  private readonly rank: number[];
  private readonly succ: number[][];
  private readonly queue: IntHeap;
  private readonly queued: boolean[];

  constructor(
    private readonly indexed: IndexedProblem,
    private readonly options: VerifyOptions,
  ) {
    const problem = indexed.problem;
    this.keys = problem.keys;
    this.axes = problem.axes;
    this.reached = new Array<boolean>(this.keys).fill(false);
    this.used = new Array<boolean>(problem.bindings.length).fill(false);
    this.reach = Array.from({ length: this.keys }, () => []);
    this.rank = new Array<number>(this.keys).fill(0);
    this.succ = Array.from({ length: this.keys }, () => []);
    this.queued = new Array<boolean>(this.keys).fill(false);
    this.queue = new IntHeap((a, b) => this.rank[a]! < this.rank[b]!);
  }

  run(): Verdict {
    const problem = this.indexed.problem;
    this.order();
    const empty: SolverActivation = new Array<number>(this.axes.length).fill(UNSET);
    for (const root of problem.roots) {
      this.add(root, empty);
    }
    while (this.queue.size > 0 && !this.stopped) {
      const key = this.queue.pop();
      this.queued[key] = false;
      const todo: SolverActivation[] = [];
      for (const entry of this.reach[key]!) {
        if (!entry.examined) {
          entry.examined = true;
          todo.push(entry.cube);
        }
      }
      for (const cube of todo) {
        this.examine(key, cube);
      }
    }
    if (!this.stopped) {
      this.cycles();
    }
    const unused: number[] = [];
    if (!this.stopped) {
      this.markWeakMembers();
      problem.bindings.forEach((binding, i) => {
        if (this.reached[binding.key] !== true || this.used[i] === true || binding.weak !== NONE) {
          return;
        }
        // could the binding apply at all, as far as the exclusions go?
        const cube = empty.slice();
        for (const tag of binding.tags) {
          cube[tag.axis] = tag.choice;
        }
        if (this.permitted(cube) !== undefined) {
          unused.push(i);
        }
      });
    }
    const findings: Finding[] = this.findings.map(f => ({ ...f.issue, cube: f.cube, example: f.example, regions: f.regions }));
    return {
      findings,
      reached: this.reached,
      used: this.used,
      unused,
      incomplete: this.stopped,
      examined: this.examined,
      ok: !this.stopped && findings.length === 0,
    };
  }

  /**
   * Computes the union of all possible dependency edges and ranks the keys in the reverse
   * postorder of a depth-first walk from the roots.
   */
  private order(): void {
    const { problem, defs, muts, elems } = this.indexed;
    for (let key = 0; key < this.keys; key++) {
      const seen = new Set<number>();
      const succ = this.succ[key]!;
      const add = (dep: number): void => {
        if (!seen.has(dep)) {
          seen.add(dep);
          succ.push(dep);
        }
      };
      for (const group of [defs[key]!, muts[key]!, elems[key]!]) {
        for (const binding of group) {
          for (const dep of problem.bindings[binding]!.deps) {
            add(dep);
          }
          // a set is made after the keys of its weak members: an edge where the reference holds
          const weak = problem.bindings[binding]!.weak;
          if (weak !== NONE) {
            add(weak);
          }
        }
      }
      const fallback = problem.fallback[key]!;
      if (fallback !== NONE) {
        add(fallback);
      }
    }
    const visited = new Uint8Array(this.keys);
    const post: number[] = [];
    const path: number[] = [];
    const cursor: number[] = [];
    for (const root of problem.roots) {
      if (visited[root] === 1) {
        continue;
      }
      visited[root] = 1;
      path.push(root);
      cursor.push(0);
      while (path.length > 0) {
        const top = path.length - 1;
        const succ = this.succ[path[top]!]!;
        const next = cursor[top]!;
        if (next < succ.length) {
          cursor[top] = next + 1;
          const dep = succ[next]!;
          if (visited[dep] === 0) {
            visited[dep] = 1;
            path.push(dep);
            cursor.push(0);
          }
          continue;
        }
        post.push(path.pop()!);
        cursor.pop();
      }
    }
    post.forEach((key, i) => {
      this.rank[key] = post.length - 1 - i;
    });
  }

  /** Records that a key is reached under a partial activation. */
  private add(key: number, cube: SolverActivation): void {
    let entries = this.reach[key]!;
    let covering = false;
    for (const entry of entries) {
      if (subsumes(entry.cube, cube)) {
        return; // nothing new
      }
      covering = covering || subsumes(cube, entry.cube);
    }
    if (covering) {
      // drop what the new one covers
      entries = entries.filter(entry => !subsumes(cube, entry.cube));
      this.reach[key] = entries;
    }
    entries.push({ cube, examined: false });
    if (this.queued[key] !== true) {
      this.queued[key] = true;
      this.queue.push(key);
    }
  }

  /** Reports that an exclusion forbids every completion of the cube. */
  private covers(cube: SolverActivation): boolean {
    for (const conjunction of this.options.excluded) {
      if (evalTags(conjunction, cube) === SATISFIED) {
        return true;
      }
    }
    return false;
  }

  /** Finds a complete activation inside the cube that no exclusion forbids. */
  private permitted(cube: SolverActivation): SolverActivation | undefined {
    for (const conjunction of this.options.excluded) {
      const state = evalTags(conjunction, cube);
      if (state === SATISFIED) {
        return undefined;
      }
      if (state !== CONTRADICTED) {
        // The conjunction can still forbid completions of the cube. That several conjunctions
        // forbid all of them together is found only by deciding their axes.
        const choices = this.axes[state]!;
        for (let choice = 0; choice < choices; choice++) {
          const full = this.permitted(withChoice(cube, state, choice));
          if (full !== undefined) {
            return full;
          }
        }
        return undefined;
      }
    }
    // every conjunction is contradicted: all completions are permitted
    return cube.map(choice => (choice === UNSET ? 0 : choice));
  }

  /** Takes one unit of the budget; reports false when there is none left. */
  private spend(): boolean {
    if (this.stopped) {
      return false;
    }
    if (this.examined >= this.options.budget) {
      this.stopped = true;
      return false;
    }
    this.examined++;
    return true;
  }

  private report(issue: SolverIssue, cube: SolverActivation, example: SolverActivation): void {
    if (this.options.onFinding !== undefined) {
      this.options.onFinding({ ...issue, cube, example, regions: 1 });
    }
    const id = `${issue.kind}/${issue.key}/b${issue.bindings.join('/b')}/c${issue.cycle.join('/c')}`;
    let at = this.seen.get(id);
    if (at === undefined) {
      at = this.findings.length;
      this.seen.set(id, at);
      this.findings.push({ issue, cube, example, regions: 0 });
    }
    this.findings[at]!.regions++;
  }

  private markUsed(resolution: Resolution): void {
    if (resolution.def !== NONE) {
      this.used[resolution.def] = true;
    }
    for (const mutator of resolution.mutators) {
      this.used[mutator] = true;
    }
    for (const member of resolution.members) {
      this.used[member] = true;
    }
  }

  /** Resolves a key that is reached under the cube. The recursion is as deep as there are axes. */
  private examine(key: number, cube: SolverActivation): void {
    if (this.covers(cube) || !this.spend()) {
      return;
    }
    const resolution = resolve(this.indexed, key, cube, true);
    if (resolution.split !== NONE) {
      const choices = this.axes[resolution.split]!;
      for (let choice = 0; choice < choices; choice++) {
        this.examine(key, withChoice(cube, resolution.split, choice));
      }
      return;
    }
    // The cube may be forbidden as a whole although no single exclusion covers it. Then nothing
    // is known here: neither a failure nor that the dependencies are reached.
    const example = this.permitted(cube);
    if (example === undefined) {
      return;
    }
    this.reached[key] = true;
    if (resolution.status === 'failed') {
      for (const issue of resolution.issues) {
        this.report(issue, cube, example);
      }
      return;
    }
    this.markUsed(resolution);
    // the dependencies are reached wherever this selection holds
    for (const dep of dependenciesOf(this.indexed, key, resolution)) {
      this.add(dep, cube);
    }
  }

  // ---- weak references ----

  /**
   * Reports whether some permitted complete activation inside the cube binds the key here. The
   * recursion is as deep as there are axes.
   */
  private boundSomewhere(key: number, cube: SolverActivation): boolean {
    if (this.covers(cube)) {
      return false;
    }
    const resolution = resolve(this.indexed, key, cube, true);
    if (resolution.split !== NONE) {
      const choices = this.axes[resolution.split]!;
      for (let choice = 0; choice < choices; choice++) {
        if (this.boundSomewhere(key, withChoice(cube, resolution.split, choice))) {
          return true;
        }
      }
      return false;
    }
    return resolution.status === 'bound' && this.permitted(cube) !== undefined;
  }

  /**
   * Marks the weak references that are members under some permitted complete activation: the set
   * is reached there, the tags of the reference hold, and its key is reached and bound.
   */
  private markWeakMembers(): void {
    const bindings = this.indexed.problem.bindings;
    const unset: SolverActivation = new Array<number>(this.axes.length).fill(UNSET);
    bindings.forEach((binding, i) => {
      if (binding.weak === NONE) {
        return;
      }
      const tags = unset.slice();
      for (const tag of binding.tags) {
        tags[tag.axis] = tag.choice;
      }
      for (const set of this.reach[binding.key]!) {
        const where = intersect(set.cube, tags);
        if (where === undefined) {
          continue;
        }
        for (const target of this.reach[binding.weak]!) {
          const both = intersect(where, target.cube);
          if (both !== undefined && this.boundSomewhere(binding.weak, both)) {
            this.used[i] = true;
            return;
          }
        }
      }
    });
  }

  // ---- cycles ----

  /**
   * The strongly connected components of the union of all possible dependency edges among the
   * reached keys, as a component number per key, and whether a component can hold a cycle at all.
   */
  private components(): { comp: number[]; cyclic: boolean[] } {
    const n = this.keys;
    const comp = new Array<number>(n).fill(NONE);
    const index = new Array<number>(n).fill(NONE);
    const low = new Array<number>(n).fill(0);
    const onStack = new Uint8Array(n);
    const selfLoop = new Uint8Array(n);
    const cyclic: boolean[] = [];
    const stack: number[] = [];
    let next = 0;
    // the keys being connected, with the next successor to look at
    const path: number[] = [];
    const cursor: number[] = [];

    const open = (key: number): void => {
      index[key] = next;
      low[key] = next;
      next++;
      stack.push(key);
      onStack[key] = 1;
      path.push(key);
      cursor.push(0);
    };

    for (let start = 0; start < n; start++) {
      if (this.reach[start]!.length === 0 || index[start] !== NONE) {
        continue;
      }
      open(start);
      while (path.length > 0) {
        const top = path.length - 1;
        const key = path[top]!;
        const succ = this.succ[key]!;
        const at = cursor[top]!;
        if (at < succ.length) {
          cursor[top] = at + 1;
          const dep = succ[at]!;
          if (this.reach[dep]!.length === 0) {
            continue;
          }
          if (dep === key) {
            selfLoop[key] = 1;
          } else if (index[dep] === NONE) {
            open(dep);
          } else if (onStack[dep] === 1) {
            low[key] = Math.min(low[key]!, index[dep]!);
          }
          continue;
        }
        path.pop();
        cursor.pop();
        if (path.length > 0) {
          const above = path[path.length - 1]!;
          low[above] = Math.min(low[above]!, low[key]!);
        }
        if (low[key] !== index[key]) {
          continue;
        }
        const id = cyclic.length;
        let size = 0;
        for (;;) {
          const member = stack.pop()!;
          onStack[member] = 0;
          comp[member] = id;
          size++;
          if (member === key) {
            break;
          }
        }
        cyclic.push(size > 1 || selfLoop[key] === 1);
      }
    }
    return { comp, cyclic };
  }

  /**
   * Searches the components that can hold a cycle for one that some permitted complete activation
   * realises.
   *
   * It walks depth first from every key of such a component under every partial activation that
   * reaches the key, refining the activation as `examine` does. A key that is met again on the
   * current path closes a cycle under the activation at hand. A key whose walk under a partial
   * activation is finished is not walked again under anything that this one subsumes: as in a
   * depth-first search of a single graph, every cycle through it was met while it was on the path.
   *
   * The walk keeps its own stack of things to do: to enter a key under a cube, or to leave it.
   */
  private cycles(): void {
    const { comp, cyclic } = this.components();
    const n = this.keys;
    const done: SolverActivation[][] = Array.from({ length: n }, () => []);
    const onPath = new Uint8Array(n);
    const path: number[] = [];

    interface Task {
      readonly leave: boolean;
      readonly key: number;
      readonly cube: SolverActivation;
      /** the key is entered through a weak reference: the edge exists only where the key is bound */
      readonly viaWeak: boolean;
    }
    const tasks: Task[] = [];
    const bindings = this.indexed.problem.bindings;

    const enter = (key: number, cube: SolverActivation, viaWeak: boolean): void => {
      for (const finished of done[key]!) {
        if (subsumes(finished, cube)) {
          return;
        }
      }
      if (onPath[key] === 1) {
        // a key on the path is resolved the same way under everything its cube subsumes
        if (viaWeak && resolve(this.indexed, key, cube, true).status !== 'bound') {
          return;
        }
        const example = this.permitted(cube);
        if (example !== undefined) {
          this.report(cycleIssue(path.slice(path.indexOf(key))), cube, example);
        }
        return;
      }
      if (this.covers(cube) || !this.spend()) {
        return;
      }
      const resolution = resolve(this.indexed, key, cube, true);
      if (resolution.split !== NONE) {
        // the choices are entered in ascending order: the last pushed is the first taken
        for (let choice = this.axes[resolution.split]! - 1; choice >= 0; choice--) {
          tasks.push({ leave: false, key, cube: withChoice(cube, resolution.split, choice), viaWeak });
        }
        return;
      }
      if (viaWeak && resolution.status !== 'bound') {
        return;
      }
      onPath[key] = 1;
      path.push(key);
      tasks.push({ leave: true, key, cube, viaWeak: false });
      // The keys of the weak references come after the dependencies. A reference is a member
      // where its key is reached, which the first pass has settled, and bound.
      for (let i = resolution.weak.length - 1; i >= 0; i--) {
        const target = bindings[resolution.weak[i]!]!.weak;
        if (comp[target] !== comp[key]) {
          continue;
        }
        for (const entry of this.reach[target]!) {
          const where = intersect(cube, entry.cube);
          if (where !== undefined) {
            tasks.push({ leave: false, key: target, cube: where, viaWeak: true });
          }
        }
      }
      const deps = dependenciesOf(this.indexed, key, resolution);
      for (let i = deps.length - 1; i >= 0; i--) {
        const dep = deps[i]!;
        if (comp[dep] === comp[key]) {
          tasks.push({ leave: false, key: dep, cube, viaWeak: false });
        }
      }
    };

    for (let key = 0; key < n && !this.stopped; key++) {
      const component = comp[key]!;
      if (component === NONE || cyclic[component] !== true) {
        continue;
      }
      for (const entry of this.reach[key]!) {
        tasks.push({ leave: false, key, cube: entry.cube, viaWeak: false });
        while (tasks.length > 0) {
          const task = tasks.pop()!;
          if (!task.leave) {
            enter(task.key, task.cube, task.viaWeak);
            continue;
          }
          path.pop();
          onPath[task.key] = 0;
          if (!this.stopped) {
            done[task.key]!.push(task.cube);
          }
        }
      }
    }
  }
}

/**
 * Decides whether planning the roots succeeds under every permitted complete activation, without
 * enumerating the activations.
 *
 * It computes, for every key, the partial activations under which planning reaches the key. A
 * partial activation is refined only on the axes that the bindings of the key itself test, and one
 * that a more general one covers is dropped. The selection of a key under a partial activation
 * that needs no further refinement holds for all its completions, so the dependencies of the
 * selected bindings are reached under it too. Cycles are searched for afterwards, among the keys
 * that can depend on each other at all.
 *
 * It throws a {@link SolverInputError} for invalid options. A verdict with `incomplete` set means
 * that the budget was exhausted.
 */
export function verify(indexed: IndexedProblem, options: VerifyOptions): Verdict {
  const axes = indexed.problem.axes;
  options.excluded.forEach((conjunction, i) => {
    if (conjunction.length === 0) {
      throw new SolverInputError([`exclusion ${i} is empty: it would forbid every activation`]);
    }
    const seen = new Set<number>();
    for (const point of conjunction) {
      const choices = axes[point.axis];
      if (
        !Number.isInteger(point.axis) || choices === undefined ||
        !Number.isInteger(point.choice) || point.choice < 0 || point.choice >= choices
      ) {
        throw new SolverInputError([`exclusion ${i} has an invalid point ${point.axis}:${point.choice}`]);
      }
      if (seen.has(point.axis)) {
        throw new SolverInputError([`exclusion ${i} has two points on axis ${point.axis}`]);
      }
      seen.add(point.axis);
    }
  });
  if (!Number.isInteger(options.budget) || options.budget < 1) {
    throw new SolverInputError([`the budget must be a positive integer, got ${options.budget}`]);
  }
  return new Verifier(indexed, options).run();
}
