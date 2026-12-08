import type { Activation, Axis, AxisPoint } from '../distage/index.js';
import { formatAxes } from './info.js';

/** Parts the axis from its choice in `axis:choice`. */
const CHOICE_SEPARATOR = ':';

/** The choices that texts such as `repo:prod` name, and what is wrong with the texts. */
export interface ParsedChoices {
  /** One point per axis, in the order in which the axes were first named; without the axes that have a problem. */
  readonly points: readonly AxisPoint[];
  /** Every problem, each as a sentence. */
  readonly problems: readonly string[];
}

/**
 * Turns texts of the form `axis:choice` into points of the axes of an application. A text that
 * is malformed, an axis or a choice that the application does not have, and two different choices
 * on one axis are problems; the same choice twice is one choice.
 */
export function parseChoices(texts: readonly string[], axes: readonly Axis[]): ParsedChoices {
  const problems: string[] = [];
  // per axis that was named: the distinct choices given, in order
  const chosen = new Map<Axis, string[]>();
  for (const text of texts) {
    const separator = text.indexOf(CHOICE_SEPARATOR);
    const axisName = separator < 0 ? '' : text.slice(0, separator);
    const choice = separator < 0 ? '' : text.slice(separator + CHOICE_SEPARATOR.length);
    if (axisName === '' || choice === '') {
      problems.push(`invalid axis choice ${JSON.stringify(text)}: the syntax is axisName:axisChoice, as in repo:prod`);
      continue;
    }
    const axis = axes.find(candidate => candidate.name === axisName);
    if (axis === undefined) {
      problems.push(axes.length === 0
        ? `unknown axis ${JSON.stringify(axisName)}: the application has no axes`
        : `unknown axis ${JSON.stringify(axisName)}; the application has ${formatAxes(axes)}`);
      continue;
    }
    if (!axis.choices.includes(choice)) {
      problems.push(`unknown choice ${JSON.stringify(choice)} of the axis ${JSON.stringify(axisName)} (choices: ${axis.choices.join(', ')})`);
      continue;
    }
    const given = chosen.get(axis) ?? [];
    if (!given.includes(choice)) {
      chosen.set(axis, [...given, choice]);
    }
  }
  const conflicts = [...chosen].filter(([, choices]) => choices.length > 1).map(([axis, choices]) => `${axis.name}: ${choices.join(', ')}`);
  if (conflicts.length > 0) {
    problems.push(`conflicting choices, one choice can be activated on each axis: ${conflicts.join('; ')}`);
  }
  const points = [...chosen].flatMap(([axis, choices]) => (choices.length === 1 ? [axis.is(choices[0] as string)] : []));
  return { points, problems };
}

/** The axes on which an activation has no choice. */
export function unsetAxes(axes: readonly Axis[], activation: Activation): readonly Axis[] {
  return axes.filter(axis => activation.choiceOf(axis) === undefined);
}
