import type { ParserSchema } from '../cli/index.js';
import type { Declared } from './declared.js';
import { roleSchema } from './role.js';

/** What an application without a name is called in the help. */
const UNNAMED_TITLE = 'role application launcher';
const UNNAMED_PROGRAM = 'launcher';

/**
 * The description of the command line of an application, which `:help` prints: the name and the
 * version, the options of the launcher and of the application, the axes with their choices, and
 * every role with its options, sorted by name.
 */
export function helpSchema(name: string, version: string, declared: Declared): ParserSchema {
  const program = name === '' ? UNNAMED_PROGRAM : name;
  const title = name === '' ? UNNAMED_TITLE : `${name} ${version}`.trim();
  const doc = `${title}\n\nGeneral commandline format:\n\n  * ${program} [launcher options] [:role-name [role options] -- <role-args>]`;
  const example = `Notes:\n\n  * Example:\n\n    ${program} :help :my-role -- my-role-arg :role2`;
  const choices = declared.axes.length === 0 ? '' : `\n\nAvailable functionality choices:\n${declared.axes.map(axis => `\n  - ${axis.name}: ${axis.choices.join(', ')}`).join('')}`;
  return {
    globalArgsSchema: { parser: declared.options, doc, notes: `${example}${choices}` },
    descriptors: declared.roles.available.map(role => roleSchema(role.descriptor)),
  };
}
