/**
 * A model of the conformance tests as a module of the public API, and a plan printed the way the
 * oracle prints an upstream plan.
 */
import { Activation, Axis, type AxisPoint, type Binding, DIKey, Injector, type Locator, ModuleDef, type Plan, PlanningError } from '../../src/distage/index.js';
import type { Model, NamedActivation } from './conformance.js';

export interface PublicModel {
  readonly module: ModuleDef;
  readonly roots: readonly DIKey<unknown>[];
  /** the id of the definition of the model that a binding of the module came from */
  readonly ids: ReadonlyMap<Binding, string>;
  readonly axes: ReadonlyMap<string, Axis>;
  /** a locator that has a component for every key that is not a set */
  readonly outside: Locator;
  /** the name of a key in the model */
  nameOf(key: DIKey<unknown>): string;
}

export function publicModel(model: Model): PublicModel {
  const sets = new Set(model.sets);
  const tokens = new Map<string, DIKey<string>>();
  const names = new Map<object, string>();
  const token = (name: string): DIKey<string> => {
    let key = tokens.get(name);
    if (key === undefined) {
      key = DIKey.token<string>(name);
      tokens.set(name, key);
      names.set(key.identity, name);
    }
    return key;
  };
  const keyOf = (name: string): DIKey<unknown> => (sets.has(name) ? DIKey.set(token(name)) : token(name));
  const axes = new Map<string, Axis>();
  for (const [name, choices] of model.axes) {
    axes.set(name, Axis.of(name, choices as [string, ...string[]]));
  }
  const points = (tags: readonly { axis: string; value: string }[]): AxisPoint[] => tags.map(tag => axes.get(tag.axis)!.is(tag.value));

  const ids = new Map<Binding, string>();
  let module = new ModuleDef();
  const added = (next: ModuleDef, id: string): void => {
    ids.set(next.bindings[next.bindings.length - 1]!, id);
    module = next;
  };
  for (const set of model.sets) {
    module = module.many(token(set)).declare();
  }
  for (const bind of model.binds) {
    const deps = bind.deps.map(keyOf);
    const tags = points(bind.tags);
    if (bind.kind === 'plain') {
      added(module.make(token(bind.key)).tagged(...tags).from().func(deps, () => bind.id), bind.id);
    } else if (bind.kind === 'mutator') {
      added(module.modify(token(bind.key)).tagged(...tags).by(deps, current => current), bind.id);
    } else if (bind.weak !== undefined) {
      added(module.many(token(bind.key)).tagged(...tags).from().weak(token(bind.weak)), bind.id);
    } else if (bind.ref !== undefined) {
      added(module.many(token(bind.key)).tagged(...tags).from().ref(token(bind.ref)), bind.id);
    } else {
      added(module.many(token(bind.key)).tagged(...tags).from().func(deps, () => bind.id), bind.id);
    }
  }
  const roots = model.roots.map(keyOf);
  // upstream imports what nothing binds; here that takes a parent locator that has it
  const plain = [...new Set([...model.roots, ...model.binds.flatMap(bind => [bind.key, ...bind.deps, ...(bind.weak === undefined ? [] : [bind.weak])])])].filter(name => !sets.has(name));
  const outsideModule = plain.reduce((m, name) => m.make(token(name)).from().value(`outside:${name}`), new ModuleDef());
  const outside = new Injector().produce(outsideModule, plain.map(token));
  return { module, roots, ids, axes, outside, nameOf: key => names.get(key.identity)! };
}

export function publicActivation(model: PublicModel, activation: NamedActivation): Activation {
  return Activation.of(...[...activation].map(([axis, value]) => model.axes.get(axis)!.is(value)));
}

/** Prints a plan as `upstreamView` of the conformance support prints a solution. */
export function planView(model: PublicModel, plan: Plan): string {
  const calls: string[] = [];
  const sets: string[] = [];
  const imports: string[] = [];
  for (const step of plan.steps) {
    const name = model.nameOf(step.key);
    if (step.kind === 'import') {
      imports.push(name);
    } else if (step.kind === 'set') {
      const members = step.elements.map(element =>
        element.weak !== undefined
          ? `weak:${model.nameOf(element.weak)}`
          : element.description.startsWith('reference to ')
            ? `ref:${model.nameOf(element.provider!.dependencies[0]!)}`
            : model.ids.get(element)!);
      sets.push(`${name}=[${members.sort().join('+')}]`);
    } else if (step.kind === 'make') {
      calls.push(`${name}=${[step.binding!, ...step.modifications].map(binding => model.ids.get(binding)!).sort().join('+')}`);
    }
  }
  return `OK calls=${calls.sort().join(';')} sets=${sets.sort().join(';')} imports=${imports.sort().join(',')}`;
}

/** Plans a model through the public API with everything unbound available from outside. */
export function planPublicly(model: PublicModel, activation: NamedActivation): string {
  try {
    return planView(model, Injector.inherit(model.outside).plan(model.module, model.roots, { activation: publicActivation(model, activation) }));
  } catch (error) {
    if (error instanceof PlanningError) {
      return 'ERR';
    }
    throw error;
  }
}
