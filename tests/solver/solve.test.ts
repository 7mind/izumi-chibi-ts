import { describe, expect, it } from 'vitest';
import {
  type Bind,
  type Model,
  activationString,
  activationsOf,
  declareChoices,
  generateModel,
  protocolOf,
  solverActivation,
  translate,
  upstreamModuleWideFailure,
} from '../support/conformance.js';
import { act, def, elem, model, mut, ref, render, solveModel, weak } from '../support/notation.js';
import { Random } from '../support/random.js';
import { NONE, type Problem, SolverInputError, UNSET, indexProblem } from '../../src/distage/solver/problem.js';
import { type Solution, pathTo, solve } from '../../src/distage/solver/solve.js';

interface Expectation {
  readonly name: string;
  readonly model: Model;
  /** activation -> "FAIL", or selections, sets and unbound keys in sorted order */
  readonly cases: readonly (readonly [string, string])[];
}

// Expectations transcribed by Gore from upstream tests at izumi 27fc6cf7:
// distage-core/src/test/scala/izumi/distage/injector/AxisTest.scala and the injector assertions
// inside PlanVerifierTest.scala. A key that upstream leaves as an import shows as "import:key".
const fork2: Bind[] = [def('C', 'F2', 'a2:c'), def('D', 'F2', 'a2:d')];
const upstreamExpectations: Expectation[] = [
  {
    name: 'AxisTest: choose between dependency implementations',
    model: model('T', '', def('I0', 'T', 'repo:dummy'), def('I1', 'T', 'repo:prod')),
    cases: [['repo:prod', 'T=I1'], ['repo:dummy', 'T=I0']],
  },
  {
    name: 'AxisTest: remove the sole existing implementation if the opposite axis is the current choice',
    model: model('T', '', def('I0', 'T', 'repo:dummy')),
    cases: [['repo:prod', 'import:T']],
  },
  {
    name: 'AxisTest: an implementation with no axis and one with the current/opposite/unset choice',
    model: model('T', '', def('I0', 'T', ''), def('I1', 'T', 'repo:prod')),
    cases: [['repo:prod', 'T=I1'], ['repo:dummy', 'T=I0'], ['', 'FAIL'], ['mode:prod', 'FAIL']],
  },
  {
    name: 'AxisTest: an implementation with no axis and one with more choices than the current choice',
    model: model('T', '', def('I0', 'T', ''), def('I1', 'T', 'repo:prod mode:prod')),
    cases: [['mode:prod', 'FAIL']],
  },
  {
    name: 'AxisTest: a sole existing implementation with an axis is selected unless contradicted',
    model: model('T', '', def('I1', 'T', 'repo:prod mode:prod')),
    cases: [['repo:prod', 'T=I1'], ['mode:prod', 'T=I1'], ['', 'T=I1']],
  },
  {
    name: 'AxisTest #1221: choose set elements with expected axis tag',
    model: model('S', 'S', elem('e1', 'S', 'repo:prod'), elem('e2', 'S', 'repo:dummy'), elem('e5', 'S', '')),
    cases: [['repo:dummy', 'S=[e2+e5]']],
  },
  {
    name: 'AxisTest #1221: throw on elements with at least one undefined axis',
    model: model('S', 'S', elem('e1', 'S', 'repo:prod'), elem('e5', 'S', '')),
    cases: [['', 'FAIL']],
  },
  {
    name: 'AxisTest #1221: throw on elements with an undefined axis (several elements)',
    model: model('S', 'S', elem('e1', 'S', 'repo:prod'), elem('e2', 'S', 'repo:dummy'), elem('e3', 'S', 'repo:dummy mode:test'), elem('e5', 'S', '')),
    cases: [['', 'FAIL']],
  },
  {
    name: 'AxisTest: exclude set elements with unselected unsaturated axis',
    model: model('S', 'S', elem('e1', 'S', 'repo:prod')),
    cases: [['repo:dummy', 'S=[]'], ['repo:prod', 'S=[e1]']],
  },
  {
    name: 'AxisTest: choose according to specificity rules, defaults module',
    model: model('C', '', def('Green', 'C', ''), def('RED', 'C', 'style:allcaps')),
    cases: [['style:allcaps', 'C=RED'], ['style:normal', 'C=Green'], ['', 'FAIL']],
  },
  {
    name: 'AxisTest: choose according to specificity rules, specificity module',
    model: model('C', '', def('Blue', 'C', 'mode:test'), def('Green', 'C', 'mode:prod'), def('RED', 'C', 'mode:prod style:allcaps')),
    cases: [
      ['mode:prod style:allcaps', 'C=RED'], ['mode:test style:allcaps', 'C=Blue'],
      ['mode:prod style:normal', 'C=Green'], ['mode:test', 'C=Blue'], ['style:normal', 'FAIL'],
    ],
  },
  {
    name: 'PlanVerifierTest: Verifier flags conflicting activations',
    model: model('F1', '', def('1', 'F1', 'a1:a'), def('2', 'F1', 'a1:b'), def('3', 'F1', 'a2:c'), def('4', 'F1', 'a2:d')),
    cases: [['a1:b a2:d', 'FAIL'], ['a1:b', 'FAIL']],
  },
  {
    name: 'PlanVerifierTest: Verifier flags conflicting activations in dependency',
    model: model('F1', '',
      def('B', 'F1', 'a1:a', 'F2'), def('B2', 'F1', 'a1:b', 'F2'),
      def('C', 'F2', 'a1:a'), def('D', 'F2', 'a1:b'), def('C2', 'F2', 'a2:c'), def('D2', 'F2', 'a2:d')),
    cases: [['a1:b a2:d', 'FAIL']],
  },
  {
    name: 'PlanVerifierTest: Verifier flags conflicting activations with partially shared axis',
    model: model('F1', '', def('1', 'F1', 'a1:a a3:e'), def('2', 'F1', 'a1:b a3:f'), def('3', 'F1', 'a1:a a2:c'), def('4', 'F1', 'a1:b a2:d')),
    cases: [['a1:b a2:d', 'FAIL'], ['a1:b', 'FAIL']],
  },
  {
    name: 'PlanVerifierTest: Verifier flags shadowed activations',
    model: model('F1', '', def('A', 'F1', 'a1:a'), def('A2', 'F1', 'a1:a a2:c'), def('A3', 'F1', 'a1:a a2:d'), def('A4', 'F1', 'a1:b')),
    cases: [['a1:a a2:c', 'F1=A2'], ['a1:a', 'FAIL']],
  },
  {
    name: 'PlanVerifierTest: Verifier flags shadowed defaults',
    model: model('F1', '', def('A', 'F1', ''), def('A2', 'F1', 'a1:a'), def('A3', 'F1', 'a1:b')),
    cases: [['a1:b', 'F1=A3'], ['', 'FAIL']],
  },
  {
    name: 'PlanVerifierTest: Verifier handles less-specific activations',
    model: model('F1', '', def('A', 'F1', 'a1:a'), def('A2', 'F1', 'a1:a a2:c'), def('B', 'F1', 'a1:b', 'F2'), ...fork2),
    cases: [
      ['a1:a', 'FAIL'], ['a1:a a2:d', 'F1=A'], ['a1:a a2:c', 'F1=A2'], ['a1:b', 'FAIL'],
      ['a1:b a2:c', 'F1=B F2=C'], ['a1:b a2:d', 'F1=B F2=D'],
    ],
  },
  {
    name: 'PlanVerifierTest: Verifier flags shadowed activations in specificity activation chains',
    model: model('F1', '',
      def('A', 'F1', 'a1:a'), def('A5', 'F1', 'a1:a a2:d'), def('A2', 'F1', 'a1:a a2:c'),
      def('A3', 'F1', 'a1:a a2:c a3:e'), def('A4', 'F1', 'a1:a a2:c a3:f'), def('A6', 'F1', 'a1:b')),
    cases: [
      ['a1:a', 'FAIL'], ['a1:a a2:d', 'F1=A5'], ['a1:a a2:d a3:f', 'F1=A5'], ['a1:a a2:c', 'FAIL'],
      ['a1:a a2:c a3:e', 'F1=A3'], ['a1:a a2:c a3:f', 'F1=A4'], ['a1:b', 'F1=A6'],
      ['a1:b a2:d', 'F1=A6'], ['a1:b a2:c', 'F1=A6'], ['a1:b a2:c a3:e', 'F1=A6'],
    ],
  },
  {
    name: 'PlanVerifierTest: Verifier handles specificity activation chains',
    model: model('F1', '',
      def('A2', 'F1', 'a1:a'), def('A5', 'F1', 'a1:a a2:d'), def('A4', 'F1', 'a1:a a2:c a3:f'),
      def('B', 'F1', 'a1:b a2:c', 'F2'), def('A6', 'F1', 'a1:b a2:d'),
      def('CE', 'F2', 'a2:c a3:e'), def('C', 'F2', 'a2:c')),
    cases: [
      ['a1:a', 'FAIL'], ['a1:a a2:d', 'F1=A5'], ['a1:a a2:d a3:f', 'F1=A5'], ['a1:a a2:c', 'FAIL'],
      ['a1:a a2:c a3:e', 'F1=A2'], ['a1:a a2:c a3:f', 'F1=A4'], ['a1:b', 'FAIL'], ['a1:b a2:d', 'F1=A6'],
      ['a1:b a2:c', 'FAIL'], ['a1:b a2:c a3:e', 'F1=B F2=CE'], ['a1:b a2:c a3:f', 'F1=B F2=C'],
      ['a1:b a2:d a3:e', 'F1=A6'], ['a1:b a2:d a3:f', 'F1=A6'],
    ],
  },
];

