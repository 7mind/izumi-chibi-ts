/**
 * The answers of the command-line parser and of the help formatter of the Scala role launcher
 * that Gore recorded: the line format of the corpus, the canonical form of a parse result, the
 * questions of the generator and the help schemas of the driver.
 *
 * A port of `internal/conformance/clicorpus` of github.com/7mind/gore (clicorpus.go). The Scala
 * driver that recorded the corpus is tests/conformance/oracle/cli.scala.
 *
 * The corpus is a text of lines:
 *
 *     # <comment>
 *     P <args> => OK <entrypoint>[ | <role> <entrypoint>]...
 *     P <args> => ERR <duplicated roles>
 *     D <schema name> <help text>
 *
 * A string is written as its UTF-8 bytes in hexadecimal, the empty one as `.`; a list is joined by
 * commas, the empty one is `-`. An entrypoint is
 * `r=<raw>;f=<flags>;v=<name>:<value>,...;a=<free arguments>`.
 */
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { type EntrypointArgs, type ParseResult, ParserDef, type ParserSchema, type RoleParserSchema } from '../../src/cli/index.js';

/** One recorded answer of the upstream parser. */
export interface CliCase {
  readonly args: readonly string[];
  /** The canonical form of the answer, see {@link canon}. */
  readonly upstream: string;
}

/** A recorded run of the driver. */
export interface CliCorpus {
  /** The comment lines, without the mark. */
  readonly header: readonly string[];
  readonly cases: readonly CliCase[];
  /** The text that upstream renders for a help schema, by the name of the schema. */
  readonly docs: ReadonlyMap<string, string>;
}

const COMMENT_MARK = '# ';
const PARSE_MARK = 'P ';
const DOC_MARK = 'D ';
const ANSWER_MARK = ' => ';
const EMPTY_STRING = '.';
const EMPTY_LIST = '-';
const LIST_SEPARATOR = ',';

const HEX = /^(?:[0-9a-f]{2})+$/;
const utf8 = new TextDecoder('utf-8', { fatal: true });

function encode(text: string): string {
  return text === '' ? EMPTY_STRING : Buffer.from(text, 'utf8').toString('hex');
}

function decode(encoded: string): string {
  if (encoded === EMPTY_STRING) {
    return '';
  }
  if (!HEX.test(encoded)) {
    throw new Error(`not a string in hexadecimal: ${JSON.stringify(encoded)}`);
  }
  return utf8.decode(Buffer.from(encoded, 'hex'));
}

function list(items: readonly string[]): string {
  return items.length === 0 ? EMPTY_LIST : items.join(LIST_SEPARATOR);
}

function entrypoint(args: EntrypointArgs): string {
  const raw = list(args.raw.map(encode));
  const flags = list(args.flags.map(flag => encode(flag.name)));
  const values = list(args.values.map(value => `${encode(value.name)}:${encode(value.value)}`));
  const free = list(args.freeArgs.map(encode));
  return `r=${raw};f=${flags};v=${values};a=${free}`;
}

/** Renders the outcome of `parse` the way the driver renders an upstream answer. */
export function canon(result: ParseResult): string {
  if (!result.ok) {
    return `ERR ${list(result.error.roles.map(encode))}`;
  }
  const roles = result.args.roles.map(role => ` | ${encode(role.role)} ${entrypoint(role.roleParameters)}`);
  return `OK ${entrypoint(result.args.globalParameters)}${roles.join('')}`;
}

/** Reads a corpus; throws on a line that is not of the format. */
export function parseCliCorpus(text: string): CliCorpus {
  const header: string[] = [];
  const cases: CliCase[] = [];
  const docs = new Map<string, string>();
  const lines = text.split('\n');
  // the text ends with a newline
  if (lines[lines.length - 1] === '') {
    lines.pop();
  }
  lines.forEach((line, index) => {
    const fail = (problem: string): Error => new Error(`cli corpus, line ${index + 1}: ${problem}`);
    if (line.startsWith(COMMENT_MARK)) {
      header.push(line.slice(COMMENT_MARK.length));
    } else if (line.startsWith(PARSE_MARK)) {
      const answer = line.indexOf(ANSWER_MARK);
      if (answer < 0) {
        throw fail(`no answer in ${JSON.stringify(line)}`);
      }
      const encoded = line.slice(PARSE_MARK.length, answer);
      const args = encoded === EMPTY_LIST ? [] : encoded.split(LIST_SEPARATOR).map(decode);
      cases.push({ args, upstream: line.slice(answer + ANSWER_MARK.length) });
    } else if (line.startsWith(DOC_MARK)) {
      const space = line.indexOf(' ', DOC_MARK.length);
      if (space < 0) {
        throw fail(`no text in ${JSON.stringify(line)}`);
      }
      const name = line.slice(DOC_MARK.length, space);
      if (docs.has(name)) {
        throw fail(`the help of ${name} is recorded twice`);
      }
      docs.set(name, decode(line.slice(space + 1)));
    } else {
      throw fail(`unexpected line ${JSON.stringify(line)}`);
    }
  });
  return { header, cases, docs };
}

