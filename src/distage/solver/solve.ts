import {
  CONTRADICTED,
  type IndexedProblem,
  NONE,
  SATISFIED,
  type SolverActivation,
  checkActivation,
  evalTags,
  strictSubset,
} from './problem.js';

/** The status of a key in a {@link Solution}. */
export type Status =
  /** no selected binding leads to the key from the roots */
  | 'unreached'
  /** a definition was selected, or the key is a set */
  | 'bound'
  /** nothing binds the key here and the outside provides it */
  | 'imported'
  /** nothing binds the key here and its fallback key stands in */
  | 'delegated'
  /** an issue was recorded for the key; its dependencies were not followed */
  | 'failed';

/** Classifies a planning failure. */
export type SolverIssueKind =
  /** a reached key has no selectable binding, is not provided and has no fallback */
  | 'missing'
  /** several bindings remain and none is satisfied and strictly more specific than all others */
  | 'conflict'
  /** a set element is tagged on an axis that has no choice */
  | 'undetermined-element'
  /** a mutator is tagged on an axis that has no choice */
  | 'undetermined-mutator'
  /** mutators apply to a key that has no selected definition */
  | 'mutator-without-definition'
  /** the selected bindings depend on each other in a circle */
  | 'cycle';

/** One planning failure. */
export interface SolverIssue {
  readonly kind: SolverIssueKind;
  readonly key: number;
  /**
   * The candidates in conflict, the undetermined element or mutator, or the mutators that lack a
   * definition.
   */
  readonly bindings: readonly number[];
  /** The unset axis of an undetermined element or mutator, otherwise {@link NONE}. */
  readonly axis: number;
  /** The keys of a cycle; each depends on the next and the last on the first. */
  readonly cycle: readonly number[];
}

/** The outcome of planning under one activation. Per-key arrays have length `keys`. */
export interface Solution {
  readonly status: readonly Status[];
  /** The selected `define` binding of a key, or {@link NONE}. */
  readonly def: readonly number[];
  /** The applied mutators of a key in declaration order. */
  readonly mutators: readonly (readonly number[])[];
  /**
   * The elements of a set key in declaration order: those whose tags are satisfied, without the
   * weak references to keys that nothing else needs.
   */
  readonly members: readonly (readonly number[])[];
  /**
   * The reached keys that did not fail, every key after its dependencies. It is meaningful only
   * when there are no issues.
   */
  readonly order: readonly number[];
  /** The key through which a key was first reached, {@link NONE} for a root. */
  readonly parent: readonly number[];
  /**
   * Definitions that were selected as sole candidates while one of their axes was unset.
   * Completing the activation can remove them, never replace them.
   */
  readonly undetermined: readonly number[];
  readonly issues: readonly SolverIssue[];
}

/** The keys from a root down to `key`, following first-reach parents. */
export function pathTo(solution: Solution, key: number): number[] {
  const reversed: number[] = [];
  for (let k = key; k !== NONE; k = solution.parent[k]!) {
    reversed.push(k);
    if (reversed.length > solution.parent.length) {
      // a corrupted parent chain must not loop forever
      break;
    }
  }
  return reversed.reverse();
}

const NO_BINDINGS: readonly number[] = Object.freeze([]);
const NO_ISSUES: readonly SolverIssue[] = Object.freeze([]);

/** The resolution of a single key under an activation. */
export interface Resolution {
  readonly status: Status;
  readonly def: number;
  readonly mutators: readonly number[];
  /** The satisfied elements of a set that are not weak references. */
  readonly members: readonly number[];
  /** The satisfied weak references of a set; which of them are members depends on other keys. */
  readonly weak: readonly number[];
  readonly undetermined: boolean;
  readonly issues: readonly SolverIssue[];
  /** The axis on which the outcome is not yet decided; only in split mode, otherwise {@link NONE}. */
  readonly split: number;
}

function outcome(status: Status, def: number, mutators: readonly number[], members: readonly number[], weak: readonly number[], undetermined: boolean): Resolution {
  return { status, def, mutators, members, weak, undetermined, issues: NO_ISSUES, split: NONE };
}

function splitOn(axis: number): Resolution {
  return { status: 'unreached', def: NONE, mutators: NO_BINDINGS, members: NO_BINDINGS, weak: NO_BINDINGS, undetermined: false, issues: NO_ISSUES, split: axis };
}