function kinds(solution: Solution): string {
  return solution.issues.map(issue => issue.kind).join('; ');
}

describe('selection of bindings', () => {
  for (const expectation of upstreamExpectations) {
    it(expectation.name, () => {
      for (const [activation, want] of expectation.cases) {
        const solved = solveModel(expectation.model, act(activation));
        expect(render(expectation.model, solved), `activation {${activation}}, issues: ${kinds(solved.solution)}`).toBe(want);
      }
    });
  }

  // Counting tags is not the rule, and neither is "filter, then expect one".
  it('does not let two tags beat one tag of another axis', () => {
    const m = model('K', '', def('ab', 'K', 'a:1 b:1'), def('c', 'K', 'c:1'));
    const solved = solveModel(m, act('a:1 b:1 c:1'));
    expect(solved.solution.issues.map(issue => issue.kind)).toEqual(['conflict']);
    expect(solved.solution.issues[0]!.bindings).toEqual([0, 1]);
  });
});

describe('mutators', () => {
  // applied in declaration order when satisfied, dropped when contradicted, an error when their
  // axis is unset, and their dependencies are reached
  const m = declareChoices(
    model('X', '', def('x', 'X', ''), mut('m1', 'X', ''), mut('m2', 'X', 'repo:prod', 'Y'), mut('m3', 'X', ''), def('y', 'Y', '')),
    'repo', 'dummy',
  );

  it('are applied in declaration order and bring their dependencies', () => {
    const { translation, solution } = solveModel(m, act('repo:prod'));
    const x = translation.keyIndex.get('X')!;
    expect(solution.issues).toEqual([]);
    expect(solution.mutators[x]).toEqual([1, 2, 3]);
    expect(solution.status[translation.keyIndex.get('Y')!]).toBe('bound');
  });

  it('are dropped when contradicted, with what only they need', () => {
    const { translation, solution } = solveModel(m, act('repo:dummy'));
    expect(solution.issues).toEqual([]);
    expect(solution.mutators[translation.keyIndex.get('X')!]).toEqual([1, 3]);
    expect(solution.status[translation.keyIndex.get('Y')!]).toBe('unreached');
  });

  it('fail planning when their axis has no choice', () => {
    const { solution } = solveModel(m, act(''));
    expect(solution.issues).toHaveLength(1);
    expect(solution.issues[0]).toMatchObject({ kind: 'undetermined-mutator', axis: 0, bindings: [2] });
  });

  it('need a definition to apply to', () => {
    const lone = declareChoices(model('X', '', def('x', 'X', 'repo:prod'), mut('m1', 'X', '')), 'repo', 'dummy');
    const { solution } = solveModel(lone, act('repo:dummy'));
    expect(solution.issues).toHaveLength(1);
    expect(solution.issues[0]).toMatchObject({ kind: 'mutator-without-definition', bindings: [1] });
  });
});

