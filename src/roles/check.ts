import { Activation, type Axis } from '../distage/index.js';
import { parseChoices } from './activation.js';
import { type RoleBinding, roleList } from './info.js';

/** Stands for all roles in a selection. */
const ALL_ROLES = '*';
/** Precedes a role that a selection of all roles leaves out. */
const EXCLUDED_PREFIX = '-';
/** May precede the name of a role in a selection, as on a command line. */
const ROLE_PREFIX = ':';
/** Separates the combinations of an exclusion. */
const COMBINATION_SEPARATOR = '|';

/** The words of a text that are separated by white space. */
function words(text: string): string[] {
  return text.split(/\s+/).filter(word => word !== '');
}

/** The roles that a selection names, and what is wrong with the selection. */
export interface SelectedRoles {
  /** The selected roles, sorted by name; empty when the selection has a problem. */
  readonly roles: readonly RoleBinding[];
  readonly problems: readonly string[];
}

function invalidSelection(selection: string): SelectedRoles {
  return {
    roles: [],
    problems: [`invalid role selection ${JSON.stringify(selection)}; the syntax is "*" for all roles, "role1 role2" for some, "* -role1 -role2" for all but some`],
  };
}

/**
 * Applies a selection to the roles of an application: `*` or nothing for all roles,
 * `role1 role2` for these, `* -role1 -role2` for all but these. A selection that is malformed,
 * names a role that the application does not have, or leaves no role is a problem.
 */
export function selectRoles(selection: string, available: readonly RoleBinding[]): SelectedRoles {
  const given = words(selection);
  const tokens = given.length === 0 ? [ALL_ROLES] : given;
  const excluding = tokens[0] === ALL_ROLES;
  const names = excluding ? tokens.slice(1) : tokens;
  const wellFormed = excluding
    ? names.every(name => name.startsWith(EXCLUDED_PREFIX) && name.length > EXCLUDED_PREFIX.length)
    : names.every(name => !name.startsWith(EXCLUDED_PREFIX) && name !== ALL_ROLES);
  if (!wellFormed) {
    return invalidSelection(selection);
  }
  const named = new Set(names.map(name => (excluding ? name.slice(EXCLUDED_PREFIX.length) : name.startsWith(ROLE_PREFIX) ? name.slice(ROLE_PREFIX.length) : name)));
  const unknown = [...named].filter(name => !available.some(role => role.id === name));
  if (unknown.length > 0) {
    return { roles: [], problems: [`unknown roles in the selection ${JSON.stringify(selection)}: ${unknown.join(', ')}\n\n${roleList(available)}`] };
  }
  const roles = available.filter(role => named.has(role.id) !== excluding);
  if (roles.length === 0) {
    return { roles, problems: [`the selection ${JSON.stringify(selection)} leaves no role to check\n\n${roleList(available)}`] };
  }
  return { roles, problems: [] };
}

/** The combinations of choices that an exclusion names, and what is wrong with it. */
export interface ExcludedActivations {
  /** One activation per combination that is well formed. */
  readonly combinations: readonly Activation[];
  readonly problems: readonly string[];
}

/**
 * Reads combinations of choices, `axis:choice axis:choice | axis:choice`. An empty combination is
 * skipped; one that is malformed, or names an axis or a choice that the application does not have,
 * or two choices of one axis, is a problem.
 */
export function parseExclusions(text: string, axes: readonly Axis[]): ExcludedActivations {
  const combinations: Activation[] = [];
  const problems: string[] = [];
  for (const part of text.split(COMBINATION_SEPARATOR)) {
    const points = words(part);
    if (points.length === 0) {
      continue;
    }
    const choices = parseChoices(points, axes);
    if (choices.problems.length > 0) {
      problems.push(...choices.problems.map(problem => `the excluded activation ${JSON.stringify(part.trim())}: ${problem}`));
    } else {
      combinations.push(Activation.of(...choices.points));
    }
  }
  return { combinations, problems };
}
