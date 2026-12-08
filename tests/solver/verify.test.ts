import { describe, expect, it } from 'vitest';
import { type Bind, type Model, type Translation, declareChoices, translate } from '../support/conformance.js';
import { def, model, pts, weak } from '../support/notation.js';
import { type Shape, compareWithOracle, indexProblem, randomExclusions, randomProblem } from '../support/oracle.js';
import { Random } from '../support/random.js';
import { NONE, type Point, type Problem, type SolverBinding, SolverInputError } from '../../src/distage/solver/problem.js';
import { DEFAULT_BUDGET, type Verdict, verify } from '../../src/distage/solver/verify.js';

interface Verified {
  readonly translation: Translation;
  readonly verdict: Verdict;
}

/** Verifies a model, with exclusions like "repo:dummy mode:test", and checks the verdict against the oracle. */
function verifyModel(m: Model, ...exclusions: string[]): Verified {
  const translation = translate(m);
  const excluded: Point[][] = exclusions.map(text =>
    pts(text).map(point => {
      const axis = translation.axisIndex.get(point.axis)!;
      return { axis, choice: translation.choiceIndex[axis]!.get(point.value)! };
    }));
  return { translation, verdict: compareWithOracle(m.id, translation.indexed, excluded) };
}

function unusedIds(m: Model, verdict: Verdict): string {
  return verdict.unused.map(binding => m.binds[binding]!.id).sort().join(' ');
}

describe('the verifier against planning under every activation', () => {
  // The gate of the verifier: on random problems its verdict is compared with planning under
  // every complete permitted activation.
  const shapes: Shape[] = [
    { cycles: false, sets: false, mutators: false, outside: false, weak: false, maxKeys: 6, maxAxes: 3, exclusion: 0 },
    { cycles: false, sets: true, mutators: true, outside: false, weak: false, maxKeys: 6, maxAxes: 3, exclusion: 0 },
    { cycles: false, sets: true, mutators: true, outside: false, weak: false, maxKeys: 6, maxAxes: 3, exclusion: 1 },
    { cycles: false, sets: true, mutators: true, outside: false, weak: false, maxKeys: 6, maxAxes: 3, exclusion: 2 },
    { cycles: true, sets: false, mutators: false, outside: false, weak: false, maxKeys: 5, maxAxes: 3, exclusion: 0 },
    { cycles: true, sets: true, mutators: true, outside: false, weak: false, maxKeys: 6, maxAxes: 3, exclusion: 1 },
    { cycles: true, sets: true, mutators: true, outside: true, weak: false, maxKeys: 7, maxAxes: 4, exclusion: 2 },
    { cycles: false, sets: true, mutators: true, outside: true, weak: false, maxKeys: 8, maxAxes: 4, exclusion: 1 },
    // weak references: among acyclic dependencies, with cycles, and with everything
    { cycles: false, sets: true, mutators: false, outside: false, weak: true, maxKeys: 6, maxAxes: 3, exclusion: 0 },
    { cycles: true, sets: true, mutators: false, outside: false, weak: true, maxKeys: 6, maxAxes: 3, exclusion: 0 },
    { cycles: true, sets: true, mutators: true, outside: true, weak: true, maxKeys: 7, maxAxes: 4, exclusion: 2 },
  ];
  const perShape = Number(process.env['DISTAGE_ORACLE_PROBLEMS'] ?? 4000);

  shapes.forEach((shape, index) => {
    it(`agrees on ${perShape} random problems of shape ${index}: ${JSON.stringify(shape)}`, () => {
      const random = new Random(20261206 + index);
      let failing = 0;
      let withCycles = 0;
      let unused = 0;
      let weakMembers = 0;
      for (let i = 0; i < perShape; i++) {
        const problem = randomProblem(random, shape);
        const indexed = indexProblem(problem);
        const verdict = compareWithOracle(`shape ${index}, problem ${i}`, indexed, randomExclusions(random, problem, shape.exclusion));
        failing += verdict.ok ? 0 : 1;
        withCycles += verdict.findings.some(finding => finding.kind === 'cycle') ? 1 : 0;
        unused += verdict.unused.length > 0 ? 1 : 0;
        weakMembers += problem.bindings.some((binding, b) => binding.weak !== NONE && verdict.used[b] === true) ? 1 : 0;
      }
      // the test must not lose its subject
      expect(failing).toBeGreaterThan(perShape / 5);
      expect(failing).toBeLessThan((perShape * 19) / 20);
      expect(unused).toBeGreaterThan(perShape / 50);
      if (shape.cycles) {
        expect(withCycles).toBeGreaterThan(perShape / 100);
      }
      if (shape.weak) {
        expect(weakMembers).toBeGreaterThan(perShape / 50);
      }
    });
  });
});