describe('reachability', () => {
  // A set element or a mutator on an unset axis fails only when its key is reached. Upstream
  // refuses such a module wherever the binding is.
  it('does not examine bindings that the roots do not reach', () => {
    const m = model('R', 'S',
      def('r', 'R', ''),
      elem('e', 'S', 'repo:prod'), def('u', 'U', ''), mut('mu', 'U', 'repo:prod'),
      def('c1', 'C', ''), def('c2', 'C', ''), // an outright conflict, unreached as well
    );
    const { translation, solution } = solveModel(m, act(''));
    expect(kinds(solution)).toBe('');
    // the model is one that upstream refuses
    expect(upstreamModuleWideFailure(m, translation, solverActivation(translation, act('')))).toBe(true);
  });

  it('records a failed key and still resolves the others', () => {
    // A depends on B and C; nothing binds B or C
    const m = model('A', '', def('a', 'A', '', 'B', 'C'));
    const { translation, solution } = solveModel(m, act(''));
    const [a, b, c] = ['A', 'B', 'C'].map(name => translation.keyIndex.get(name)!) as [number, number, number];
    expect(solution.issues.map(issue => [issue.kind, issue.key])).toEqual([['missing', b], ['missing', c]]);
    expect(solution.status[a]).toBe('bound');
    expect(solution.status[b]).toBe('failed');
    expect(pathTo(solution, c)).toEqual([a, c]);
    expect(solution.order).toEqual([a]);
  });
});

