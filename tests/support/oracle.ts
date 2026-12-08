/**
 * The oracle of verification: planning under every complete permitted activation, and the
 * comparison of a verdict with it. A port of the helpers of `internal/solver/verify_test.go` of
 * github.com/7mind/gore.
 */
import { Random } from './random.js';
import {
  type IndexedProblem,
  NONE,
  type Point,
  type Problem,
  SATISFIED,
  type SolverActivation,
  type SolverBinding,
  UNSET,
  evalTags,
  indexProblem,
  isComplete,
} from '../../src/distage/solver/problem.js';
import { type Solution, type SolverIssue, solve } from '../../src/distage/solver/solve.js';
import { DEFAULT_BUDGET, type Finding, type Verdict, verify } from '../../src/distage/solver/verify.js';

export type Exclusions = readonly (readonly Point[])[];

function excluded(exclusions: Exclusions, activation: SolverActivation): boolean {
  return exclusions.some(conjunction => evalTags(conjunction, activation) === SATISFIED);
}

/** The complete activations of a problem. */
export function completeActivations(problem: Problem): SolverActivation[] {
  let acts: number[][] = [new Array<number>(problem.axes.length).fill(0)];
  problem.axes.forEach((choices, axis) => {
    const next: number[][] = [];
    for (const act of acts) {
      for (let choice = 0; choice < choices; choice++) {
        const copy = act.slice();
        copy[axis] = choice;
        next.push(copy);
      }
    }
    acts = next;
  });
  return acts;
}

function issueKey(issue: SolverIssue): string {
  return `${issue.kind}/${issue.key}/[${issue.bindings.join(' ')}]`;
}

function covers(general: SolverActivation, specific: SolverActivation): boolean {
  return general.every((choice, axis) => choice === UNSET || choice === specific[axis]);
}

interface Exhaustive {
  /** complete permitted activations under which planning fails */
  readonly failing: Set<string>;
  /** the issues that are not cycles */
  readonly issues: Set<string>;
  readonly cycles: boolean;
  readonly used: boolean[];
  readonly reached: boolean[];
  readonly unused: number[];
  /** the number of complete permitted activations */
  readonly space: number;
  readonly solutions: Map<string, Solution>;
}

function exhaustive(indexed: IndexedProblem, exclusions: Exclusions): Exhaustive {
  const problem = indexed.problem;
  const failing = new Set<string>();
  const issues = new Set<string>();
  const solutions = new Map<string, Solution>();
  let cycles = false;
  let space = 0;
  const used = new Array<boolean>(problem.bindings.length).fill(false);
  const reached = new Array<boolean>(problem.keys).fill(false);
  const all = completeActivations(problem);
  for (const activation of all) {
    if (excluded(exclusions, activation)) {
      continue;
    }
    space++;
    const solution = solve(indexed, activation);
    solutions.set(activation.join(','), solution);
    if (solution.issues.length > 0) {
      failing.add(activation.join(','));
    }
    for (const issue of solution.issues) {
      if (issue.kind === 'cycle') {
        cycles = true;
      } else {
        issues.add(issueKey(issue));
      }
    }
    for (let key = 0; key < problem.keys; key++) {
      if (solution.status[key] !== 'unreached') {
        reached[key] = true;
      }
      if (solution.status[key] !== 'bound') {
        continue;
      }
      const def = solution.def[key]!;
      if (def !== NONE) {
        used[def] = true;
      }
      for (const binding of [...solution.mutators[key]!, ...solution.members[key]!]) {
        used[binding] = true;
      }
    }
  }
  // never selected, although the key is reached and the tags hold somewhere that is permitted
  const unused: number[] = [];
  problem.bindings.forEach((binding, i) => {
    if (reached[binding.key] !== true || used[i] === true || unusedIsNotReported(binding)) {
      return;
    }
    if (all.some(activation => evalTags(binding.tags, activation) === SATISFIED && !excluded(exclusions, activation))) {
      unused.push(i);
    }
  });
  return { failing, issues, cycles, used, reached, unused, space, solutions };
}

/** A weak reference that never materialises is what a weak reference may do: it is not reported. */
function unusedIsNotReported(binding: SolverBinding): boolean {
  return binding.kind === 'element' && binding.weak !== NONE;
}