describe('expectations of upstream PlanVerifierTest', () => {
  // Transcribed by Gore from upstream PlanVerifierTest at izumi 27fc6cf7. The last column is what
  // the upstream verifier answers. Where it fails a module because a binding can never be selected
  // (ShadowedActivation), every complete activation still plans: here that is the list of unused
  // bindings, not a failure. Where it fails with UnsaturatedAxis, the bindings in question are
  // unreachable under every activation, and are unused here. A binding that is only ever part of
  // a conflict is never selected either, so it is unused as well.
  const f1 = (...more: Bind[]): Bind[] => [def('A', 'F1', 'a1:a'), def('B', 'F1', 'a1:b', 'F2'), ...more];
  const cases: { name: string; m: Model; ok: boolean; unused: string; upstream: string }[] = [
    { name: 'simple axis', m: model('F1', '', ...f1(def('C', 'F2', 'a2:c'), def('D', 'F2', 'a2:d'))), ok: true, unused: '', upstream: 'passes' },
    { name: 'axis fork that mentions the only applicable axis', m: model('F1', '', ...f1(def('C', 'F2', 'a1:b a2:c'), def('D', 'F2', 'a1:b a2:d'))), ok: true, unused: '', upstream: 'passes' },
    { name: 'only choice along the only applicable axis', m: model('F1', '', ...f1(def('C', 'F2', 'a1:b'))), ok: true, unused: '', upstream: 'passes' },
    { name: 'axis fork with inapplicable axes', m: model('F1', '', ...f1(def('C', 'F2', 'a1:a a2:c'), def('D', 'F2', 'a1:a a2:d'))), ok: false, unused: 'C D', upstream: 'UnsaturatedAxis' },
    { name: 'only choice along inapplicable axis', m: model('F1', '', ...f1(def('C', 'F2', 'a1:a'))), ok: false, unused: 'C', upstream: 'UnsaturatedAxis' },
    { name: 'missing import only for ImplB', m: model('F1', '', ...f1()), ok: false, unused: '', upstream: 'MissingImport' },
    { name: 'conflicting activations', m: model('F1', '', def('1', 'F1', 'a1:a'), def('2', 'F1', 'a1:b'), def('3', 'F1', 'a2:c'), def('4', 'F1', 'a2:d')), ok: false, unused: '1 2 3 4', upstream: 'UnsolvableConflict' },
    { name: 'axis-less unsolvable conflicts', m: model('F1', '', def('1', 'F1', ''), def('2', 'F1', '')), ok: false, unused: '1 2', upstream: 'DuplicateActivations' },
    { name: 'less-specific activations', m: model('F1', '', def('A', 'F1', 'a1:a'), def('A2', 'F1', 'a1:a a2:c'), def('B', 'F1', 'a1:b', 'F2'), def('C', 'F2', 'a2:c'), def('D', 'F2', 'a2:d')), ok: true, unused: '', upstream: 'passes' },
    {
      name: 'specificity activation chains',
      m: model('F1', '', def('A2', 'F1', 'a1:a'), def('A5', 'F1', 'a1:a a2:d'), def('A4', 'F1', 'a1:a a2:c a3:f'),
        def('B', 'F1', 'a1:b a2:c', 'F2'), def('A6', 'F1', 'a1:b a2:d'), def('CE', 'F2', 'a2:c a3:e'), def('C', 'F2', 'a2:c')),
      ok: true, unused: '', upstream: 'passes',
    },
    { name: 'shadowed activations', m: model('F1', '', def('A', 'F1', 'a1:a'), def('A2', 'F1', 'a1:a a2:c'), def('A3', 'F1', 'a1:a a2:d'), def('A4', 'F1', 'a1:b')), ok: true, unused: 'A', upstream: 'ShadowedActivation' },
    { name: 'shadowed defaults', m: model('F1', '', def('A', 'F1', ''), def('A2', 'F1', 'a1:a'), def('A3', 'F1', 'a1:b')), ok: true, unused: 'A', upstream: 'ShadowedActivation' },
    {
      name: 'shadowed activations in specificity chains',
      m: model('F1', '', def('A', 'F1', 'a1:a'), def('A5', 'F1', 'a1:a a2:d'), def('A2', 'F1', 'a1:a a2:c'),
        def('A3', 'F1', 'a1:a a2:c a3:e'), def('A4', 'F1', 'a1:a a2:c a3:f'), def('A6', 'F1', 'a1:b')),
      ok: true, unused: 'A A2', upstream: 'ShadowedActivation, twice',
    },
  ];
  for (const c of cases) {
    it(`${c.name} (upstream: ${c.upstream})`, () => {
      const { verdict } = verifyModel(c.m);
      expect(verdict.ok).toBe(c.ok);
      expect(unusedIds(c.m, verdict)).toBe(c.unused);
    });
  }
});