describe('keys that nothing binds', () => {
  // A depends on B and C; nothing binds them. One more key stands for B in an enclosing scope.
  const base = translate(model('A', '', def('a', 'A', '', 'B', 'C')));
  const [a, b, c] = ['A', 'B', 'C'].map(name => base.keyIndex.get(name)!) as [number, number, number];
  const outer = base.problem.keys;

  function solveWith(change: (provided: boolean[], fallback: number[]) => void): Solution {
    const provided = [...base.problem.provided, false];
    const fallback = [...base.problem.fallback, NONE];
    change(provided, fallback);
    const problem: Problem = { ...base.problem, keys: outer + 1, isSet: [...base.problem.isSet, false], provided, fallback };
    return solve(indexProblem(problem), []);
  }

  it('are imported when the outside provides them', () => {
    const solution = solveWith(provided => {
      provided[b] = true;
      provided[c] = true;
    });
    expect(solution.issues).toEqual([]);
    expect(solution.status[b]).toBe('imported');
    expect(solution.order).toEqual([b, c, a]);
  });

  it('fall back to the key that stands in for them', () => {
    // B falls back to the outer key, which is provided there; C stays unbound
    const solution = solveWith((provided, fallback) => {
      fallback[b] = outer;
      provided[outer] = true;
    });
    expect(solution.issues.map(issue => [issue.kind, issue.key])).toEqual([['missing', c]]);
    expect(solution.status[b]).toBe('delegated');
    expect(solution.status[outer]).toBe('imported');
    expect(pathTo(solution, outer)).toEqual([a, b, outer]);
  });

  it('use a fallback only when nothing binds the key here', () => {
    const fallback = [...base.problem.fallback];
    fallback[b] = c;
    const problem: Problem = {
      ...base.problem,
      bindings: [...base.problem.bindings, { key: b, kind: 'define', tags: [], deps: [], weak: NONE }],
      fallback,
    };
    expect(solve(indexProblem(problem), []).status[b]).toBe('bound');
  });
});