let loaded: CliCorpus | undefined;

/**
 * The answers of fundamentals-platform 1.2.25 that Gore recorded: see
 * tests/conformance/corpus/README.md. The result is shared: do not modify it.
 */
export function loadCliCorpus(): CliCorpus {
  if (loaded === undefined) {
    const packed = readFileSync(new URL('../conformance/corpus/cli-upstream-1.2.25.txt.gz', import.meta.url));
    loaded = parseCliCorpus(gunzipSync(packed).toString('utf8'));
  }
  return loaded;
}

/** The arguments of the generated command lines: every shape the parser tells apart, and the borders between them. */
export const TOKENS: readonly string[] = [
  'x', 'y', '-x', '-y', '--x', '--y=1', '--x=y', '--', ':r', ':q', ':', '-', '--=', '--=v', '-a=b',
  '::', ':r:x', 'a:b', '', '=', '---x', '--x=', '--x=a=b', ' ',
];

/** The generator asks about every sequence of at most this many tokens. */
export const EXHAUSTIVE_LENGTH = 3;
/** After the exhaustive questions the generator asks random ones of these lengths. */
export const RANDOM_MIN_LENGTH = 4;
export const RANDOM_MAX_LENGTH = 10;

/**
 * The first questions of the corpus: every sequence of up to {@link EXHAUSTIVE_LENGTH} tokens, in
 * the order of the generator. The random questions that follow them come from the generator of
 * Go's math/rand and are not generated here.
 */
export function exhaustiveQuestions(): string[][] {
  const out: string[][] = [[]];
  const grow = (prefix: readonly string[], left: number): void => {
    if (left === 0) {
      return;
    }
    for (const token of TOKENS) {
      const next = [...prefix, token];
      out.push(next);
      grow(next, left - 1);
    }
  };
  grow([], EXHAUSTIVE_LENGTH);
  return out;
}

/** The names of the help schemas that the driver knows, in the order of the corpus. */
export const DOC_NAMES = ['launcher', 'empty', 'global-doc', 'roles-only', 'whitespace', 'options-no-doc'] as const;

export type DocName = (typeof DOC_NAMES)[number];

/**
 * The schemas that the driver builds for the upstream formatter. An empty text stands for the
 * `None` of the driver, a definition without options for its `ParserDef.Empty`.
 */
export function docSchemas(): Record<DocName, ParserSchema> {
  const launcher = new ParserDef();
  launcher.arg('log-level-root', 'll', 'root log level', '{trace|debug|info|warn|error|critical}');
  launcher.arg('log-format', 'lf', 'log format', '{text|json}');
  launcher.flag('debug-dump-graph', '', 'dump DI graph for debugging');
  launcher.arg('use', 'u', 'activate a choice on functionality axis', '<axis>:<choice>');

  const convert = new ParserDef();
  convert.arg('quality', 'q', 'output quality', '<0..100>');
  convert.flag('force', 'f', 'overwrite the output');
  convert.arg('format', '', 'output format', '{jpg|png}');
  convert.flag('quiet', '', 'print nothing');

  const multiline = new ParserDef();
  multiline.arg('alpha', 'a', 'first line\nsecond line', '<v>');
  multiline.flag('beta', '', '');

  const none = new ParserDef();

  const launcherDoc =
    'izumi/distage role application launcher\n\nGeneral commandline format:\n\n  * launcher [launcher options] [:role-name [role options] -- <role-args>]';
  const launcherNotes =
    'Notes:\n\n  * Example:\n\n    launcher :help :my-role -- my-role-arg :role2\n\nAvailable functionality choices:\n  - repo:\n    - prod\n    - dummy';

  const role = (id: string, parser: ParserDef, doc: string, notes: string, freeArgsAllowed: boolean): RoleParserSchema => ({
    id,
    parser,
    doc,
    notes,
    freeArgsAllowed,
  });

  return {
    launcher: {
      globalArgsSchema: { parser: launcher, doc: launcherDoc, notes: launcherNotes },
      descriptors: [
        role('convert', convert, 'convert images', 'Notes:\n\n  * the input is not modified', true),
        role('help', none, 'show commandline help', '', false),
        role('bare', none, '', '', false),
        role('args-only', none, '', '', true),
      ],
    },
    empty: { globalArgsSchema: { parser: none, doc: '', notes: '' }, descriptors: [] },
    'global-doc': { globalArgsSchema: { parser: none, doc: 'just a doc', notes: '' }, descriptors: [] },
    'roles-only': {
      globalArgsSchema: { parser: none, doc: '', notes: '' },
      descriptors: [role('a', convert, '', '', false), role('b', none, 'b doc', 'b notes', true)],
    },
    whitespace: {
      globalArgsSchema: { parser: multiline, doc: '\n\n  doc with\n\n  blank lines \n\n', notes: '\tnotes\twith tabs\t\n' },
      descriptors: [role('w', multiline, '  d  ', 'n\n\nn2', true)],
    },
    'options-no-doc': {
      globalArgsSchema: { parser: convert, doc: '', notes: 'notes only' },
      descriptors: [role('z', none, '', 'only notes', false)],
    },
  };
}