describe('declared choices', () => {
  // The choices of an axis are declared, not inferred from the tags. An untagged default beside a
  // binding for repo:prod is selected under every other choice of repo, if there is one.
  it('keep a default alive', () => {
    const m = model('T', '', def('I0', 'T', ''), def('I1', 'T', 'repo:prod'));
    // with prod as the only choice the default is never selected
    let verified = verifyModel(m);
    expect(verified.verdict.ok).toBe(true);
    expect(unusedIds(m, verified.verdict)).toBe('I0');
    // with a second choice the default is selected
    declareChoices(m, 'repo', 'dummy');
    verified = verifyModel(m);
    expect(verified.verdict.ok).toBe(true);
    expect(unusedIds(m, verified.verdict)).toBe('');
    // with dummy excluded the default is unused again; with prod excluded the binding for prod
    // could not apply anyway, which is not worth a report
    expect(unusedIds(m, verifyModel(m, 'repo:dummy').verdict)).toBe('I0');
    verified = verifyModel(m, 'repo:prod');
    expect(verified.verdict.ok).toBe(true);
    expect(unusedIds(m, verified.verdict)).toBe('');
  });

  it('do not make a binding out of reach unused: it is not looked at', () => {
    const far = model('T', '', def('t', 'T', ''), def('u', 'U', ''), def('w', 'W', 'repo:prod', 'U'));
    const { verdict } = verifyModel(far);
    expect(verdict.ok).toBe(true);
    expect(unusedIds(far, verdict)).toBe('');
  });
});