describe('weak references in sets', () => {
  // upstream GcBasicTests, "properly handle weak references", and the manual, "Weak Sets":
  //   make[Strong]; make[Weak]; many[Elem].ref[Strong].weak[Weak]
  it('are members only where something else needs their key', () => {
    const m = model('Elems', 'Elems', def('strong', 'Strong', ''), def('weak', 'Weak', ''), ref('r', 'Elems', '', 'Strong'), weak('w', 'Elems', '', 'Weak'));
    const solved = solveModel(m, act(''));
    expect(render(m, solved)).toBe('Elems=[ref:Strong] Strong=strong');
    expect(solved.solution.status[solved.translation.keyIndex.get('Weak')!]).toBe('unreached');
  });

  // the manual: "If we change Strong to depend on the Weak, then Weak will be retained"
  it('are members when another component needs their key', () => {
    const m = model('Elems', 'Elems', def('strong', 'Strong', '', 'Weak'), def('weak', 'Weak', ''), ref('r', 'Elems', '', 'Strong'), weak('w', 'Elems', '', 'Weak'));
    expect(render(m, solveModel(m, act('')))).toBe('Elems=[ref:Strong+weak:Weak] Strong=strong Weak=weak');
  });

  it('are members when their key is a root', () => {
    const m = model('Elems Weak', 'Elems', def('weak', 'Weak', ''), weak('w', 'Elems', '', 'Weak'));
    expect(render(m, solveModel(m, act('')))).toBe('Elems=[weak:Weak] Weak=weak');
  });

  it('keep the order of declaration among the members', () => {
    const m = model('Elems A B', 'Elems', def('a', 'A', ''), def('b', 'B', ''),
      weak('w1', 'Elems', '', 'B'), elem('e2', 'Elems', ''), weak('w3', 'Elems', '', 'A'), elem('e4', 'Elems', ''));
    const { translation, solution } = solveModel(m, act(''));
    expect(solution.members[translation.keyIndex.get('Elems')!]!.map(element => m.binds[element]!.id)).toEqual(['w1', 'e2', 'w3', 'e4']);
  });

  it('do not make a key needed: a missing or conflicting key is no error', () => {
    // upstream PlanVerifierTest, "Verifier handles weak sets: missing original member"
    const m = model('Elems', 'Elems', weak('w1', 'Elems', '', 'Nowhere'), weak('w2', 'Elems', '', 'Twice'), def('t1', 'Twice', ''), def('t2', 'Twice', ''));
    expect(render(m, solveModel(m, act('')))).toBe('Elems=[]');
  });

  it('follow their own tags, and fail planning when their axis has no choice', () => {
    const m = model('Elems K', 'Elems', def('k', 'K', ''), weak('w', 'Elems', 'repo:prod', 'K'));
    expect(render(m, solveModel(m, act('repo:prod')))).toBe('Elems=[weak:K] K=k');
    expect(render(m, solveModel(m, act('repo:dummy')))).toBe('Elems=[] K=k');
    const { solution } = solveModel(m, act(''));
    expect(solution.issues).toHaveLength(1);
    expect(solution.issues[0]).toMatchObject({ kind: 'undetermined-element', bindings: [1] });
  });

  it('are not members when the key is reached and has no binding here', () => {
    // the key is provided from outside: upstream keeps a weak member only for what the plan makes
    const base = translate(model('Elems K', 'Elems', weak('w', 'Elems', '', 'K')));
    const k = base.keyIndex.get('K')!;
    const provided = base.problem.provided.map((_, key) => key === k);
    const solution = solve(indexProblem({ ...base.problem, provided }), []);
    expect(solution.issues).toEqual([]);
    expect(solution.status[k]).toBe('imported');
    expect(solution.members[base.keyIndex.get('Elems')!]).toEqual([]);
  });

  it('put the set after the keys of its weak members', () => {
    // the walk meets the set first and K later, through another root
    const m = model('Elems K', 'Elems', weak('w', 'Elems', '', 'K'), def('k', 'K', '', 'Dep'), def('d', 'Dep', ''));
    const { translation, solution } = solveModel(m, act(''));
    expect(solution.issues).toEqual([]);
    expect(solution.order.map(key => translation.keys[key])).toEqual(['Dep', 'K', 'Elems']);
  });

  it('close a cycle when the key of a member needs the set', () => {
    const m = model('K', 'Elems', def('k', 'K', '', 'Elems'), weak('w', 'Elems', '', 'K'));
    const { translation, solution } = solveModel(m, act(''));
    expect(solution.issues.map(issue => [issue.kind, issue.cycle.map(key => translation.keys[key])])).toEqual([['cycle', ['K', 'Elems']]]);
  });

  it('do not close a cycle where the reference is not a member', () => {
    // K needs the set under x:1 only, and the reference holds under x:2 only
    const m = model('K', 'Elems', def('k1', 'K', 'x:1', 'Elems'), def('k2', 'K', 'x:2'), weak('w', 'Elems', 'x:2', 'K'));
    expect(render(m, solveModel(m, act('x:1')))).toBe('Elems=[] K=k1');
    expect(render(m, solveModel(m, act('x:2')))).toBe('K=k2');
  });

  it('report a circle of ordinary dependencies once', () => {
    // A and B depend on each other; the set has a weak member as well
    const m = model('Elems A', 'Elems', def('a', 'A', '', 'B'), def('b', 'B', '', 'A'), weak('w', 'Elems', '', 'A'));
    const { solution } = solveModel(m, act(''));
    expect(solution.issues.map(issue => issue.kind)).toEqual(['cycle']);
  });
});

