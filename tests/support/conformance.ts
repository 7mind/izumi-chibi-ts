/**
 * Small synthetic modules by name, the line protocol in which Gore recorded the answers of Scala
 * distage about them, and their translation into problems of the solver.
 *
 * A port of `internal/conformance` of github.com/7mind/gore (model.go, protocol.go). The Scala
 * driver that records a corpus lives there; this repository only replays what was recorded.
 */
import { Random } from './random.js';
import {
  type IndexedProblem,
  NONE,
  type Point,
  type Problem,
  type SolverActivation,
  type SolverBinding,
  UNSET,
  evalTags,
  indexProblem,
} from '../../src/distage/solver/problem.js';
import { type Solution } from '../../src/distage/solver/solve.js';

/** One choice on one axis, by name. */
export interface NamedPoint {
  readonly axis: string;
  readonly value: string;
}

export type BindKind = 'plain' | 'mutator' | 'element';

/** One binding of a model. */
export interface Bind {
  readonly id: string;
  readonly kind: BindKind;
  /** the target key; for a set element, the key of the set */
  readonly key: string;
  readonly tags: readonly NamedPoint[];
  readonly deps: readonly string[];
  /** for an element that is a weak reference, the key it refers to */
  readonly weak: string | undefined;
  /** for an element that is the component of another key, that key; it is then the only dependency */
  readonly ref: string | undefined;
}

/** A partial assignment of axes, by name. */
export type NamedActivation = ReadonlyMap<string, string>;

/** A synthetic module with named keys, axes and bindings. */
export interface Model {
  readonly id: string;
  /**
   * An axis and its choices, sorted. The Scala verifier infers the choices from the tags, so a
   * generated model declares exactly the choices its bindings mention.
   */
  readonly axes: Map<string, string[]>;
  readonly sets: readonly string[];
  readonly binds: readonly Bind[];
  readonly roots: readonly string[];
}

export function pointString(point: NamedPoint): string {
  return `${point.axis}:${point.value}`;
}

export function activationString(activation: NamedActivation): string {
  if (activation.size === 0) {
    return '-';
  }
  return [...activation].map(([axis, value]) => `${axis}:${value}`).sort().join(',');
}

function addChoice(axes: Map<string, string[]>, point: NamedPoint): void {
  const choices = axes.get(point.axis) ?? [];
  if (!choices.includes(point.value)) {
    choices.push(point.value);
    choices.sort();
  }
  axes.set(point.axis, choices);
}

/** Builds a model whose axes have exactly the choices its bindings mention. */
export function makeModel(id: string, roots: readonly string[], sets: readonly string[], binds: readonly Bind[]): Model {
  const axes = new Map<string, string[]>();
  for (const bind of binds) {
    for (const tag of bind.tags) {
      addChoice(axes, tag);
    }
  }
  return { id, axes, sets, binds, roots };
}

/** Adds choices that no binding mentions. */
export function declareChoices(model: Model, axis: string, ...values: string[]): Model {
  for (const value of values) {
    addChoice(model.axes, { axis, value });
  }
  return model;
}

export function axisNames(model: Model): string[] {
  return [...model.axes.keys()].sort();
}

/**
 * The assignments of the model's axes. With `partial` set, an axis may also be left without a
 * choice.
 */
export function activationsOf(model: Model, partial: boolean): NamedActivation[] {
  let acts: Map<string, string>[] = [new Map()];
  for (const axis of axisNames(model)) {
    const next: Map<string, string>[] = [];
    for (const act of acts) {
      if (partial) {
        next.push(act);
      }
      for (const value of model.axes.get(axis)!) {
        next.push(new Map(act).set(axis, value));
      }
    }
    acts = next;
  }
  return acts;
}