describe('what the upstream verifier misses', () => {
  // A product of two axes that is not covered, although each axis taken alone is.
  it('finds a hole across two axes', () => {
    const m = model('K', '', def('b10', 'K', 'x0:v1 x1:v0'), def('b11', 'K', 'x0:v0 x1:v1'));
    const { verdict } = verifyModel(m);
    // one issue, found in both uncovered corners
    expect(verdict.ok).toBe(false);
    expect(verdict.findings).toHaveLength(1);
    expect(verdict.findings[0]).toMatchObject({ kind: 'missing', regions: 2 });
    // the counterexample is one of the two uncovered corners
    const example = verdict.findings[0]!.example;
    expect(example[0]).toBe(example[1]);
  });

  // A region that only several exclusions forbid together must not count as examined: the same
  // part of the graph is reached again where it is permitted, and fails there. Random problems
  // rarely have this shape.
  it('does not take a jointly excluded region for examined', () => {
    const m = model('R', '',
      def('r0', 'R', 's:v0', 'K'), def('r1', 'R', 's:v1', 'K'),
      def('k1', 'K', 'q:v1'), // nothing for q:v0
      def('y', 'Y', 'q:v0'), def('z0', 'Z', 'p:v0'), def('z1', 'Z', 'p:v1'),
    );
    const { verdict } = verifyModel(m, 'p:v0 s:v0 q:v0', 'p:v1 s:v0 q:v0');
    expect(verdict.ok).toBe(false);
    expect(verdict.findings.map(finding => finding.kind)).toEqual(['missing']);
    // with the other half forbidden as well, nothing fails
    expect(verifyModel(m, 'p:v0 s:v0 q:v0', 'p:v1 s:v0 q:v0', 's:v1 q:v0').verdict.ok).toBe(true);
  });
});

describe('cycles in verification', () => {
  // A cycle among the possible dependencies is a failure only if some activation selects all its
  // edges at once.
  it('are reported where an activation realises them', () => {
    // x depends on y under prod only, y depends on x always: a cycle under prod
    const real = model('Y', '', def('xp', 'X', 'repo:prod', 'Y'), def('xd', 'X', 'repo:dummy'), def('y', 'Y', '', 'X'));
    const { translation, verdict } = verifyModel(real);
    expect(verdict.findings).toHaveLength(1);
    expect(verdict.findings[0]!.kind).toBe('cycle');
    expect(verdict.findings[0]!.cycle).toHaveLength(2);
    const prod = translation.choiceIndex[0]!.get('prod')!;
    expect(verdict.findings[0]!.cube[0]).toBe(prod);
    expect(verdict.findings[0]!.example[0]).toBe(prod);
    expect(verifyModel(real, 'repo:prod').verdict.ok).toBe(true);
  });

  it('are not reported when no activation has all their edges', () => {
    // x depends on y under prod, y on x under dummy
    const never = model('X', '', def('xp', 'X', 'repo:prod', 'Y'), def('xd', 'X', 'repo:dummy'), def('yd', 'Y', 'repo:dummy', 'X'), def('yp', 'Y', 'repo:prod'));
    expect(verifyModel(never).verdict.ok).toBe(true);
  });

  it('include a key that depends on itself', () => {
    const { verdict } = verifyModel(model('S', '', def('s', 'S', '', 'S')));
    expect(verdict.findings.map(finding => finding.cycle)).toEqual([[0]]);
  });

  // One cycle met from different sides is one finding. Under r:a the walk goes K, Y, X and closes
  // the cycle of X and Y at Y; under r:b it goes K, X, Y and closes it at X.
  it('are one finding when met from different sides', () => {
    const sides = model('K', '', def('ka', 'K', 'r:a', 'Y'), def('kb', 'K', 'r:b', 'X'), def('x', 'X', '', 'Y'), def('y', 'Y', '', 'X', 'K'));
    const { verdict } = verifyModel(sides);
    // keys by first mention: K=0, Y=1, X=2; the cycles are {K,Y}, {K,X,Y} and {Y,X}
    expect(verdict.findings.map(finding => `[${finding.cycle.join(' ')}]`).sort()).toEqual(['[0 1]', '[0 2 1]', '[1 2]']);
  });
});