describe('cycles', () => {
  const m = model('A', '', def('a', 'A', '', 'B'), def('b', 'B', '', 'C'), def('c1', 'C', 'x:1', 'A'), def('c2', 'C', 'x:2'));

  it('are reported with their keys in order', () => {
    const { translation, solution } = solveModel(m, act('x:1'));
    expect(solution.issues.map(issue => issue.kind)).toEqual(['cycle']);
    expect(solution.issues[0]!.cycle).toEqual(['A', 'B', 'C'].map(name => translation.keyIndex.get(name)));
  });

  it('exist only under the activation that selects all their edges', () => {
    expect(solveModel(m, act('x:2')).solution.issues).toEqual([]);
  });

  it('include a key that depends on itself', () => {
    const { solution } = solveModel(model('A', '', def('a', 'A', '', 'A')), act(''));
    expect(solution.issues.map(issue => [issue.kind, issue.cycle])).toEqual([['cycle', [0]]]);
  });
});

describe('a definition selected while one of its axes is open', () => {
  const m = model('T', '', def('only', 'T', 'repo:prod'));

  it('is reported', () => {
    const { solution } = solveModel(m, act(''));
    expect(solution.issues).toEqual([]);
    expect(solution.undetermined).toEqual([0]);
  });

  it('is not reported once the axis is chosen', () => {
    expect(solveModel(m, act('repo:prod')).solution.undetermined).toEqual([]);
  });
});

