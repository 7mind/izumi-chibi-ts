import { describe, expect, it } from 'vitest';
import { DOC_NAMES, docSchemas } from '../support/cli-corpus.js';
import {
  ArgDef,
  DuplicatedRolesError,
  EMPTY_ARGS,
  EXAMPLE,
  type EntrypointArgs,
  ParserDef,
  ParserDefError,
  type ParserSchema,
  type RoleAppArgs,
  UsageError,
  findValue,
  findValues,
  hasFlag,
  makeDocs,
  parse,
} from '../../src/cli/index.js';

/** The arguments of an entrypoint: flags by name, values as pairs of a name and a value. */
function ep(
  raw: readonly string[],
  flags: readonly string[],
  values: readonly (readonly [string, string])[],
  freeArgs: readonly string[],
): EntrypointArgs {
  return { raw, flags: flags.map(name => ({ name })), values: values.map(([name, value]) => ({ name, value })), freeArgs };
}

/** Parses a command line that must be accepted. */
function parsed(...args: string[]): RoleAppArgs {
  const result = parse(args);
  if (!result.ok) {
    throw result.error;
  }
  return result.args;
}

/** The arguments of the application of a command line that must be accepted. */
function globalOf(...args: string[]): EntrypointArgs {
  return parsed(...args).globalParameters;
}

/** The outcome of a command line that must be refused. */
function refused(...args: string[]): { readonly args: RoleAppArgs; readonly error: DuplicatedRolesError } {
  const result = parse(args);
  if (result.ok) {
    throw new Error(`the command line ${JSON.stringify(args)} was accepted`);
  }
  return result;
}

/** The mistakes of a definition that must have some. */
function mistakesOf(def: ParserDef): ParserDefError {
  const error = def.error();
  if (error === undefined) {
    throw new Error('the definition has no mistakes');
  }
  return error;
}

/** What a definition reports about the arguments of an application that it must not allow. */
function usageOf(def: ParserDef, args: readonly string[], freeArgsAllowed: boolean): UsageError {
  const error = def.check(globalOf(...args), freeArgsAllowed);
  if (error === undefined) {
    throw new Error(`the arguments ${JSON.stringify(args)} passed the check`);
  }
  return error;
}