function failed(issues: readonly SolverIssue[]): Resolution {
  return { status: 'failed', def: NONE, mutators: NO_BINDINGS, members: NO_BINDINGS, weak: NO_BINDINGS, undetermined: false, issues, split: NONE };
}

/**
 * Applies the selection rule to one key.
 *
 * In split mode an undetermined binding is not decided: the axis is returned in `split` and the
 * caller examines every choice of it. That is how the verifier keeps its regions uniform.
 */
export function resolve(indexed: IndexedProblem, key: number, activation: SolverActivation, splitMode: boolean): Resolution {
  const problem = indexed.problem;
  const bindings = problem.bindings;

  if (problem.isSet[key] === true) {
    let members: number[] | undefined;
    let weak: number[] | undefined;
    let issues: SolverIssue[] | undefined;
    for (const element of indexed.elems[key]!) {
      const binding = bindings[element]!;
      const state = evalTags(binding.tags, activation);
      if (state === SATISFIED) {
        if (binding.weak === NONE) {
          (members ??= []).push(element);
        } else {
          (weak ??= []).push(element);
        }
      } else if (state !== CONTRADICTED) {
        if (splitMode) {
          return splitOn(state);
        }
        (issues ??= []).push({ kind: 'undetermined-element', key, bindings: [element], axis: state, cycle: NO_BINDINGS });
      }
    }
    if (issues !== undefined) {
      return failed(issues);
    }
    return outcome('bound', NONE, NO_BINDINGS, members ?? NO_BINDINGS, weak ?? NO_BINDINGS, false);
  }

  // definitions: drop the contradicted ones
  const valid: number[] = [];
  let soleUndetermined = false;
  for (const candidate of indexed.defs[key]!) {
    const state = evalTags(bindings[candidate]!.tags, activation);
    if (state === CONTRADICTED) {
      continue;
    }
    if (state !== SATISFIED && splitMode) {
      return splitOn(state);
    }
    valid.push(candidate);
    soleUndetermined = state !== SATISFIED;
  }
  let def = NONE;
  let undetermined = false;
  let issues: SolverIssue[] | undefined;
  if (valid.length === 1) {
    def = valid[0]!;
    undetermined = soleUndetermined;
  } else if (valid.length > 1) {
    // one binding wins iff its tags strictly include the tags of every other candidate and all
    // its axes are chosen
    for (const candidate of valid) {
      const tags = bindings[candidate]!.tags;
      if (evalTags(tags, activation) !== SATISFIED) {
        continue;
      }
      let top = true;
      for (const other of valid) {
        if (other !== candidate && !strictSubset(bindings[other]!.tags, tags)) {
          top = false;
          break;
        }
      }
      if (top) {
        def = candidate;
        break;
      }
    }
    if (def === NONE) {
      (issues ??= []).push({ kind: 'conflict', key, bindings: valid, axis: NONE, cycle: NO_BINDINGS });
    }
  }

  let mutators: number[] | undefined;
  for (const mutator of indexed.muts[key]!) {
    const state = evalTags(bindings[mutator]!.tags, activation);
    if (state === SATISFIED) {
      (mutators ??= []).push(mutator);
    } else if (state !== CONTRADICTED) {
      if (splitMode) {
        return splitOn(state);
      }
      (issues ??= []).push({ kind: 'undetermined-mutator', key, bindings: [mutator], axis: state, cycle: NO_BINDINGS });
    }
  }

  if (issues !== undefined) {
    return failed(issues);
  }
  if (def !== NONE) {
    return outcome('bound', def, mutators ?? NO_BINDINGS, NO_BINDINGS, NO_BINDINGS, undetermined);
  }
  // no definition and no conflict: a conflict is an issue
  if (mutators !== undefined) {
    return failed([{ kind: 'mutator-without-definition', key, bindings: mutators, axis: NONE, cycle: NO_BINDINGS }]);
  }
  if (problem.fallback[key] !== NONE) {
    return outcome('delegated', NONE, NO_BINDINGS, NO_BINDINGS, NO_BINDINGS, false);
  }
  if (problem.provided[key] === true) {
    return outcome('imported', NONE, NO_BINDINGS, NO_BINDINGS, NO_BINDINGS, false);
  }
  return failed([{ kind: 'missing', key, bindings: NO_BINDINGS, axis: NONE, cycle: NO_BINDINGS }]);
}