describe('malformed input', () => {
  const base = (): { -readonly [K in keyof Problem]: Problem[K] } => ({
    axes: [2], keys: 2, bindings: [], isSet: [false, true], provided: [false, false], fallback: [NONE, NONE], roots: [],
  });
  const bad: Record<string, (p: { -readonly [K in keyof Problem]: Problem[K] }) => void> = {
    'per-key array length': p => { p.isSet = [false]; },
    'axis without choices': p => { p.axes = [0]; },
    'binding key': p => { p.bindings = [{ key: 5, kind: 'define', tags: [], deps: [], weak: NONE }]; },
    'tag axis': p => { p.bindings = [{ key: 0, kind: 'define', tags: [{ axis: 3, choice: 0 }], deps: [], weak: NONE }]; },
    'tag choice': p => { p.bindings = [{ key: 0, kind: 'define', tags: [{ axis: 0, choice: 2 }], deps: [], weak: NONE }]; },
    'two tags on one axis': p => { p.bindings = [{ key: 0, kind: 'define', tags: [{ axis: 0, choice: 0 }, { axis: 0, choice: 1 }], deps: [], weak: NONE }]; },
    'dependency': p => { p.bindings = [{ key: 0, kind: 'define', tags: [], deps: [9], weak: NONE }]; },
    'definition of a set': p => { p.bindings = [{ key: 1, kind: 'define', tags: [], deps: [], weak: NONE }]; },
    'mutator of a set': p => { p.bindings = [{ key: 1, kind: 'mutate', tags: [], deps: [], weak: NONE }]; },
    'element of a non-set': p => { p.bindings = [{ key: 0, kind: 'element', tags: [], deps: [], weak: NONE }]; },
    'root': p => { p.roots = [2]; },
    'fallback to itself': p => { p.fallback = [0, NONE]; },
    'fallback out of range': p => { p.fallback = [7, NONE]; },
    'unknown kind of binding': p => { p.bindings = [{ key: 0, kind: 'other' as 'define', tags: [], deps: [], weak: NONE }]; },
    'weak reference that is not an element': p => { p.bindings = [{ key: 0, kind: 'define', tags: [], deps: [], weak: 1 }]; },
    'weak reference to no key': p => { p.bindings = [{ key: 1, kind: 'element', tags: [], deps: [], weak: 9 }]; },
    'weak reference with dependencies': p => { p.bindings = [{ key: 1, kind: 'element', tags: [], deps: [0], weak: 0 }]; },
  };

  it('accepts the base problem', () => {
    expect(() => indexProblem(base())).not.toThrow();
  });

  for (const [name, change] of Object.entries(bad)) {
    it(`refuses a problem with a bad ${name}`, () => {
      const problem = base();
      change(problem);
      expect(() => indexProblem(problem)).toThrow(SolverInputError);
    });
  }

  it('lists every defect of a problem', () => {
    const problem = base();
    problem.roots = [2];
    problem.bindings = [{ key: 5, kind: 'define', tags: [], deps: [], weak: NONE }];
    try {
      indexProblem(problem);
      expect.unreachable();
    } catch (error) {
      expect((error as SolverInputError).problems).toHaveLength(2);
    }
  });

  for (const [name, activation] of Object.entries({ 'too short': [], 'with a choice out of range': [2], 'with a negative choice': [-2] })) {
    it(`refuses an activation ${name}`, () => {
      expect(() => solve(indexProblem(base()), activation)).toThrow(SolverInputError);
    });
  }
});

