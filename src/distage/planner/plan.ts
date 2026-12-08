import type { Activation } from '../model/axis.js';
import type { Binding } from '../model/binding.js';
import { type DIKey, KeyMap } from '../model/key.js';

export type PlanStepKind =
  /** a component is made by a binding, and changed by modifications */
  | 'make'
  /** a set is collected from its elements */
  | 'set'
  /** the component comes from the parent locator, or from the enclosing plan of a subcontext */
  | 'import'
  /** the component is supplied with every run of a subcontext */
  | 'local';

/** One step of a plan: how the component of one key comes to be. */
export interface PlanStep {
  readonly kind: PlanStepKind;
  readonly key: DIKey<unknown>;
  /** The keys of the same plan that the step needs; they come earlier in the plan. */
  readonly dependencies: readonly DIKey<unknown>[];
  /** For `make`: the selected binding. */
  readonly binding: Binding | undefined;
  /** For `make`: the modifications that apply, in order. */
  readonly modifications: readonly Binding[];
  /** For `set`: the elements that are members, in the order of their definition. */
  readonly elements: readonly Binding[];
  /** For the `make` of a subcontext: the plan of its runs. */
  readonly subplan: Plan | undefined;
  /**
   * For `make`: the binding was the only candidate while an axis of its tags had no choice. Under
   * a completion of the activation that chooses otherwise, the key is no longer made by it.
   */
  readonly undetermined: boolean;
}

function openAxes(binding: Binding, activation: Activation): string[] {
  return binding.tags.filter(tag => activation.choiceOf(tag.axis) === undefined).map(tag => tag.axis.name);
}

function describeStep(step: PlanStep, activation: Activation): string {
  switch (step.kind) {
    case 'import':
      return `import ${step.key}`;
    case 'local':
      return `local ${step.key}`;
    case 'set':
      return `${step.key} := {${step.elements.map(element => `${element.description}${tagsOf(element)}`).join('; ')}}`;
    case 'make': {
      const binding = step.binding as Binding;
      const modifications = step.modifications.map(modification => `; modified by ${modification.description}${tagsOf(modification)}`).join('');
      const open = step.undetermined ? ` (the only candidate; ${openAxes(binding, activation).join(', ')} has no choice)` : '';
      return `${step.key} := ${binding.description}${tagsOf(binding)}${open}${modifications}`;
    }
  }
}

function tagsOf(binding: Binding): string {
  return binding.tags.length === 0 ? '' : ` [${binding.tags.join(', ')}]`;
}

/**
 * What an injector decided: which bindings make the roots under an activation, and in which
 * order. A plan is computed from declared dependencies alone: no provider has run. It is immutable
 * and can be executed any number of times.
 */
export class Plan {
  private readonly index = new KeyMap<number>();

  /** @internal plans are made by an injector */
  constructor(
    readonly activation: Activation,
    readonly roots: readonly DIKey<unknown>[],
    /** The steps in an order of execution: every step comes after the steps it depends on. */
    readonly steps: readonly PlanStep[],
  ) {
    steps.forEach((step, i) => {
      this.index.set(step.key, i);
      Object.freeze(step.dependencies);
      Object.freeze(step.modifications);
      Object.freeze(step.elements);
      Object.freeze(step);
    });
    Object.freeze(steps);
    Object.freeze(roots);
    Object.freeze(this);
  }

  /** The position of the step of a key, or undefined when the plan does not have the key. */
  indexOf(key: DIKey<unknown>): number | undefined {
    return this.index.get(key);
  }

  /** The step of a key, or undefined when the plan does not have the key. */
  step(key: DIKey<unknown>): PlanStep | undefined {
    const index = this.index.get(key);
    return index === undefined ? undefined : this.steps[index];
  }

  /** The keys of the plan in the order of execution. */
  keys(): readonly DIKey<unknown>[] {
    return this.steps.map(step => step.key);
  }

  private lines(indent: string): string[] {
    const width = String(this.steps.length).length;
    return this.steps.flatMap((step, i) => [
      `${indent}${String(i + 1).padStart(width)}. ${describeStep(step, this.activation)}`,
      ...(step.subplan === undefined ? [] : step.subplan.lines(`${indent}${' '.repeat(width + 2)}`)),
    ]);
  }

  toString(): string {
    return [`Plan of [${this.roots.join(', ')}] under ${this.activation}:`, ...this.lines('  ')].join('\n');
  }

  /** The plan as a graph in the DOT language of Graphviz: an edge leads from a component to what it needs. */
  toDot(): string {
    const quote = (text: string): string => `"${text.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`;
    const lines = ['digraph plan {', '  rankdir=LR;', '  node [shape=box];'];
    const emit = (plan: Plan, prefix: string, indent: string): void => {
      plan.steps.forEach((step, i) => {
        const id = quote(`${prefix}${i}`);
        const shape = step.kind === 'import' || step.kind === 'local' ? ', style=dashed' : plan.roots.some(root => root.equals(step.key)) ? ', penwidth=2' : '';
        lines.push(`${indent}${id} [label=${quote(describeStep(step, plan.activation))}${shape}];`);
        for (const dependency of step.dependencies) {
          lines.push(`${indent}${id} -> ${quote(`${prefix}${plan.indexOf(dependency)}`)};`);
        }
        if (step.subplan !== undefined) {
          lines.push(`${indent}subgraph ${quote(`cluster_${prefix}${i}`)} {`, `${indent}  label=${quote(`runs of ${step.key}`)};`);
          emit(step.subplan, `${prefix}${i}.`, `${indent}  `);
          lines.push(`${indent}}`);
        }
      });
    };
    emit(this, 's', '  ');
    lines.push('}');
    return lines.join('\n');
  }
}