describe('weak references in verification', () => {
  // upstream PlanVerifierTest, "Verifier handles weak sets": none of the four modules has an issue
  const cases: [string, Model][] = [
    ['basic case', model('Fork2', 'Fork2', weak('wc', 'Fork2', 'a1:a', 'ImplC'), weak('wd', 'Fork2', 'a1:b', 'ImplD'), def('c', 'ImplC', ''), def('d', 'ImplD', ''))],
    ['tagged referenced members', model('Fork2', 'Fork2', weak('wc', 'Fork2', 'a1:a', 'ImplC'), weak('wd', 'Fork2', 'a1:b', 'ImplD'), def('c', 'ImplC', 'a1:a'), def('d', 'ImplD', 'a1:b'))],
    ['missing original member', model('Fork2', 'Fork2', weak('wc', 'Fork2', 'a1:a', 'ImplC'), weak('wd', 'Fork2', 'a1:b', 'ImplD'), def('d', 'ImplD', ''))],
    ['named weak references are still weak', model('Fork1', 'Fork1', weak('wa', 'Fork1', '', 'ImplA'), weak('wb', 'Fork1', '', 'ImplB@missing'))],
  ];
  it.each(cases)('passes: %s', (_, m) => {
    const { verdict } = verifyModel(m);
    expect(verdict.ok).toBe(true);
    // a weak reference that never becomes a member is not reported
    expect(verdict.unused).toEqual([]);
  });

  it('says which weak references are ever members', () => {
    // K is needed under x:1 only; the first reference holds there, the second under x:2 only
    const m = model('Elems R', 'Elems', def('r1', 'R', 'x:1', 'K'), def('r2', 'R', 'x:2'), def('k', 'K', ''),
      weak('w1', 'Elems', '', 'K'), weak('w2', 'Elems', 'x:2', 'K'));
    const { verdict } = verifyModel(m);
    expect(verdict.ok).toBe(true);
    expect(m.binds.map((bind, b) => [bind.id, verdict.used[b]])).toEqual([['r1', true], ['r2', true], ['k', true], ['w1', true], ['w2', false]]);
  });

  it('finds a cycle through a weak member where an activation realises it', () => {
    // K needs the set always; the reference holds under x:1 only
    const m = model('K', 'Elems', def('k', 'K', '', 'Elems'), weak('w', 'Elems', 'x:1', 'K'));
    declareChoices(m, 'x', '2');
    const { translation, verdict } = verifyModel(m);
    expect(verdict.findings).toHaveLength(1);
    expect(verdict.findings[0]).toMatchObject({ kind: 'cycle', cube: [translation.choiceIndex[0]!.get('1')] });
    expect(verifyModel(m, 'x:1').verdict.ok).toBe(true);
  });

  it('does not report a cycle through a weak reference that is never a member there', () => {
    const m = model('K', 'Elems', def('k1', 'K', 'x:1', 'Elems'), def('k2', 'K', 'x:2'), weak('w', 'Elems', 'x:2', 'K'));
    expect(verifyModel(m).verdict.ok).toBe(true);
  });
});

describe('options of verification', () => {
  const m = model('K', '', def('a', 'K', 'x:v0'), def('b', 'K', 'x:v1'));
  const indexed = translate(m).indexed;
  const run = (excluded: Point[][], budget: number): Verdict => verify(indexed, { excluded, budget, onFinding: undefined });

  it.each([
    ['is empty', [[]], DEFAULT_BUDGET],
    ['invalid point', [[{ axis: 0, choice: 7 }]], DEFAULT_BUDGET],
    ['two points on axis', [[{ axis: 0, choice: 0 }, { axis: 0, choice: 1 }]], DEFAULT_BUDGET],
    ['the budget must be a positive integer', [], -1],
    ['the budget must be a positive integer', [], 0],
    ['the budget must be a positive integer', [], 1.5],
  ] as [string, Point[][], number][])('refuses options: %s', (message, excluded, budget) => {
    expect(() => run(excluded, budget)).toThrow(SolverInputError);
    expect(() => run(excluded, budget)).toThrow(message);
  });

  it('says so when the budget does not suffice, and that is not a success', () => {
    expect(run([], 1)).toMatchObject({ incomplete: true, ok: false, examined: 1, unused: [] });
  });

  it('needs three pairs for one key on one axis of two choices', () => {
    expect(run([], 3)).toMatchObject({ incomplete: false, ok: true, examined: 3 });
  });

  it('gives the same verdict twice', () => {
    expect(run([], DEFAULT_BUDGET)).toEqual(run([], DEFAULT_BUDGET));
  });
});