describe('properties on random models', () => {
  // Order lists every key after its dependencies, and solving twice gives the same solution.
  it('orders every key after its dependencies, and is deterministic', () => {
    const random = new Random(1);
    let plans = 0;
    for (let i = 0; i < 3000; i++) {
      const m = generateModel(random, `m${i}`, { sets: true, mutators: true, references: true, maxKeys: 10, maxAxes: 4 });
      const translation = translate(m);
      for (const activation of activationsOf(m, false)) {
        const sa = solverActivation(translation, activation);
        const solution = solve(translation.indexed, sa);
        expect(solve(translation.indexed, sa)).toEqual(solution);
        if (solution.issues.length > 0) {
          continue;
        }
        plans++;
        const position = new Map(solution.order.map((key, at) => [key, at]));
        for (const key of solution.order) {
          const selected = [...(solution.def[key] === NONE ? [] : [solution.def[key]!]), ...solution.mutators[key]!, ...solution.members[key]!];
          for (const binding of selected) {
            for (const dep of translation.problem.bindings[binding]!.deps) {
              const at = position.get(dep);
              if (at === undefined || at >= position.get(key)!) {
                expect.unreachable(
                  `model ${i} under {${activationString(activation)}}: ${translation.keys[key]} is ordered before its dependency ${translation.keys[dep]}\n${protocolOf(m)}`,
                );
              }
            }
          }
        }
      }
    }
    expect(plans).toBeGreaterThan(5000);
  });

  // A plan that succeeds under a partial activation survives every completion of it: no key gets
  // another binding and nothing new is reached. The only possible change is that a definition
  // which was the sole candidate while one of its axes was unset disappears, and with it the weak
  // references to its key.
  it('keeps a successful plan under every completion of its activation', () => {
    const random = new Random(99);
    let checked = 0;
    let identical = 0;
    let shrunk = 0;
    for (let i = 0; i < 4000; i++) {
      const m = generateModel(random, `m${i}`, { sets: true, mutators: true, references: true, maxKeys: 6, maxAxes: 3 });
      const translation = translate(m);
      const complete = activationsOf(m, false);
      for (const partial of activationsOf(m, true)) {
        if (partial.size === m.axes.size) {
          continue;
        }
        const base = solve(translation.indexed, solverActivation(translation, partial));
        if (base.issues.length > 0) {
          continue;
        }
        for (const completion of complete) {
          if (![...partial].every(([axis, value]) => completion.get(axis) === value)) {
            continue;
          }
          checked++;
          const got = solve(translation.indexed, solverActivation(translation, completion));
          const where = `model ${i}: under {${activationString(partial)}} and its completion {${activationString(completion)}}\n${protocolOf(m)}`;
          for (const issue of got.issues) {
            // the only admissible change: a key lost its sole, undetermined definition
            const lost = base.def[issue.key]!;
            if (issue.kind !== 'missing' || lost === NONE || !base.undetermined.includes(lost)) {
              expect.unreachable(`${issue.kind} for ${translation.keys[issue.key]}; ${where}`);
            }
          }
          got.status.forEach((status, key) => {
            if (status !== 'bound') {
              return;
            }
            // a weak reference stays a member exactly where its key is still bound
            const members = base.members[key]!.filter(element => {
              const target = translation.problem.bindings[element]!.weak;
              return target === NONE || got.status[target] === 'bound';
            });
            const same = base.status[key] === 'bound' && got.def[key] === base.def[key] &&
              got.mutators[key]!.join() === base.mutators[key]!.join() && got.members[key]!.join() === members.join();
            if (!same) {
              expect.unreachable(`key ${translation.keys[key]} is resolved differently; ${where}`);
            }
          });
          if (got.issues.length === 0) {
            identical++;
          } else {
            shrunk++;
          }
        }
      }
    }
    // the test must not lose its subject
    expect(checked).toBeGreaterThan(5000);
    expect(shrunk).toBeGreaterThan(0);
    expect(identical).toBeGreaterThan(shrunk);
  });
});

describe('depth', () => {
  it('plans a chain of 200,000 keys without exhausting the call stack', () => {
    const n = 200_000;
    const problem: Problem = {
      axes: [],
      keys: n,
      bindings: Array.from({ length: n }, (_, key) => ({ key, kind: 'define' as const, tags: [], deps: key + 1 < n ? [key + 1] : [], weak: NONE })),
      isSet: new Array<boolean>(n).fill(false),
      provided: new Array<boolean>(n).fill(false),
      fallback: new Array<number>(n).fill(NONE),
      roots: [0],
    };
    const solution = solve(indexProblem(problem), []);
    expect(solution.issues).toEqual([]);
    expect(solution.order).toHaveLength(n);
    expect(solution.order[0]).toBe(n - 1);
    expect(solution.order[n - 1]).toBe(0);
    expect(UNSET).toBe(-1);
  });
});
