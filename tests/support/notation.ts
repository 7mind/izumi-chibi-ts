/**
 * A small notation for hand-written models of the solver tests: `def('I1', 'T', 'repo:prod', 'Dep')`.
 */
import {
  type Bind,
  type Model,
  type NamedActivation,
  type NamedPoint,
  type Translation,
  declareChoices,
  makeModel,
  solverActivation,
  translate,
  upstreamView,
} from './conformance.js';
import { type Solution, solve } from '../../src/distage/solver/solve.js';

function words(text: string): string[] {
  return text.split(/\s+/).filter(word => word !== '');
}

/** "repo:prod mode:test" as points. */
export function pts(text: string): NamedPoint[] {
  return words(text).map(word => {
    const colon = word.indexOf(':');
    return { axis: word.slice(0, colon), value: word.slice(colon + 1) };
  });
}

/** "repo:prod mode:test" as an activation. */
export function act(text: string): NamedActivation {
  return new Map(pts(text).map(point => [point.axis, point.value]));
}

export function def(id: string, key: string, tags: string, ...deps: string[]): Bind {
  return { id, kind: 'plain', key, tags: pts(tags), deps, weak: undefined, ref: undefined };
}

export function mut(id: string, key: string, tags: string, ...deps: string[]): Bind {
  return { id, kind: 'mutator', key, tags: pts(tags), deps, weak: undefined, ref: undefined };
}

export function elem(id: string, set: string, tags: string, ...deps: string[]): Bind {
  return { id, kind: 'element', key: set, tags: pts(tags), deps, weak: undefined, ref: undefined };
}

/** An element that is the component of another key. */
export function ref(id: string, set: string, tags: string, target: string): Bind {
  return { id, kind: 'element', key: set, tags: pts(tags), deps: [target], weak: undefined, ref: target };
}

/** An element that is the component of another key, if something else needs that key. */
export function weak(id: string, set: string, tags: string, target: string): Bind {
  return { id, kind: 'element', key: set, tags: pts(tags), deps: [], weak: target, ref: undefined };
}

/** A model whose axes have exactly the choices its bindings mention. */
export function model(roots: string, sets: string, ...binds: Bind[]): Model {
  return makeModel('m', words(roots), words(sets), binds);
}

export interface Solved {
  readonly translation: Translation;
  readonly solution: Solution;
}

/**
 * Plans a model under an activation. A choice of the activation that the bindings do not mention
 * is still a choice of its axis: it is declared before the model is translated.
 */
export function solveModel(m: Model, activation: NamedActivation): Solved {
  for (const [axis, value] of activation) {
    if (m.axes.has(axis)) {
      declareChoices(m, axis, value);
    }
  }
  const translation = translate(m);
  return { translation, solution: solve(translation.indexed, solverActivation(translation, activation)) };
}

/**
 * Prints a solution compactly: "FAIL", or the selections ("key=id"), sets ("set=[a+b]") and
 * unbound keys ("import:key") in sorted order.
 */
export function render(m: Model, solved: Solved): string {
  const view = upstreamView(m, solved.translation, solved.solution);
  if (view === 'ERR') {
    return 'FAIL';
  }
  const parts: string[] = [];
  for (const section of view.slice('OK '.length).split(' ')) {
    const equals = section.indexOf('=');
    const name = section.slice(0, equals);
    const body = section.slice(equals + 1);
    if (body === '') {
      continue;
    }
    for (const item of body.split(name === 'imports' ? ',' : ';')) {
      parts.push(name === 'imports' ? `import:${item}` : item);
    }
  }
  return parts.sort().join(' ');
}