/** Renders the model in the line protocol, with a request to plan it under each of the activations. */
export function protocolOf(model: Model, activations: readonly NamedActivation[] = []): string {
  const tagsString = (tags: readonly NamedPoint[]): string =>
    tags.length === 0 ? '-' : tags.map(pointString).sort().join(',');
  const listString = (xs: readonly string[]): string => (xs.length === 0 ? '-' : xs.join(','));
  const lines = [`MODEL ${model.id}`];
  for (const set of model.sets) {
    lines.push(`SET ${set}`);
  }
  for (const bind of model.binds) {
    switch (bind.kind) {
      case 'plain':
        lines.push(`BIND ${bind.id} ${bind.key} ${tagsString(bind.tags)} ${listString(bind.deps)}`);
        break;
      case 'mutator':
        lines.push(`MUT ${bind.id} ${bind.key} ${tagsString(bind.tags)} ${listString(bind.deps)}`);
        break;
      case 'element':
        if (bind.weak !== undefined) {
          lines.push(`WEAK ${bind.id} ${bind.weak} ${bind.key} ${tagsString(bind.tags)}`);
        } else if (bind.ref !== undefined) {
          lines.push(`REF ${bind.id} ${bind.ref} ${bind.key} ${tagsString(bind.tags)}`);
        } else {
          // every element has an implementation of its own
          lines.push(`SETEL ${bind.id} ${bind.id} ${bind.key} ${tagsString(bind.tags)} ${listString(bind.deps)}`);
        }
        break;
    }
  }
  lines.push(`ROOTS ${listString(model.roots)}`);
  activations.forEach((activation, i) => {
    lines.push(`ACT a${i} ${activationString(activation)}`);
  });
  lines.push('END');
  return lines.join('\n');
}

/** Maps the names of a model to the integers of a solver problem. */
export interface Translation {
  readonly problem: Problem;
  readonly indexed: IndexedProblem;
  /** key index -> name */
  readonly keys: readonly string[];
  readonly keyIndex: ReadonlyMap<string, number>;
  /** axis index -> name */
  readonly axes: readonly string[];
  readonly axisIndex: ReadonlyMap<string, number>;
  readonly choiceIndex: readonly ReadonlyMap<string, number>[];
}

/**
 * Builds the solver problem of a model. Keys that the model only mentions as dependencies or roots
 * exist in the problem without bindings.
 */
export function translate(model: Model): Translation {
  const keys: string[] = [];
  const keyIndex = new Map<string, number>();
  const key = (name: string): number => {
    let index = keyIndex.get(name);
    if (index === undefined) {
      index = keys.length;
      keyIndex.set(name, index);
      keys.push(name);
    }
    return index;
  };
  const axes = axisNames(model);
  const axisIndex = new Map<string, number>();
  const choiceIndex: Map<string, number>[] = [];
  const axisSizes: number[] = [];
  axes.forEach((axis, i) => {
    axisIndex.set(axis, i);
    const choices = model.axes.get(axis)!;
    choiceIndex.push(new Map(choices.map((value, j) => [value, j])));
    axisSizes.push(choices.length);
  });
  const setKeys = new Set<number>();
  for (const set of model.sets) {
    setKeys.add(key(set));
  }
  const bindings: SolverBinding[] = [];
  for (const bind of model.binds) {
    const target = key(bind.key);
    const tags: Point[] = bind.tags.map(tag => {
      const axis = axisIndex.get(tag.axis);
      const choice = axis === undefined ? undefined : choiceIndex[axis]!.get(tag.value);
      if (axis === undefined || choice === undefined) {
        throw new Error(`binding ${bind.id}: unknown choice ${pointString(tag)}`);
      }
      return { axis, choice };
    });
    const deps = bind.deps.map(key);
    bindings.push({
      key: target,
      kind: bind.kind === 'plain' ? 'define' : bind.kind === 'mutator' ? 'mutate' : 'element',
      tags,
      deps,
      weak: bind.weak === undefined ? NONE : key(bind.weak),
    });
  }
  const roots = model.roots.map(key);
  const n = keys.length;
  const problem: Problem = {
    axes: axisSizes,
    keys: n,
    bindings,
    isSet: keys.map((_, i) => setKeys.has(i)),
    provided: new Array<boolean>(n).fill(false),
    fallback: new Array<number>(n).fill(NONE),
    roots,
  };
  return { problem, indexed: indexProblem(problem), keys, keyIndex, axes, axisIndex, choiceIndex };
}

