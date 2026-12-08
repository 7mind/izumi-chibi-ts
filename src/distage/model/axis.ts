import { DefinitionError, type DefinitionProblem } from './errors.js';
import type { Origin } from './origin.js';

function definitionError(message: string): DefinitionError {
  return new DefinitionError([{ message, origin: undefined }]);
}

/**
 * A dimension along which an application varies, with its choices:
 *
 *     const Repo = Axis.of('repo', ['prod', 'dummy']);
 *
 * An axis is identified by its name. Two axes of one name that are used together must have the
 * same choices.
 */
export class Axis<out C extends string = string> {
  private constructor(
    readonly name: string,
    readonly choices: readonly C[],
  ) {
    Object.freeze(this);
  }

  static of<const C extends readonly [string, ...string[]]>(name: string, choices: C): Axis<C[number]> {
    if (typeof name !== 'string' || name === '') {
      throw definitionError('the name of an axis must be a non-empty string');
    }
    if (!Array.isArray(choices) || choices.length === 0) {
      throw definitionError(`axis ${name}: an axis needs at least one choice`);
    }
    for (const choice of choices) {
      if (typeof choice !== 'string' || choice === '') {
        throw definitionError(`axis ${name}: a choice must be a non-empty string`);
      }
    }
    if (new Set(choices).size !== choices.length) {
      throw definitionError(`axis ${name}: the choices [${choices.join(', ')}] repeat`);
    }
    return new Axis(name, Object.freeze([...choices]));
  }

  /** The point of the axis at one of its choices. */
  is(choice: C): AxisPoint {
    if (!this.choices.includes(choice)) {
      throw definitionError(`axis ${this.name} has no choice ${JSON.stringify(choice)}; its choices are [${this.choices.join(', ')}]`);
    }
    return new AxisPoint(this, choice);
  }

  toString(): string {
    return `${this.name}:[${this.choices.join(', ')}]`;
  }
}

/** One choice of one axis, such as `repo:prod`. */
export class AxisPoint {
  /** @internal use {@link Axis.is} or {@link AxisPoint.of} */
  constructor(
    readonly axis: Axis,
    readonly choice: string,
  ) {
    Object.freeze(this);
  }

  /** The point of an axis at one of its choices: `AxisPoint.of(Repo, 'prod')` is `Repo.is('prod')`. */
  static of<C extends string>(axis: Axis<C>, choice: NoInfer<C>): AxisPoint {
    return axis.is(choice);
  }

  toString(): string {
    return `${this.axis.name}:${this.choice}`;
  }
}

/**
 * Normalises points: sorted by the name of the axis, one per axis. Two different choices of one
 * axis are a mistake; the same choice twice is one point.
 */
export function normalisePoints(points: readonly AxisPoint[], what: string): readonly AxisPoint[] {
  const byAxis = new Map<string, AxisPoint>();
  for (const point of points) {
    if (!(point instanceof AxisPoint)) {
      throw definitionError(`${what}: expected a point of an axis such as Repo.is('prod')`);
    }
    const seen = byAxis.get(point.axis.name);
    if (seen !== undefined && seen.choice !== point.choice) {
      throw definitionError(`${what}: two choices of the axis ${point.axis.name}: ${seen.choice} and ${point.choice}`);
    }
    byAxis.set(point.axis.name, seen ?? point);
  }
  return Object.freeze([...byAxis.values()].sort((a, b) => (a.axis.name < b.axis.name ? -1 : a.axis.name > b.axis.name ? 1 : 0)));
}

/**
 * The choices under which an object graph is planned: at most one per axis. An axis without a
 * choice is left open; planning succeeds as long as no decision depends on it.
 */
export class Activation {
  static readonly empty: Activation = new Activation(Object.freeze([]));

  private constructor(readonly points: readonly AxisPoint[]) {
    Object.freeze(this);
  }

  static of(...points: AxisPoint[]): Activation {
    return points.length === 0 ? Activation.empty : new Activation(normalisePoints(points, 'activation'));
  }

  /** The activation with these choices added; a choice of an axis that already has one replaces it. */
  with(...points: AxisPoint[]): Activation {
    const replaced = new Set(normalisePoints(points, 'activation').map(point => point.axis.name));
    return Activation.of(...this.points.filter(point => !replaced.has(point.axis.name)), ...points);
  }

  /** The choice of an axis, or undefined when the axis is open. */
  choiceOf(axis: Axis | string): string | undefined {
    const name = typeof axis === 'string' ? axis : axis.name;
    return this.points.find(point => point.axis.name === name)?.choice;
  }

  toString(): string {
    return `{${this.points.join(', ')}}`;
  }
}

/**
 * The axes that are used together, by name. Two axes of one name must have the same choices; the
 * first one met gives the order of the choices.
 */
export class AxisSpace {
  readonly axes: Axis[] = [];
  readonly problems: DefinitionProblem[] = [];
  private readonly byName = new Map<string, Axis>();
  private readonly seen = new Set<Axis>();

  add(points: readonly AxisPoint[], origin: Origin | undefined): void {
    for (const { axis } of points) {
      if (this.seen.has(axis)) {
        continue;
      }
      this.seen.add(axis);
      const first = this.byName.get(axis.name);
      if (first === undefined) {
        this.byName.set(axis.name, axis);
        this.axes.push(axis);
      } else if (first.choices.length !== axis.choices.length || axis.choices.some(choice => !first.choices.includes(choice))) {
        this.problems.push({ message: `the axis ${axis.name} is declared with the choices [${first.choices.join(', ')}] and with [${axis.choices.join(', ')}]`, origin });
      }
    }
  }

  /** The axis of a name that was added. */
  axis(name: string): Axis | undefined {
    return this.byName.get(name);
  }
}