/**
 * The dependencies of a resolved key, in declaration order, possibly with repetitions. Weak
 * references are not among them: they do not make their keys needed.
 */
export function dependenciesOf(indexed: IndexedProblem, key: number, resolution: Resolution): readonly number[] {
  const problem = indexed.problem;
  if (resolution.status === 'delegated') {
    return [problem.fallback[key]!];
  }
  if (resolution.status !== 'bound') {
    return NO_BINDINGS;
  }
  const bindings = problem.bindings;
  const extra = resolution.mutators.length + resolution.members.length;
  if (extra === 0) {
    return resolution.def === NONE ? NO_BINDINGS : bindings[resolution.def]!.deps;
  }
  const out: number[] = [];
  if (resolution.def !== NONE) {
    out.push(...bindings[resolution.def]!.deps);
  }
  for (const mutator of resolution.mutators) {
    out.push(...bindings[mutator]!.deps);
  }
  for (const member of resolution.members) {
    out.push(...bindings[member]!.deps);
  }
  return out;
}

const WHITE = 0;
const GREY = 1;
const BLACK = 2;

/**
 * Plans the roots under an activation, which may be partial. It does not stop at the first
 * failure: a failed key is recorded and the keys reached through other bindings are still
 * resolved.
 *
 * The walk is depth first and keeps its own stack, so the depth of a dependency chain is bounded
 * by memory and not by the call stack.
 */
export function solve(indexed: IndexedProblem, activation: SolverActivation): Solution {
  const problem = indexed.problem;
  checkActivation(problem, activation);
  const n = problem.keys;
  const status = new Array<Status>(n).fill('unreached');
  const def = new Array<number>(n).fill(NONE);
  const mutators = new Array<readonly number[]>(n).fill(NO_BINDINGS);
  const members = new Array<readonly number[]>(n).fill(NO_BINDINGS);
  const parent = new Array<number>(n).fill(NONE);
  const order: number[] = [];
  const undetermined: number[] = [];
  const issues: SolverIssue[] = [];

  // per reached set, its satisfied weak references; which of them are members is settled last
  let weakCandidates: Map<number, readonly number[]> | undefined;

  const colour = new Uint8Array(n);
  // the keys on the current path, root first, with their dependencies and the next one to look at
  const path: number[] = [];
  const pending: (readonly number[])[] = [];
  const cursor: number[] = [];

  const enter = (key: number, from: number): void => {
    colour[key] = GREY;
    parent[key] = from;
    const resolution = resolve(indexed, key, activation, false);
    status[key] = resolution.status;
    def[key] = resolution.def;
    mutators[key] = resolution.mutators;
    members[key] = resolution.members;
    for (const issue of resolution.issues) {
      issues.push(issue);
    }
    if (resolution.undetermined) {
      undetermined.push(resolution.def);
    }
    if (resolution.weak.length > 0) {
      (weakCandidates ??= new Map()).set(key, resolution.weak);
    }
    path.push(key);
    pending.push(dependenciesOf(indexed, key, resolution));
    cursor.push(0);
  };

  for (const root of problem.roots) {
    if (colour[root] !== WHITE) {
      continue;
    }
    enter(root, NONE);
    while (path.length > 0) {
      const top = path.length - 1;
      const deps = pending[top]!;
      const next = cursor[top]!;
      if (next < deps.length) {
        cursor[top] = next + 1;
        const dep = deps[next]!;
        if (colour[dep] === WHITE) {
          enter(dep, path[top]!);
        } else if (colour[dep] === GREY) {
          // the key is on the current path: everything from it to the top is a cycle
          issues.push({ kind: 'cycle', key: dep, bindings: NO_BINDINGS, axis: NONE, cycle: path.slice(path.indexOf(dep)) });
        }
        continue;
      }
      const key = path.pop()!;
      pending.pop();
      cursor.pop();
      colour[key] = BLACK;
      if (status[key] !== 'failed') {
        order.push(key);
      }
    }
  }
  if (weakCandidates === undefined) {
    return { status, def, mutators, members, order, parent, undetermined, issues };
  }
  return settleWeakReferences(indexed, { status, def, mutators, members, order, parent, undetermined, issues }, weakCandidates);
}

