/**
 * The activation semantics of distage on an abstract problem: keys and axes are small integers, a
 * binding is a kind, a set of axis points and a list of dependencies.
 *
 * Nothing in this directory knows about classes, tokens, constructors or modules. The public layer
 * translates a module into a {@link Problem}; the conformance corpus is replayed against this
 * directory directly.
 *
 * The rules are documented in docs/activation-semantics.md. The code is a port of
 * `internal/solver` of github.com/7mind/gore.
 */

/** Marks an axis without a choice in a {@link SolverActivation}. */
export const UNSET = -1;

/** Marks the absence of a key, of a binding or of an axis. */
export const NONE = -1;

/** One choice on one axis. */
export interface Point {
  readonly axis: number;
  readonly choice: number;
}

/** A choice or {@link UNSET} for every axis of a problem. */
export type SolverActivation = readonly number[];

/** Tells what a binding does to its key. */
export type SolverBindingKind =
  /** provides the value of the key */
  | 'define'
  /** transforms the value that a `define` binding of the same key provided */
  | 'mutate'
  /** adds one element to a set key */
  | 'element';

/** One alternative for a key. */
export interface SolverBinding {
  readonly key: number;
  readonly kind: SolverBindingKind;
  /** A conjunction of axis points, at most one per axis. */
  readonly tags: readonly Point[];
  /** The keys the binding needs. A mutator does not list its own key. */
  readonly deps: readonly number[];
  /**
   * For an element that is a weak reference: the key whose component it adds to the set, otherwise
   * {@link NONE}. A weak reference does not make its key needed: it is a member only where the key
   * is made for some other reason. It has no dependencies of its own.
   */
  readonly weak: number;
}

/** A module as the solver sees it. Per-key arrays have length `keys`. */
export interface Problem {
  /** The number of choices of every axis. */
  readonly axes: readonly number[];
  readonly keys: number;
  /** In declaration order; mutators and set elements are applied in this order. */
  readonly bindings: readonly SolverBinding[];
  /** Marks set keys: such a key is always bound, to the elements that are active. */
  readonly isSet: readonly boolean[];
  /** Marks keys that the outside supplies when no binding does. */
  readonly provided: readonly boolean[];
  /**
   * For a key without a selectable binding, the key that stands in for it, or {@link NONE}. It is
   * how a nested scope uses its parent.
   */
  readonly fallback: readonly number[];
  readonly roots: readonly number[];
}

/** Thrown for a problem, an activation or options that are not well formed. */
export class SolverInputError extends Error {
  constructor(readonly problems: readonly string[]) {
    super(problems.join('\n'));
    this.name = 'SolverInputError';
  }
}

/** {@link evalTags}: every point is chosen. */
export const SATISFIED = -2;
/** {@link evalTags}: the axis of some point has another choice. */
export const CONTRADICTED = -3;

/**
 * The state of a conjunction of points under an activation: {@link SATISFIED},
 * {@link CONTRADICTED}, or, when nothing contradicts and some axis is unset, the first such axis
 * (a number that is not negative).
 */
export function evalTags(tags: readonly Point[], activation: SolverActivation): number {
  let state = SATISFIED;
  for (const tag of tags) {
    const chosen = activation[tag.axis];
    if (chosen === tag.choice) {
      continue;
    }
    if (chosen !== UNSET) {
      return CONTRADICTED;
    }
    if (state === SATISFIED) {
      state = tag.axis;
    }
  }
  return state;
}

/** Reports `a ⊊ b` for tag sets with at most one point per axis. */
export function strictSubset(a: readonly Point[], b: readonly Point[]): boolean {
  if (a.length >= b.length) {
    return false;
  }
  for (const x of a) {
    let found = false;
    for (const y of b) {
      if (x.axis === y.axis && x.choice === y.choice) {
        found = true;
        break;
      }
    }
    if (!found) {
      return false;
    }
  }
  return true;
}

/** Reports whether every axis has a choice. */
export function isComplete(activation: SolverActivation): boolean {
  return activation.every(choice => choice !== UNSET);
}

/** The activation with one axis set. */
export function withChoice(activation: SolverActivation, axis: number, choice: number): SolverActivation {
  const out = activation.slice();
  out[axis] = choice;
  return out;
}

const NO_BINDINGS: readonly number[] = Object.freeze([]);

/** A validated problem with its bindings indexed by key. */
export interface IndexedProblem {
  readonly problem: Problem;
  /** Per key, the indices of its bindings of each kind, in declaration order. */
  readonly defs: readonly (readonly number[])[];
  readonly muts: readonly (readonly number[])[];
  readonly elems: readonly (readonly number[])[];
}