// Transcribed by Gore from upstream CliParserTest (izumi 27fc6cf7,
// fundamentals/fundamentals-platform/src/test/scala/izumi/fundamentals/platform/cli/CliParserTest.scala).
describe('parse, on the cases of the upstream CliParserTest', () => {
  const global = ep(['--help', '--x=y', '--logs=json'], ['help'], [['x', 'y'], ['logs', 'json']], []);
  interface Case {
    readonly name: string;
    readonly args: readonly string[];
    readonly want: RoleAppArgs;
  }
  const cases: readonly Case[] = [
    {
      name: 'gives the options before the first role to the application and the rest to the roles',
      args: ['--help', '--x=y', '--logs=json', ':role1', '--config=xxx', 'arg1', 'arg2', ':role2'],
      want: {
        globalParameters: global,
        roles: [
          { role: 'role1', roleParameters: ep(['--config=xxx', 'arg1', 'arg2'], [], [['config', 'xxx']], ['arg1', 'arg2']) },
          { role: 'role2', roleParameters: EMPTY_ARGS },
        ],
      },
    },
    {
      name: 'reads an option of a role after its free arguments',
      args: ['--help', '--x=y', '--logs=json', ':role1', '--config=xxx', 'arg1', 'arg2', '--yyy=zzz', ':role2'],
      want: {
        globalParameters: global,
        roles: [
          {
            role: 'role1',
            roleParameters: ep(['--config=xxx', 'arg1', 'arg2', '--yyy=zzz'], [], [['config', 'xxx'], ['yyy', 'zzz']], ['arg1', 'arg2']),
          },
          { role: 'role2', roleParameters: EMPTY_ARGS },
        ],
      },
    },
    {
      name: 'takes what follows "--" as free arguments, up to the next role',
      args: ['--help', '--x=y', '--logsjson', ':role1', '--', '--config=xxx', 'arg1', 'arg2', '--yyy=zzz', ':role2'],
      want: {
        globalParameters: ep(['--help', '--x=y', '--logsjson'], ['help', 'logsjson'], [['x', 'y']], []),
        roles: [
          {
            role: 'role1',
            roleParameters: ep(['--', '--config=xxx', 'arg1', 'arg2', '--yyy=zzz'], [], [], ['--config=xxx', 'arg1', 'arg2', '--yyy=zzz']),
          },
          { role: 'role2', roleParameters: EMPTY_ARGS },
        ],
      },
    },
    {
      name: 'lists a repeated flag twice and turns a flag before a plain argument into a value',
      args: ['-x', '-aa', 'bb', '-x', ':role1', '-x', '-x', 'y', '-x', '--xx=yy'],
      want: {
        globalParameters: ep(['-x', '-aa', 'bb', '-x'], ['x', 'x'], [['aa', 'bb']], []),
        roles: [
          { role: 'role1', roleParameters: ep(['-x', '-x', 'y', '-x', '--xx=yy'], ['x', 'x'], [['x', 'y'], ['xx', 'yy']], []) },
        ],
      },
    },
    {
      name: 'reads a free argument of a role',
      args: [':init', './tmp'],
      want: { globalParameters: EMPTY_ARGS, roles: [{ role: 'init', roleParameters: ep(['./tmp'], [], [], ['./tmp']) }] },
    },
    {
      name: 'reads "--name=value" of a role',
      args: [':init', '--target=./tmp'],
      want: {
        globalParameters: EMPTY_ARGS,
        roles: [{ role: 'init', roleParameters: ep(['--target=./tmp'], [], [['target', './tmp']], []) }],
      },
    },
    {
      name: 'reads "-name value" of a role',
      args: [':init', '-t', './tmp'],
      want: { globalParameters: EMPTY_ARGS, roles: [{ role: 'init', roleParameters: ep(['-t', './tmp'], [], [['t', './tmp']], []) }] },
    },
  ];
  for (const c of cases) {
    it(c.name, () => {
      expect(parse(c.args)).toEqual({ ok: true, args: c.want });
    });
  }

  it('reads "-x" as a flag', () => {
    expect(globalOf('-x')).toEqual(ep(['-x'], ['x'], [], []));
  });

  it('reads "-x value" as a value', () => {
    expect(globalOf('-x', 'value')).toEqual(ep(['-x', 'value'], [], [['x', 'value']], []));
  });

  it('reads "--x=value" as a value', () => {
    expect(globalOf('--x=value')).toEqual(ep(['--x=value'], [], [['x', 'value']], []));
  });
});

describe('parse, on the rules of the module documentation', () => {
  it('starts a role wherever its name stands, also after "--"', () => {
    expect(parsed(':a', '--', 'x', ':b', 'y')).toEqual({
      globalParameters: EMPTY_ARGS,
      roles: [
        { role: 'a', roleParameters: ep(['--', 'x'], [], [], ['x']) },
        { role: 'b', roleParameters: ep(['y'], [], [], ['y']) },
      ],
    });
  });

  it('takes a lone colon as an argument and lets a role name contain colons', () => {
    expect(parsed(':', ':a:b', ':')).toEqual({
      globalParameters: ep([':'], [], [], [':']),
      roles: [{ role: 'a:b', roleParameters: ep([':'], [], [], [':']) }],
    });
  });

  it('reads "--name value" as a value too, and never splits a single-dash option at "="', () => {
    expect(globalOf('--name', 'value', '-a=b', 'free')).toEqual(
      ep(['--name', 'value', '-a=b', 'free'], [], [['name', 'value'], ['a=b', 'free']], []),
    );
  });

  it('lets free arguments and options interleave, and keeps a flag at the end a flag', () => {
    expect(globalOf('one', '-f', '--g', '--h=1', 'two', '-k')).toEqual(
      ep(['one', '-f', '--g', '--h=1', 'two', '-k'], ['f', 'g', 'k'], [['h', '1']], ['one', 'two']),
    );
  });

  it('splits at the first "=" only, and lets names and values be empty', () => {
    expect(globalOf('--a=b=c', '--=v', '--x=', '-')).toEqual(
      ep(['--a=b=c', '--=v', '--x=', '-'], [''], [['a', 'b=c'], ['', 'v'], ['x', '']], []),
    );
  });

  it('parses no arguments at all', () => {
    expect(parse([])).toEqual({ ok: true, args: { globalParameters: EMPTY_ARGS, roles: [] } });
  });

  it('keeps the arguments as they were given', () => {
    const got = parsed('-a', ':r', '--', '-b');
    expect(got.globalParameters.raw).toEqual(['-a']);
    expect(got.roles.map(role => role.roleParameters.raw)).toEqual([['--', '-b']]);
  });

  it('starts a role after a flag too: a value that starts with a colon needs "--name=:value"', () => {
    expect(parsed('-x', ':r', 'y')).toEqual({
      globalParameters: ep(['-x'], ['x'], [], []),
      roles: [{ role: 'r', roleParameters: ep(['y'], [], [], ['y']) }],
    });
    expect(parsed('--listen=:8080', '-l', ':8080')).toEqual({
      globalParameters: ep(['--listen=:8080', '-l'], ['l'], [['listen', ':8080']], []),
      roles: [{ role: '8080', roleParameters: EMPTY_ARGS }],
    });
  });

  it('ends the options of the application at "--" as it does those of a role', () => {
    expect(parsed('-a', '--', '-b', '--c=d', '--', ':r')).toEqual({
      globalParameters: ep(['-a', '--', '-b', '--c=d', '--'], ['a'], [], ['-b', '--c=d', '--']),
      roles: [{ role: 'r', roleParameters: EMPTY_ARGS }],
    });
  });

  it('reads arguments outside ASCII by the same rules', () => {
    expect(parsed('--ключ=значение', '-ф', '値', ':роль', '🎉', '--', ':')).toEqual({
      globalParameters: ep(['--ключ=значение', '-ф', '値'], [], [['ключ', 'значение'], ['ф', '値']], []),
      roles: [{ role: 'роль', roleParameters: ep(['🎉', '--', ':'], [], [], ['🎉', ':']) }],
    });
  });

  it('does not keep the array of the caller', () => {
    const args = ['-a', 'b', ':r', 'c'];
    const result = parse(args);
    args.fill('changed');
    expect(result).toEqual({
      ok: true,
      args: {
        globalParameters: ep(['-a', 'b'], [], [['a', 'b']], []),
        roles: [{ role: 'r', roleParameters: ep(['c'], [], [], ['c']) }],
      },
    });
  });
});