/** Checks that the keys depend on each other in a circle under a solution. */
function realCycle(indexed: IndexedProblem, solution: Solution, keys: readonly number[]): boolean {
  const problem = indexed.problem;
  return keys.every((key, i) => {
    const next = keys[(i + 1) % keys.length]!;
    const status = solution.status[key];
    if (status !== 'bound' && status !== 'delegated') {
      return false;
    }
    if (status === 'delegated') {
      return problem.fallback[key] === next;
    }
    const selected = [...solution.mutators[key]!, ...solution.members[key]!];
    const def = solution.def[key]!;
    if (def !== NONE) {
      selected.push(def);
    }
    return selected.some(binding => {
      const b = problem.bindings[binding]!;
      return b.deps.includes(next) || b.weak === next;
    });
  });
}

export class OracleMismatch extends Error {}

/**
 * Verifies a problem and checks the verdict against the oracle: every finding must hold wherever
 * its cube is permitted, every failing activation must be inside the cube of a finding, and the
 * bindings ever selected and the keys ever reached must be the same. Returns the verdict.
 */
export function compareWithOracle(what: string, indexed: IndexedProblem, exclusions: Exclusions): Verdict {
  const problem = indexed.problem;
  const all: Finding[] = [];
  const verdict = verify(indexed, { excluded: exclusions, budget: DEFAULT_BUDGET, onFinding: finding => all.push(finding) });
  const oracle = exhaustive(indexed, exclusions);
  const fail = (message: string): never => {
    throw new OracleMismatch(`${what}: ${message}\nproblem: ${JSON.stringify(problem)}\nexcluded: ${JSON.stringify(exclusions)}`);
  };
  if (verdict.incomplete) {
    fail(`incomplete after ${verdict.examined} pairs`);
  }
  if (verdict.ok !== (oracle.failing.size === 0)) {
    fail(`verdict ok=${verdict.ok}, but ${oracle.failing.size} of ${oracle.space} permitted activations fail`);
  }

  // every finding is true: wherever its cube is permitted, planning fails with that issue
  const complete = completeActivations(problem);
  const covered = new Set<string>();
  for (const finding of all) {
    if (!isComplete(finding.example) || excluded(exclusions, finding.example) || !covers(finding.cube, finding.example)) {
      fail(`finding ${JSON.stringify(finding)}: the example is not a complete permitted activation inside the cube`);
    }
    for (const activation of complete) {
      if (excluded(exclusions, activation) || !covers(finding.cube, activation)) {
        continue;
      }
      const id = activation.join(',');
      covered.add(id);
      const solution = oracle.solutions.get(id)!;
      const found = solution.issues.some(issue =>
        finding.kind === 'cycle'
          ? issue.kind === 'cycle' && realCycle(indexed, solution, finding.cycle)
          : issueKey(issue) === issueKey(finding));
      if (!found) {
        fail(`finding ${JSON.stringify(finding)} does not hold under [${id}]: planning reports ${JSON.stringify(solution.issues)}`);
      }
    }
  }
  // and nothing is missed: every failing activation is inside the cube of a finding
  for (const id of oracle.failing) {
    if (!covered.has(id)) {
      fail(`planning fails under [${id}], no finding covers it (findings: ${JSON.stringify(all)})`);
    }
  }
  // the reported findings are the distinct issues
  const reported = new Set<string>();
  let cycles = false;
  for (const finding of verdict.findings) {
    if (finding.kind === 'cycle') {
      cycles = true;
      continue;
    }
    if (reported.has(issueKey(finding))) {
      fail(`the issue ${issueKey(finding)} is reported twice`);
    }
    reported.add(issueKey(finding));
  }
  if (reported.size !== oracle.issues.size || cycles !== oracle.cycles || [...oracle.issues].some(issue => !reported.has(issue))) {
    fail(`reported issues ${[...reported].join(' ')} (cycles: ${cycles}), planning shows ${[...oracle.issues].join(' ')} (cycles: ${oracle.cycles})`);
  }
  // which bindings are ever selected, which keys are ever reached
  oracle.used.forEach((used, binding) => {
    if (verdict.used[binding] !== used) {
      fail(`binding ${binding}: used=${verdict.used[binding]}, planning says ${used}`);
    }
  });
  oracle.reached.forEach((reached, key) => {
    if (verdict.reached[key] !== reached) {
      fail(`key ${key}: reached=${verdict.reached[key]}, planning says ${reached}`);
    }
  });
  if (verdict.unused.join(' ') !== oracle.unused.join(' ')) {
    fail(`unused bindings [${verdict.unused.join(' ')}], planning says [${oracle.unused.join(' ')}]`);
  }
  // a finding counts the partial activations under which it was made
  const regions = verdict.findings.reduce((sum, finding) => sum + finding.regions, 0);
  if (regions !== all.length) {
    fail(`${all.length} findings were made, the reported ones count ${regions}`);
  }
  return verdict;
}