/** Converts a named activation to the solver's form. */
export function solverActivation(translation: Translation, activation: NamedActivation): SolverActivation {
  const out = new Array<number>(translation.axes.length).fill(UNSET);
  for (const [axis, value] of activation) {
    const index = translation.axisIndex.get(axis);
    if (index === undefined) {
      // an axis that no binding mentions cannot influence the plan
      continue;
    }
    const choice = translation.choiceIndex[index]!.get(value);
    if (choice === undefined) {
      throw new Error(`unknown choice ${axis}:${value}`);
    }
    out[index] = choice;
  }
  return out;
}

/**
 * Renders a solution the way the oracle prints an upstream plan, so the two can be compared as
 * strings.
 *
 * Upstream turns a reached key without a binding into an import and still returns a plan; here
 * that is a `missing` issue. Every other issue corresponds to an upstream error.
 */
export function upstreamView(model: Model, translation: Translation, solution: Solution): string {
  const missing = new Set<number>();
  for (const issue of solution.issues) {
    if (issue.kind !== 'missing') {
      return 'ERR';
    }
    missing.add(issue.key);
  }
  const calls: string[] = [];
  const sets: string[] = [];
  const imports: string[] = [];
  for (const name of [...translation.keys].sort()) {
    const k = translation.keyIndex.get(name)!;
    if (missing.has(k)) {
      imports.push(name);
    } else if (solution.status[k] !== 'bound') {
      continue;
    } else if (translation.problem.isSet[k] === true) {
      // an element with a provider is known by its id, a reference by what it refers to
      const ids = solution.members[k]!.map(e => {
        const bind = model.binds[e]!;
        return bind.weak !== undefined ? `weak:${bind.weak}` : bind.ref !== undefined ? `ref:${bind.ref}` : bind.id;
      }).sort();
      sets.push(`${name}=[${ids.join('+')}]`);
    } else {
      const ids = [model.binds[solution.def[k]!]!.id, ...solution.mutators[k]!.map(m => model.binds[m]!.id)].sort();
      calls.push(`${name}=${ids.join('+')}`);
    }
  }
  sets.sort();
  return `OK calls=${calls.join(';')} sets=${sets.join(';')} imports=${imports.join(',')}`;
}

/**
 * Reports whether upstream refuses to plan because of a set element or a mutator anywhere in the
 * module whose axis has no choice. Upstream makes that check before it knows what the roots
 * reach; this port makes it for reached keys only.
 */
export function upstreamModuleWideFailure(model: Model, translation: Translation, activation: SolverActivation): boolean {
  return model.binds.some((bind, i) => bind.kind !== 'plain' && evalTags(translation.problem.bindings[i]!.tags, activation) >= 0);
}

/** One recorded answer of the upstream planner. */
export interface Case {
  readonly model: Model;
  readonly actId: string;
  readonly activation: NamedActivation;
  /** "ERR" or the "OK calls=... sets=... imports=..." line */
  readonly upstream: string;
}

/** A recorded run of the oracle. */
export interface Corpus {
  readonly header: readonly string[];
  readonly models: readonly Model[];
  readonly cases: readonly Case[];
}

function parseList(text: string): string[] {
  return text === '-' ? [] : text.split(',');
}

function parsePoints(text: string): NamedPoint[] {
  return parseList(text).map(item => {
    const colon = item.indexOf(':');
    if (colon < 0) {
      throw new Error(`bad point "${item}"`);
    }
    return { axis: item.slice(0, colon), value: item.slice(colon + 1) };
  });
}

/**
 * Reads a corpus: comment lines, then "== INPUT" with the protocol text, then "== OUTPUT" with
 * the oracle's answers.
 */