/** Two ascending lists of binding indices as one. */
function mergeAscending(a: readonly number[], b: readonly number[]): number[] {
  const out: number[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    out.push(a[i]! < b[j]! ? a[i++]! : b[j++]!);
  }
  while (i < a.length) {
    out.push(a[i++]!);
  }
  while (j < b.length) {
    out.push(b[j++]!);
  }
  return out;
}

/**
 * Decides which weak references are members: those whose key the walk reached and bound without
 * them. A set is made after the keys of its weak members, so the order is computed again with
 * those edges, and a circle that needs one of them is a cycle like any other.
 */
function settleWeakReferences(
  indexed: IndexedProblem,
  solution: {
    status: Status[];
    def: number[];
    mutators: (readonly number[])[];
    members: (readonly number[])[];
    order: number[];
    parent: number[];
    undetermined: number[];
    issues: SolverIssue[];
  },
  weakCandidates: ReadonlyMap<number, readonly number[]>,
): Solution {
  const { problem } = indexed;
  const { status, members, issues } = solution;
  // per set, the keys of its weak members
  const weakDeps = new Map<number, number[]>();
  for (const [set, candidates] of weakCandidates) {
    const kept = candidates.filter(element => status[problem.bindings[element]!.weak] === 'bound');
    if (kept.length > 0) {
      members[set] = mergeAscending(members[set]!, kept);
      weakDeps.set(set, kept.map(element => problem.bindings[element]!.weak));
    }
  }
  if (weakDeps.size === 0) {
    return solution;
  }

  const strongDepsOf = (key: number): readonly number[] => {
    const strong = weakDeps.has(key)
      ? members[key]!.filter(element => problem.bindings[element]!.weak === NONE)
      : members[key]!;
    return dependenciesOf(indexed, key, {
      status: status[key]!,
      def: solution.def[key]!,
      mutators: solution.mutators[key]!,
      members: strong,
      weak: NO_BINDINGS,
      undetermined: false,
      issues: NO_ISSUES,
      split: NONE,
    });
  };

  const n = problem.keys;
  const colour = new Uint8Array(n);
  const order: number[] = [];
  const path: number[] = [];
  const pending: (readonly number[])[] = [];
  const cursor: number[] = [];
  // per key on the path, where its weak dependencies begin in its list
  const weakFrom: number[] = [];
  const enter = (key: number): void => {
    colour[key] = GREY;
    const strong = strongDepsOf(key);
    const weak = weakDeps.get(key);
    path.push(key);
    pending.push(weak === undefined ? strong : [...strong, ...weak]);
    weakFrom.push(strong.length);
    cursor.push(0);
  };
  // whether the dependency of the key at a position of the path on the next key of the cycle
  // exists only through a weak reference
  const weakOnly = (at: number, next: number): boolean => pending[at]!.indexOf(next) >= weakFrom[at]!;
  for (const root of problem.roots) {
    if (colour[root] !== WHITE) {
      continue;
    }
    enter(root);
    while (path.length > 0) {
      const top = path.length - 1;
      const deps = pending[top]!;
      const next = cursor[top]!;
      if (next < deps.length) {
        cursor[top] = next + 1;
        const dep = deps[next]!;
        if (colour[dep] === WHITE) {
          enter(dep);
        } else if (colour[dep] === GREY) {
          // a circle among ordinary dependencies was reported by the walk; report the ones that
          // exist because of a weak member
          const start = path.indexOf(dep);
          let throughWeak = false;
          for (let at = start; at < path.length && !throughWeak; at++) {
            throughWeak = weakOnly(at, at + 1 < path.length ? path[at + 1]! : dep);
          }
          if (throughWeak) {
            issues.push({ kind: 'cycle', key: dep, bindings: NO_BINDINGS, axis: NONE, cycle: path.slice(start) });
          }
        }
        continue;
      }
      const key = path.pop()!;
      pending.pop();
      cursor.pop();
      weakFrom.pop();
      colour[key] = BLACK;
      if (status[key] !== 'failed') {
        order.push(key);
      }
    }
  }
  return { ...solution, order };
}