/** What a random problem may contain. */
export interface Shape {
  /** dependencies in any direction, also on the key itself */
  readonly cycles: boolean;
  readonly sets: boolean;
  readonly mutators: boolean;
  /** provided keys and fallbacks */
  readonly outside: boolean;
  /** weak references among the set elements */
  readonly weak: boolean;
  readonly maxKeys: number;
  readonly maxAxes: number;
  /** 0 none, 1 independent conjunctions, 2 conjunctions that forbid a region only together */
  readonly exclusion: 0 | 1 | 2;
}

export function randomProblem(random: Random, shape: Shape): Problem {
  const axes: number[] = [];
  for (let i = 1 + random.intn(shape.maxAxes); i > 0; i--) {
    axes.push(2 + random.intn(2));
  }
  const keys = 2 + random.intn(shape.maxKeys - 1);
  const isSet = new Array<boolean>(keys).fill(false);
  const provided = new Array<boolean>(keys).fill(false);
  const fallback = new Array<number>(keys).fill(NONE);
  const bindings: SolverBinding[] = [];
  const tags = (probability: number): Point[] => {
    const out: Point[] = [];
    axes.forEach((choices, axis) => {
      if (random.chance(probability)) {
        out.push({ axis, choice: random.intn(choices) });
      }
    });
    return out;
  };
  const deps = (key: number): number[] => {
    const out: number[] = [];
    for (let dep = 0; dep < keys; dep++) {
      if (dep > key ? random.chance(0.35) : shape.cycles && (dep < key ? random.chance(0.12) : random.chance(0.03))) {
        out.push(dep);
      }
    }
    return out;
  };
  for (let key = 0; key < keys; key++) {
    if (shape.sets && random.chance(0.25)) {
      isSet[key] = true;
      for (let e = random.intn(4); e > 0; e--) {
        if (shape.weak && random.chance(0.4)) {
          // a weak reference to any other key, before or after
          let target = random.intn(keys - 1);
          if (target >= key) {
            target++;
          }
          if (shape.cycles || target > key) {
            bindings.push({ key, kind: 'element', tags: tags(0.35), deps: [], weak: target });
            continue;
          }
        }
        bindings.push({ key, kind: 'element', tags: tags(0.35), deps: deps(key), weak: NONE });
      }
      continue;
    }
    for (let d = random.intn(4); d > 0; d--) {
      bindings.push({ key, kind: 'define', tags: tags(0.45), deps: deps(key), weak: NONE });
    }
    if (shape.mutators && random.chance(0.3)) {
      for (let m = 1 + random.intn(2); m > 0; m--) {
        // a mutator does not list the key it mutates
        bindings.push({ key, kind: 'mutate', tags: tags(0.3), deps: deps(key).filter(dep => dep !== key), weak: NONE });
      }
    }
    if (shape.outside) {
      const x = random.float();
      if (x < 0.15) {
        provided[key] = true;
      } else if (x < 0.3 && keys > 1) {
        let f = random.intn(keys - 1);
        if (f >= key) {
          f++;
        }
        if (shape.cycles || f > key) {
          fallback[key] = f;
        }
      }
    }
  }
  const roots = [0];
  if (random.chance(0.3)) {
    roots.push(1);
  }
  return { axes, keys, bindings, isSet, provided, fallback, roots };
}

export function randomExclusions(random: Random, problem: Problem, mode: 0 | 1 | 2): Point[][] {
  const point = (axis: number): Point => ({ axis, choice: random.intn(problem.axes[axis]!) });
  const out: Point[][] = [];
  const independent = (): void => {
    for (let n = random.intn(3); n > 0; n--) {
      const conjunction: Point[] = [];
      problem.axes.forEach((_, axis) => {
        if (random.chance(0.5)) {
          conjunction.push(point(axis));
        }
      });
      if (conjunction.length > 0) {
        out.push(conjunction);
      }
    }
  };
  if (mode === 1 || (mode === 2 && problem.axes.length < 2)) {
    independent();
  } else if (mode === 2) {
    // one conjunction per choice of a pivot axis, all with the same other points: together they
    // forbid a region that none of them forbids alone
    const pivot = random.intn(problem.axes.length);
    const shared: Point[] = [];
    problem.axes.forEach((_, axis) => {
      if (axis !== pivot && random.chance(0.5)) {
        shared.push(point(axis));
      }
    });
    for (let choice = 0; choice < problem.axes[pivot]!; choice++) {
      if (random.chance(0.15)) {
        continue; // a hole now and then
      }
      out.push([{ axis: pivot, choice }, ...shared]);
    }
    independent();
  }
  return out;
}

export { indexProblem };