export function parseCorpus(text: string): Corpus {
  const header: string[] = [];
  const models: Model[] = [];
  const pending: { model: Model; id: string; activation: NamedActivation }[] = [];
  const answers = new Map<string, string>();
  let current: { id: string; sets: string[]; binds: Bind[]; roots: string[] } | undefined;
  // the requests about the model that is being read; it is complete only at END
  const pendingActs: { id: string; activation: NamedActivation }[] = [];
  let section = '';
  const lines = text.split('\n');
  lines.forEach((line, index) => {
    const fail = (message: string): never => {
      throw new Error(`corpus line ${index + 1}: ${message}`);
    };
    if (line === '') {
      return;
    }
    if (line.startsWith('#')) {
      header.push(line.slice(1).trim());
      return;
    }
    if (line.startsWith('== ')) {
      section = line.slice(3);
      return;
    }
    const f = line.split(' ');
    if (section === 'INPUT') {
      if (f[0] === 'MODEL' && f.length === 2) {
        current = { id: f[1]!, sets: [], binds: [], roots: [] };
      } else if (current === undefined) {
        fail(`${f[0]} outside a model`);
      } else if (f[0] === 'SET' && f.length === 2) {
        current.sets.push(f[1]!);
      } else if (((f[0] === 'BIND' || f[0] === 'MUT') && f.length === 5) || (f[0] === 'SETEL' && f.length === 6)) {
        if (f[0] === 'SETEL') {
          if (f[2] !== f[1]) {
            fail(`element ${f[1]} shares the implementation ${f[2]}: not representable here`);
          }
          current.binds.push({ id: f[1]!, kind: 'element', key: f[3]!, tags: parsePoints(f[4]!), deps: parseList(f[5]!), weak: undefined, ref: undefined });
        } else {
          current.binds.push({ id: f[1]!, kind: f[0] === 'MUT' ? 'mutator' : 'plain', key: f[2]!, tags: parsePoints(f[3]!), deps: parseList(f[4]!), weak: undefined, ref: undefined });
        }
      } else if ((f[0] === 'WEAK' || f[0] === 'REF') && f.length === 5) {
        // WEAK <id> <target> <set> <tags>: the component of the target, if something else needs it
        // REF <id> <target> <set> <tags>: the component of the target
        if (f[0] === 'WEAK') {
          current.binds.push({ id: f[1]!, kind: 'element', key: f[3]!, tags: parsePoints(f[4]!), deps: [], weak: f[2]!, ref: undefined });
        } else {
          current.binds.push({ id: f[1]!, kind: 'element', key: f[3]!, tags: parsePoints(f[4]!), deps: [f[2]!], weak: undefined, ref: f[2]! });
        }
      } else if (f[0] === 'ROOTS' && f.length === 2) {
        current.roots = parseList(f[1]!);
      } else if (f[0] === 'ACT' && f.length === 3) {
        pendingActs.push({ id: f[1]!, activation: new Map(parsePoints(f[2]!).map(p => [p.axis, p.value])) });
      } else if (f[0] === 'VERIFY' && f.length === 3) {
        // answers of the upstream verifier are not conformance targets
      } else if (f[0] === 'END' && f.length === 1) {
        const model = makeModel(current.id, current.roots, current.sets, current.binds);
        models.push(model);
        for (const act of pendingActs) {
          pending.push({ model, id: act.id, activation: act.activation });
        }
        pendingActs.length = 0;
        current = undefined;
      } else {
        fail(`unexpected input line "${line}"`);
      }
    } else if (section === 'OUTPUT') {
      if (f[0] === 'PLAN') {
        if (f.length < 4) {
          fail(`unexpected answer "${line}"`);
        }
        const answer = f.slice(3).join(' ');
        if (answer.startsWith('ERR')) {
          answers.set(`${f[1]} ${f[2]}`, 'ERR');
        } else if (answer.startsWith('OK ')) {
          answers.set(`${f[1]} ${f[2]}`, answer);
        } else {
          fail(`the oracle neither planned nor refused: "${line}"`);
        }
      } else if (f[0] !== 'VER') {
        fail(`unexpected answer "${line}"`);
      }
    } else {
      fail(`line outside a section: "${line}"`);
    }
  });
  const cases: Case[] = pending.map(p => {
    const upstream = answers.get(`${p.model.id} ${p.id}`);
    if (upstream === undefined) {
      throw new Error(`no answer for model ${p.model.id} activation ${p.id}`);
    }
    return { model: p.model, actId: p.id, activation: p.activation, upstream };
  });
  return { header, models, cases };
}

/** Shapes random models. */
export interface GenOptions {
  readonly sets: boolean;
  readonly mutators: boolean;
  /** some set elements are references to other keys, weak or not */
  readonly references: boolean;
  readonly maxKeys: number;
  readonly maxAxes: number;
}