describe('parse, on roles that are named more than once', () => {
  it('refuses the command line, lists the names sorted and returns the parsed arguments with the error', () => {
    const result = refused(':b', '-x', ':a', ':b', ':c', ':a', ':a');
    expect(result.error).toBeInstanceOf(DuplicatedRolesError);
    expect(result.error).toBeInstanceOf(Error);
    expect(result.error.name).toBe('DuplicatedRolesError');
    expect(result.error.roles).toEqual(['a', 'b']);
    expect(result.error.message).toBe('duplicated roles: a, b');
    expect(result.args.roles.map(role => role.role)).toEqual(['b', 'a', 'b', 'c', 'a', 'a']);
    expect(result.args.roles[0]).toEqual({ role: 'b', roleParameters: ep(['-x'], ['x'], [], []) });
  });

  it('accepts roles that differ, whatever their arguments', () => {
    expect(parse([':a', 'x', ':b', 'x', ':A', 'x']).ok).toBe(true);
  });

  it('takes the names of the properties of every object for ordinary names', () => {
    const names = ['constructor', '__proto__', 'toString', 'hasOwnProperty'];
    expect(parsed(...names.map(name => `:${name}`)).roles.map(role => role.role)).toEqual(names);
    expect(refused(':__proto__', ':constructor', ':__proto__', ':constructor').error.roles).toEqual(['__proto__', 'constructor']);
  });
});

describe('EXAMPLE', () => {
  it('describes the format of a command line in the words of the upstream launcher', () => {
    expect(EXAMPLE).toBe(String.raw`General commandline format:

  [OPTION...] [ROLE...]

    OPTION is one of the following:

      --flag-name
      --value-name=value
      -flag
      -shortname value

    ROLE is :role-name [OPTION...] [--] [<role-argument>...]

Example:

  -with-flag --option=value :my-role
  -with-flag --option=value :my-role --role-config=myconfig.json :other-role
  -with-flag --option=value :first-role --role-config=myconfig.json -- --role-option=value role args here \
    :convert -- input.txt output.jpg

Try ':help' to get application specific help`);
  });
});

describe('EMPTY_ARGS', () => {
  it('has no arguments and cannot be given any', () => {
    expect(EMPTY_ARGS).toEqual(ep([], [], [], []));
    expect(Object.isFrozen(EMPTY_ARGS)).toBe(true);
    expect([EMPTY_ARGS.raw, EMPTY_ARGS.flags, EMPTY_ARGS.values, EMPTY_ARGS.freeArgs].every(Object.isFrozen)).toBe(true);
  });
});