/**
 * A problem in which every key has a binding under every activation, so that nothing lets
 * verification stop early. A third of the keys fork on one axis.
 */
function layered(random: Random, keys: number, axes: number, choices: number): Problem {
  const bindings: SolverBinding[] = [];
  for (let key = 0; key < keys; key++) {
    const deps = (): number[] => {
      const out: number[] = [];
      for (let j = 0; j < 2 && key + 1 < keys; j++) {
        out.push(key + 1 + random.intn(Math.min(keys - key - 1, 40)));
      }
      return out;
    };
    if (random.chance(0.3)) {
      const axis = random.intn(axes);
      for (let choice = 0; choice < choices; choice++) {
        bindings.push({ key, kind: 'define', tags: [{ axis, choice }], deps: deps(), weak: NONE });
      }
    } else {
      bindings.push({ key, kind: 'define', tags: [], deps: deps(), weak: NONE });
    }
  }
  return {
    axes: new Array<number>(axes).fill(choices),
    keys,
    bindings,
    isSet: new Array<boolean>(keys).fill(false),
    provided: new Array<boolean>(keys).fill(false),
    fallback: new Array<number>(keys).fill(NONE),
    roots: [0],
  };
}

describe('size', () => {
  // Problems whose activation spaces are far too large to enumerate. The number of pairs examined
  // is fixed by the seed; it grows if partial activations that a more general one covers are no
  // longer dropped.
  const scale = (keys: number, axes: number, choices: number, pairs: number): void => {
    const indexed = indexProblem(layered(new Random(1), keys, axes, choices));
    const verdict = verify(indexed, { excluded: [], budget: DEFAULT_BUDGET, onFinding: undefined });
    expect(verdict.ok).toBe(true);
    expect(verdict.examined).toBe(pairs);
  };

  it('verifies 2,000 keys over 8 axes of 3 choices (6,561 activations)', () => {
    scale(2000, 8, 3, 16758);
  });

  it('verifies 5,000 keys over 16 axes of 2 choices (65,536 activations)', () => {
    scale(5000, 16, 2, 46786);
  });

  // about 5 s as a compiled module and four times that under the test runner
  it.runIf(process.env['DISTAGE_LARGE'] === '1')('verifies 20,000 keys over 20 axes of 3 choices (3.5e9 activations)', { timeout: 120_000 }, () => {
    scale(20000, 20, 3, 920351);
  });

  it('verifies a chain of 100,000 keys with a cycle at its end without exhausting the call stack', () => {
    const n = 100_000;
    const problem: Problem = {
      axes: [2],
      keys: n,
      bindings: Array.from({ length: n }, (_, key) => ({
        key,
        kind: 'define' as const,
        tags: key === n - 1 ? [{ axis: 0, choice: 1 }] : [],
        deps: [(key + 1) % n],
        weak: NONE,
      })),
      isSet: new Array<boolean>(n).fill(false),
      provided: new Array<boolean>(n).fill(false),
      fallback: new Array<number>(n).fill(NONE),
      roots: [0],
    };
    // under x:1 the last key closes a circle of all keys; under x:0 nothing binds it
    const verdict = verify(indexProblem(problem), { excluded: [], budget: DEFAULT_BUDGET, onFinding: undefined });
    expect(verdict.findings.map(finding => [finding.kind, finding.cube, finding.cycle.length]).sort()).toEqual([
      ['cycle', [1], n],
      ['missing', [0], 0],
    ]);
  });
});