/** Validates a problem and indexes it; throws a {@link SolverInputError} that lists every defect. */
export function indexProblem(problem: Problem): IndexedProblem {
  const errors: string[] = [];
  const n = problem.keys;
  if (!Number.isInteger(n) || n < 0) {
    throw new SolverInputError([`the number of keys is ${n}`]);
  }
  if (problem.isSet.length !== n || problem.provided.length !== n || problem.fallback.length !== n) {
    throw new SolverInputError([
      `per-key arrays must have length ${n}: isSet ${problem.isSet.length}, provided ${problem.provided.length}, fallback ${problem.fallback.length}`,
    ]);
  }
  const isKey = (k: number): boolean => Number.isInteger(k) && k >= 0 && k < n;
  problem.axes.forEach((choices, axis) => {
    if (!Number.isInteger(choices) || choices < 1) {
      errors.push(`axis ${axis} has no choices`);
    }
  });
  problem.fallback.forEach((fallback, key) => {
    if (fallback !== NONE && (!isKey(fallback) || fallback === key)) {
      errors.push(`key ${key} has an invalid fallback ${fallback}`);
    }
  });
  for (const root of problem.roots) {
    if (!isKey(root)) {
      errors.push(`root ${root} is not a key`);
    }
  }
  const defs: number[][] = [];
  const muts: number[][] = [];
  const elems: number[][] = [];
  for (let k = 0; k < n; k++) {
    defs.push([]);
    muts.push([]);
    elems.push([]);
  }
  problem.bindings.forEach((binding, i) => {
    if (!isKey(binding.key)) {
      errors.push(`binding ${i} has an invalid key ${binding.key}`);
      return;
    }
    const seen = new Set<number>();
    for (const tag of binding.tags) {
      const choices = problem.axes[tag.axis];
      if (
        !Number.isInteger(tag.axis) || choices === undefined ||
        !Number.isInteger(tag.choice) || tag.choice < 0 || tag.choice >= choices
      ) {
        errors.push(`binding ${i} has an invalid tag ${tag.axis}:${tag.choice}`);
      } else if (seen.has(tag.axis)) {
        errors.push(`binding ${i} has two tags on axis ${tag.axis}`);
      }
      seen.add(tag.axis);
    }
    for (const dep of binding.deps) {
      if (!isKey(dep)) {
        errors.push(`binding ${i} depends on an invalid key ${dep}`);
      }
    }
    if (binding.weak !== NONE) {
      if (binding.kind !== 'element') {
        errors.push(`binding ${i} is a weak reference and not a set element`);
      }
      if (!isKey(binding.weak)) {
        errors.push(`binding ${i} refers weakly to an invalid key ${binding.weak}`);
      }
      if (binding.deps.length > 0) {
        errors.push(`binding ${i} is a weak reference and has dependencies`);
      }
    }
    const set = problem.isSet[binding.key] === true;
    switch (binding.kind) {
      case 'define':
        if (set) {
          errors.push(`binding ${i} defines the set key ${binding.key}`);
        }
        defs[binding.key]!.push(i);
        break;
      case 'mutate':
        if (set) {
          errors.push(`binding ${i} mutates the set key ${binding.key}`);
        }
        muts[binding.key]!.push(i);
        break;
      case 'element':
        if (!set) {
          errors.push(`binding ${i} is an element of key ${binding.key}, which is not a set`);
        }
        elems[binding.key]!.push(i);
        break;
      default:
        errors.push(`binding ${i} has an unknown kind ${String((binding as { kind: unknown }).kind)}`);
    }
  });
  if (errors.length > 0) {
    throw new SolverInputError(errors);
  }
  const share = (lists: number[][]): readonly (readonly number[])[] =>
    lists.map(list => (list.length === 0 ? NO_BINDINGS : list));
  return { problem, defs: share(defs), muts: share(muts), elems: share(elems) };
}

/** Throws unless the activation has a valid choice or {@link UNSET} for every axis of the problem. */
export function checkActivation(problem: Problem, activation: SolverActivation): void {
  if (activation.length !== problem.axes.length) {
    throw new SolverInputError([`the activation has ${activation.length} axes, the problem has ${problem.axes.length}`]);
  }
  activation.forEach((choice, axis) => {
    const choices = problem.axes[axis]!;
    if (choice !== UNSET && (!Number.isInteger(choice) || choice < 0 || choice >= choices)) {
      throw new SolverInputError([`the activation sets axis ${axis} to an invalid choice ${choice}`]);
    }
  });
}