describe('makeDocs', () => {
  const ansi = /\x1b\[[0-9]+m/g;
  const schemas = docSchemas();

  for (const name of DOC_NAMES) {
    it(`changes nothing but escape sequences when it colors the help of the schema ${name}`, () => {
      const plain = makeDocs(schemas[name], false);
      const colored = makeDocs(schemas[name], true);
      expect(colored.replace(ansi, '')).toBe(plain);
      expect(plain).not.toContain('\x1b');
    });
  }

  it('colors the name of a role, the marks of its options and arguments, and the names of the options', () => {
    const def = new ParserDef();
    def.arg('port', 'p', 'the port', '<n>');
    def.flag('quiet', '', 'say nothing');
    const schema: ParserSchema = {
      globalArgsSchema: { parser: new ParserDef(), doc: '', notes: '' },
      descriptors: [{ id: 'serve', parser: def, doc: '', notes: '', freeArgsAllowed: true }],
    };
    expect(makeDocs(schema, true)).toBe(
      '\x1b[32m\x1b[1m:serve\x1b[0m\x1b[33m [options]\x1b[0m\x1b[35m <args>\x1b[0m\n\n' +
        '  Options:\n  \n    \x1b[33m-p\x1b[0m <n>, \x1b[33m--port\x1b[0m=<n>\n        the port\n    \n    \x1b[33m-quiet\x1b[0m\n        say nothing\n',
    );
  });

  it('lays the help of a launcher out as the upstream launcher does', () => {
    // the lines that consist of indentation only are upstream's
    expect(makeDocs(schemas.launcher, false).split('\n')).toEqual([
      'izumi/distage role application launcher',
      '',
      'General commandline format:',
      '',
      '  * launcher [launcher options] [:role-name [role options] -- <role-args>]',
      '',
      '  Options:',
      '  ',
      '    -ll {trace|debug|info|warn|error|critical}, --log-level-root={trace|debug|info|warn|error|critical}',
      '        root log level',
      '    ',
      '    -lf {text|json}, --log-format={text|json}',
      '        log format',
      '    ',
      '    -debug-dump-graph',
      '        dump DI graph for debugging',
      '    ',
      '    -u <axis>:<choice>, --use=<axis>:<choice>',
      '        activate a choice on functionality axis',
      '',
      'Notes:',
      '',
      '  * Example:',
      '',
      '    launcher :help :my-role -- my-role-arg :role2',
      '',
      'Available functionality choices:',
      '  - repo:',
      '    - prod',
      '    - dummy',
      '',
      ':convert [options] <args>',
      '',
      '  convert images',
      '',
      '  Options:',
      '  ',
      '    -q <0..100>, --quality=<0..100>',
      '        output quality',
      '    ',
      '    -f, -force',
      '        overwrite the output',
      '    ',
      '    --format={jpg|png}',
      '        output format',
      '    ',
      '    -quiet',
      '        print nothing',
      '',
      '  Notes:',
      '  ',
      '    * the input is not modified',
      '',
      ':help',
      '',
      '  show commandline help',
      '',
      ':bare',
      '',
      ':args-only <args>',
      '',
    ]);
  });

  it('trims a documentation as java.lang.String.trim does: characters up to U+0020, and no other spaces', () => {
    const schema: ParserSchema = {
      globalArgsSchema: { parser: new ParserDef(), doc: '\u0000\u001f \u00a0doc\u2003\n\u0001', notes: '\u00a0' },
      descriptors: [],
    };
    expect(makeDocs(schema, false)).toBe('\u00a0doc\u2003\n\n\u00a0\n\n');
  });
});

describe('ParserDef', () => {
  const def = new ParserDef();
  const listen = def.arg('listen', 'l', 'address', '<addr>');
  const verbose = def.flag('verbose', 'v', 'more output');
  const plain = def.flag('plain', '', 'no short name');

  it('declares options without a mistake and enumerates them in the order of their declaration', () => {
    expect(def.error()).toBeUndefined();
    expect(def.isEmpty()).toBe(false);
    expect(def.enumerate()).toEqual([listen, verbose, plain]);
    expect(def.enumerate().map(option => [option.long, option.short, option.doc, option.takesValue, option.valueDoc])).toEqual([
      ['listen', 'l', 'address', true, '<addr>'],
      ['verbose', 'v', 'more output', false, ''],
      ['plain', '', 'no short name', false, ''],
    ]);
  });

  it('does not expose its declarations through what it enumerates', () => {
    const own = new ParserDef();
    const first = own.arg('first', 'f', 'doc', '<v>');
    const second = own.flag('second', '', 'doc');
    const enumerated = own.enumerate() as ArgDef[];
    enumerated[0] = second;
    enumerated.push(second);
    expect(own.enumerate()).toEqual([first, second]);
    expect(own.enumerate()[0]).toBe(first);
    expect(() => {
      (first as { long: string }).long = 'changed';
    }).toThrow(TypeError);
    expect(first.long).toBe('first');
  });

  const matches: readonly (readonly [ArgDef, string, boolean])[] = [
    [listen, 'listen', true],
    [listen, 'l', true],
    [listen, 'li', false],
    [plain, 'plain', true],
    [plain, '', false],
  ];
  for (const [option, name, want] of matches) {
    it(`${want ? 'matches' : 'does not match'} the name "${name}" with the option ${option.toString()}`, () => {
      expect(option.matches(name)).toBe(want);
    });
  }

  it('renders the names of an option as the help does', () => {
    expect([listen.toString(), verbose.toString(), plain.toString()]).toEqual(['-l, --listen', '-v, -verbose', '-plain']);
    expect(`${listen}`).toBe('-l, --listen');
  });

  it('reads the values and the flags of parsed arguments under either name of an option', () => {
    const args = globalOf('-l', 'a', '--verbose', '--listen=b', '-x', 'c', '-v');
    expect(findValue(args, listen)).toEqual({ name: 'l', value: 'a' });
    expect(findValues(args, listen)).toEqual([{ name: 'l', value: 'a' }, { name: 'listen', value: 'b' }]);
    expect(findValue(args, verbose)).toBeUndefined();
    expect(hasFlag(args, verbose)).toBe(true);
    expect(hasFlag(args, plain)).toBe(false);
    expect(hasFlag(args, listen)).toBe(false);
    expect(findValues(args, plain)).toEqual([]);
  });

  // Go's nil definition, on which a declaration registers nothing, has no counterpart here: a
  // definition without options is an object like any other.
  it('declares nothing and can be asked everything when it has no options', () => {
    const none = new ParserDef();
    expect(none.isEmpty()).toBe(true);
    expect(none.enumerate()).toEqual([]);
    expect(none.error()).toBeUndefined();
    expect(none.check(EMPTY_ARGS, false)).toBeUndefined();
    const declared = none.flag('x', '', 'doc');
    expect(declared.long).toBe('x');
    expect(none.isEmpty()).toBe(false);
  });

  it('refuses every option and every free argument when it has no options and accepts no arguments', () => {
    const none = new ParserDef();
    expect(usageOf(none, ['-a', 'b', '--c', '--d=e', 'f'], false).problems).toEqual([
      'unknown option "c"',
      'unknown option "a"',
      'unknown option "d"',
      'unexpected arguments: f',
    ]);
    expect(none.check(globalOf('--', '-a', 'b'), true)).toBeUndefined();
  });
});

describe('ParserDef.error', () => {
  const mistakes: readonly (readonly [string, (def: ParserDef) => void])[] = [
    ['an option needs a name', def => def.flag('', 'x', '')],
    ['the long name "--port" of an option must be given without dashes', def => def.arg('--port', '', '', '')],
    ['the short name "-p" of an option must be given without dashes', def => def.arg('port', '-p', '', '')],
    [`the long name "a=b" of an option must not contain '=' or a space`, def => def.flag('a=b', '', '')],
    [`the short name "a b" of an option must not contain '=' or a space`, def => def.flag('ab', 'a b', '')],
    ['the option "x" has the same short and long name', def => def.flag('x', 'x', '')],
    [
      'the option name "port" is declared twice',
      def => {
        def.arg('port', '', '', '');
        def.flag('port', '', '');
      },
    ],
    [
      'the option name "p" is declared twice',
      def => {
        def.arg('port', 'p', '', '');
        def.flag('path', 'p', '');
      },
    ],
    [
      'the option name "u" is declared twice',
      def => {
        def.arg('use', 'u', '', '');
        def.flag('u', '', '');
      },
    ],
  ];
  for (const [want, declare] of mistakes) {
    it(`reports: ${want}`, () => {
      const def = new ParserDef();
      declare(def);
      const error = mistakesOf(def);
      expect(error).toBeInstanceOf(ParserDefError);
      expect(error).toBeInstanceOf(Error);
      expect(error.name).toBe('ParserDefError');
      expect(error.problems).toEqual([want]);
      expect(error.message).toBe(want);
    });
  }

  it('refuses a tab and a line break in a name as it refuses a space', () => {
    const def = new ParserDef();
    def.flag('a\tb', '', '');
    def.flag('c', 'd\ne', '');
    expect(mistakesOf(def).problems).toEqual([
      `the long name "a\\tb" of an option must not contain '=' or a space`,
      `the short name "d\\ne" of an option must not contain '=' or a space`,
    ]);
  });

  it('keeps the mistake of one declaration when a correct one follows, and does not spread it', () => {
    const def = new ParserDef();
    def.flag('', '', '');
    def.flag('fine', 'f', '');
    expect(mistakesOf(def).problems).toEqual(['an option needs a name']);
  });

  it('lists the mistakes of several declarations in their order, one per line', () => {
    const def = new ParserDef();
    def.arg('-a', 'a b', '', '');
    def.flag('x', 'x', '');
    def.flag('x', '', '');
    const want = [
      'the long name "-a" of an option must be given without dashes',
      `the short name "a b" of an option must not contain '=' or a space`,
      'the option "x" has the same short and long name',
      'the option name "x" is declared twice',
    ];
    expect(mistakesOf(def).problems).toEqual(want);
    expect(mistakesOf(def).message).toBe(want.join('\n'));
  });

  it('declares an option in spite of a mistake in it', () => {
    const def = new ParserDef();
    const first = def.arg('port', 'p', '', '');
    const second = def.flag('port', '', '');
    expect(def.enumerate()).toEqual([first, second]);
  });
});

describe('ParserDef.check', () => {
  const def = new ParserDef();
  def.arg('listen', 'l', 'address', '<addr>');
  def.flag('verbose', 'v', 'more output');
  def.flag('plain', '', 'no short name');

  it('accepts declared options under either name', () => {
    expect(def.check(globalOf('-l', 'a', '--listen=b', '-v', '--verbose'), false)).toBeUndefined();
  });

  it('accepts free arguments where they are accepted', () => {
    expect(def.check(globalOf('-v', '--', 'x', 'y'), true)).toBeUndefined();
  });

  interface Faulty {
    readonly name: string;
    readonly args: readonly string[];
    /** whether free arguments are accepted */
    readonly free: boolean;
    readonly want: readonly string[];
  }
  const faulty: readonly Faulty[] = [
    { name: 'a flag that is not declared', args: ['-x'], free: false, want: ['unknown option "x"'] },
    { name: 'a value of an option that is not declared', args: ['--y=1'], free: false, want: ['unknown option "y"'] },
    { name: 'the short name of an option without its value', args: ['-l'], free: false, want: ['the option -l, --listen needs a value'] },
    { name: 'the long name of an option without its value', args: ['--listen'], free: false, want: ['the option -l, --listen needs a value'] },
    {
      name: 'a flag before a free argument, also where free arguments are accepted',
      args: ['-v', 'file'],
      free: true,
      want: ['the flag -v, -verbose takes no value, but was given "file"; write free arguments after "--"'],
    },
    {
      name: 'a flag with a value',
      args: ['--verbose=1'],
      free: false,
      want: ['the flag -v, -verbose takes no value, but was given "1"; write free arguments after "--"'],
    },
    { name: 'free arguments where none are accepted', args: ['a', 'b'], free: false, want: ['unexpected arguments: a b'] },
    {
      name: 'flags, then values, then free arguments, when several things are wrong',
      args: ['x', '-q', '--z=1', '-l'],
      free: false,
      want: ['unknown option "q"', 'the option -l, --listen needs a value', 'unknown option "z"', 'unexpected arguments: x'],
    },
    { name: 'a lone dash, which no option without a short name matches', args: ['-'], free: false, want: ['unknown option ""'] },
  ];
  for (const c of faulty) {
    it(`reports ${c.name}`, () => {
      const error = usageOf(def, c.args, c.free);
      expect(error).toBeInstanceOf(UsageError);
      expect(error).toBeInstanceOf(Error);
      expect(error.name).toBe('UsageError');
      expect(error.problems).toEqual(c.want);
      expect(error.message).toBe(c.want.join('\n'));
    });
  }
});
