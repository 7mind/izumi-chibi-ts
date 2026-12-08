import type { ArgDef, ParserDef, ParserSchema, RoleParserSchema } from './schema.js';
import { LONG_PREFIX, ROLE_PREFIX, SHORT_PREFIX, VALUE_SEPARATOR } from './syntax.js';

// ANSI escape sequences, as scala.Console has them.
const ANSI_RESET = '\x1b[0m';
const ANSI_BOLD = '\x1b[1m';
const ANSI_GREEN = '\x1b[32m';
const ANSI_YELLOW = '\x1b[33m';
const ANSI_MAGENTA = '\x1b[35m';

/** What parts the paragraphs of the help: an empty line. */
const PARAGRAPH_BREAK = '\n\n';

/** How far the documentation and the notes of the application are indented. */
const GLOBAL_DOC_INDENT = 0;
/** How far the documentation and the notes of a role are indented under its name. */
const ROLE_DOC_INDENT = 2;
/** How far the block of the options is indented, for the application and for a role alike. */
const OPTIONS_BLOCK_INDENT = 2;
/** How far the options are indented under the heading of their block. */
const OPTION_LIST_INDENT = 2;
/** How far the description of an option is indented under its names. */
const OPTION_DOC_INDENT = 4;

/** The last of the code units that `java.lang.String.trim` removes. */
const LAST_TRIMMED_CODE_UNIT = 0x20;

/**
 * Renders the help of an application: the options of the application, then one section per role
 * in the given order. With `colors`, names are highlighted with ANSI escape sequences.
 *
 * The text is that of the distage role launcher, byte for byte, which includes lines that consist
 * of indentation only.
 */
export function makeDocs(schema: ParserSchema, colors: boolean): string {
  const global = schema.globalArgsSchema;
  const main = formatParser(global.parser, global.doc, global.notes, GLOBAL_DOC_INDENT, colors);
  const roles = schema.descriptors.map(role => formatRoleHelp(role, colors)).join('\n');
  return main === '' ? roles : `${main}${PARAGRAPH_BREAK}${roles}`;
}

/** Wraps a text in escape sequences when the help is colored. */
function paint(text: string, colors: boolean, ...codes: string[]): string {
  return colors ? `${codes.join('')}${text}${ANSI_RESET}` : text;
}

/** The section of one role: its name with the marks of what it takes, then what {@link formatParser} gives. */
function formatRoleHelp(role: RoleParserSchema, colors: boolean): string {
  let help = paint(ROLE_PREFIX + role.id, colors, ANSI_GREEN, ANSI_BOLD);
  if (!role.parser.isEmpty()) {
    help += paint(' [options]', colors, ANSI_YELLOW);
  }
  if (role.freeArgsAllowed) {
    help += paint(' <args>', colors, ANSI_MAGENTA);
  }
  help += '\n';
  const doc = formatParser(role.parser, role.doc, role.notes, ROLE_DOC_INDENT, colors);
  if (doc !== '') {
    help += `\n${doc}\n`;
  }
  return help;
}

/** Indents every line, empty ones too. */
function shift(text: string, delta: number): string {
  const pad = ' '.repeat(delta);
  return text.split('\n').map(line => pad + line).join('\n');
}

/**
 * Removes what `java.lang.String.trim` removes: code units up to U+0020 at both ends.
 * `String.prototype.trim` removes other characters: it keeps most control characters and takes
 * the Unicode spaces.
 */
function trim(text: string): string {
  let start = 0;
  let end = text.length;
  while (start < end && text.charCodeAt(start) <= LAST_TRIMMED_CODE_UNIT) {
    start++;
  }
  while (end > start && text.charCodeAt(end - 1) <= LAST_TRIMMED_CODE_UNIT) {
    end--;
  }
  return text.slice(start, end);
}

/** The documentation, the options and the notes of the application or of a role, whichever there are. */
function formatParser(parser: ParserDef, doc: string, notes: string, docIndent: number, colors: boolean): string {
  const parts: string[] = [];
  if (doc !== '') {
    parts.push(shift(trim(doc), docIndent));
  }
  if (!parser.isEmpty()) {
    const options = parser.enumerate().map(option => formatArg(option, colors)).join(PARAGRAPH_BREAK);
    // what the trim removes is the end of the last description, such as the indentation of an empty one
    parts.push(shift(trim(`Options:${PARAGRAPH_BREAK}${shift(options, OPTION_LIST_INDENT)}`), OPTIONS_BLOCK_INDENT));
  }
  if (notes !== '') {
    parts.push(shift(trim(notes), docIndent));
  }
  return parts.join(PARAGRAPH_BREAK);
}

/** The names of an option on one line and its description under them. */
function formatArg(option: ArgDef, colors: boolean): string {
  const long = formatLongName(option, colors);
  const names = option.short === '' ? long : `${formatShortName(option, colors)}, ${long}`;
  return `${names}\n${' '.repeat(OPTION_DOC_INDENT)}${option.doc}`;
}

/** `-s <value>`, or `-s` for a flag. */
function formatShortName(option: ArgDef, colors: boolean): string {
  const name = paint(SHORT_PREFIX + option.short, colors, ANSI_YELLOW);
  return option.takesValue ? `${name} ${option.valueDoc}` : name;
}

/** `--long=<value>`, or `-long` for a flag. */
function formatLongName(option: ArgDef, colors: boolean): string {
  if (option.takesValue) {
    return `${paint(LONG_PREFIX + option.long, colors, ANSI_YELLOW)}${VALUE_SEPARATOR}${option.valueDoc}`;
  }
  return paint(SHORT_PREFIX + option.long, colors, ANSI_YELLOW);
}