/**
 * Builds a random acyclic model.
 *
 * Two shapes that upstream accepts are left out on purpose, because this port defines them
 * differently (docs/activation-semantics.md): set elements that share one implementation, and
 * mutators of a key that may have no definition. Every mutated key has an untagged definition.
 */
export function generateModel(random: Random, id: string, options: GenOptions): Model {
  const axisCount = 1 + random.intn(options.maxAxes);
  const pool = new Map<string, string[]>();
  const names: string[] = [];
  for (let i = 0; i < axisCount; i++) {
    const name = `x${i}`;
    names.push(name);
    const values: string[] = [];
    const count = 2 + random.intn(2);
    for (let j = 0; j < count; j++) {
      values.push(`v${j}`);
    }
    pool.set(name, values);
  }
  const randomTags = (probability: number): NamedPoint[] => {
    const tags: NamedPoint[] = [];
    for (const axis of names) {
      if (random.chance(probability)) {
        const values = pool.get(axis)!;
        tags.push({ axis, value: values[random.intn(values.length)]! });
      }
    }
    return tags;
  };
  const keyCount = 2 + random.intn(options.maxKeys - 1);
  const isSet: boolean[] = [];
  for (let i = 0; i < keyCount; i++) {
    isSet.push(options.sets && random.chance(0.25));
  }
  const name = (i: number): string => (isSet[i] === true ? `s${i}` : `k${i}`);
  const randomDeps = (i: number): string[] => {
    const deps: string[] = [];
    for (let j = i + 1; j < keyCount; j++) {
      if (random.chance(0.35)) {
        deps.push(name(j));
      }
    }
    return deps;
  };
  let sequence = 0;
  const nextId = (prefix: string): string => `${prefix}${++sequence}`;
  const sets: string[] = [];
  const binds: Bind[] = [];
  for (let i = 0; i < keyCount; i++) {
    if (isSet[i] === true) {
      sets.push(name(i));
      // A reference goes to a later key that is not a set, so that the model stays acyclic, and
      // a set refers to a key at most once: upstream identifies a reference by its target.
      const referred = new Set<number>();
      for (let e = random.intn(options.references ? 5 : 4); e > 0; e--) {
        const later: number[] = [];
        for (let j = i + 1; j < keyCount; j++) {
          if (isSet[j] !== true && !referred.has(j)) {
            later.push(j);
          }
        }
        const x = options.references && later.length > 0 ? random.float() : 1;
        if (x < 0.55) {
          const target = later[random.intn(later.length)]!;
          referred.add(target);
          if (x < 0.4) {
            binds.push({ id: nextId('w'), kind: 'element', key: name(i), tags: randomTags(0.35), deps: [], weak: name(target), ref: undefined });
          } else {
            binds.push({ id: nextId('r'), kind: 'element', key: name(i), tags: randomTags(0.35), deps: [name(target)], weak: undefined, ref: name(target) });
          }
          continue;
        }
        binds.push({ id: nextId('e'), kind: 'element', key: name(i), tags: randomTags(0.35), deps: randomDeps(i), weak: undefined, ref: undefined });
      }
    } else if (options.mutators && random.chance(0.25)) {
      binds.push({ id: nextId('b'), kind: 'plain', key: name(i), tags: [], deps: randomDeps(i), weak: undefined, ref: undefined });
      for (let q = random.intn(3); q > 0; q--) {
        // tagged alternatives beside the default
        binds.push({ id: nextId('b'), kind: 'plain', key: name(i), tags: randomTags(0.45), deps: randomDeps(i), weak: undefined, ref: undefined });
      }
      for (let q = 1 + random.intn(2); q > 0; q--) {
        binds.push({ id: nextId('m'), kind: 'mutator', key: name(i), tags: randomTags(0.3), deps: randomDeps(i), weak: undefined, ref: undefined });
      }
    } else {
      for (let q = random.intn(5); q > 0; q--) {
        binds.push({ id: nextId('b'), kind: 'plain', key: name(i), tags: randomTags(0.45), deps: randomDeps(i), weak: undefined, ref: undefined });
      }
    }
  }
  const roots = [name(0)];
  if (keyCount > 2 && random.chance(0.3)) {
    roots.push(name(1));
  }
  return makeModel(id, roots, sets, binds);
}
