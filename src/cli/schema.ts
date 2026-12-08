import type { EntrypointArgs } from './args.js';
import { LONG_PREFIX, OPTIONS_END, SHORT_PREFIX } from './syntax.js';

/** Quotes a piece of a command line or of a declaration for a message. */
function quote(text: string): string {
  return JSON.stringify(text);
}

/** One declared option. */
export class ArgDef {
  constructor(
    /** The name of the option, without dashes: `-name` and `--name` on a command line both name it. */
    readonly long: string,
    /** A second name of the option, without dashes and with the same meaning; empty when the option has none. */
    readonly short: string,
    /** Describes the option in the help. */
    readonly doc: string,
    /** Tells an option with a value from a flag. */
    readonly takesValue: boolean,
    /** Describes the value in the help; empty for a flag. */
    readonly valueDoc: string,
  ) {
    Object.freeze(this);
  }

  /** Tells whether a name from the command line is a name of the option. */
  matches(name: string): boolean {
    return name === this.long || (this.short !== '' && name === this.short);
  }

  /** The names of the option as the help has them: `-s, --long`, or `-s, -long` for a flag. */
  toString(): string {
    const long = `${this.takesValue ? LONG_PREFIX : SHORT_PREFIX}${this.long}`;
    return this.short === '' ? long : `${SHORT_PREFIX}${this.short}, ${long}`;
  }
}

/** Reports the mistakes in the declarations of a {@link ParserDef}. */
export class ParserDefError extends Error {
  constructor(
    /** The mistakes, in the order of the declarations. */
    readonly problems: readonly string[],
  ) {
    super(problems.join('\n'));
    this.name = 'ParserDefError';
  }
}

/** Reports arguments that a {@link ParserDef} does not allow. */
export class UsageError extends Error {
  constructor(
    /** The findings: about flags, then about values, then about free arguments. */
    readonly problems: readonly string[],
  ) {
    super(problems.join('\n'));
    this.name = 'UsageError';
  }
}

/** The characters that the name of an option must not contain. */
const NOT_IN_A_NAME = /[= \t\n]/;

/** The mistake in one name of an option, if it has one. */
function nameMistake(kind: 'long' | 'short', name: string): string | undefined {
  if (name.startsWith(SHORT_PREFIX)) {
    return `the ${kind} name ${quote(name)} of an option must be given without dashes`;
  }
  if (NOT_IN_A_NAME.test(name)) {
    return `the ${kind} name ${quote(name)} of an option must not contain '=' or a space`;
  }
  return undefined;
}

/**
 * Declares the options that an application or a role accepts:
 *
 * ```ts
 * const options = new ParserDef();
 * const listen = options.arg('listen', 'l', 'address to listen on', '<host:port>');
 * const verbose = options.flag('verbose', 'v', 'log every request');
 * ```
 *
 * The returned {@link ArgDef} values are then used to read parsed arguments:
 *
 * ```ts
 * const address = findValue(args, listen);
 * ```
 *
 * A mistake in a declaration does not throw, since declarations are usually module-level
 * constants: {@link ParserDef.error} reports it.
 */
export class ParserDef {
  private readonly options: ArgDef[] = [];
  private readonly mistakes: string[] = [];

  /**
   * Declares an option that takes a value: `--name=value` or `-short value`. The short name may be
   * empty; `valueDoc` describes the value in the help, as in `<path>` or `{text|json}`.
   */
  arg(name: string, short: string, doc: string, valueDoc: string): ArgDef {
    return this.add(new ArgDef(name, short, doc, true, valueDoc));
  }

  /** Declares an option without a value: `-name` or `-short`. The short name may be empty. */
  flag(name: string, short: string, doc: string): ArgDef {
    return this.add(new ArgDef(name, short, doc, false, ''));
  }

  /** Records the mistakes of a declaration; the option is declared all the same. */
  private add(option: ArgDef): ArgDef {
    if (option.long === '') {
      this.mistakes.push('an option needs a name');
    }
    for (const mistake of [nameMistake('long', option.long), nameMistake('short', option.short)]) {
      if (mistake !== undefined) {
        this.mistakes.push(mistake);
      }
    }
    if (option.short !== '' && option.short === option.long) {
      this.mistakes.push(`the option ${quote(option.long)} has the same short and long name`);
    }
    for (const other of this.options) {
      for (const name of [option.long, option.short]) {
        if (name !== '' && other.matches(name)) {
          this.mistakes.push(`the option name ${quote(name)} is declared twice`);
        }
      }
    }
    this.options.push(option);
    return option;
  }

  /** The declared options in the order of their declaration. */
  enumerate(): readonly ArgDef[] {
    return this.options.slice();
  }

  /** Tells whether no option is declared. */
  isEmpty(): boolean {
    return this.options.length === 0;
  }

  /**
   * Reports the mistakes in the declarations: a missing or malformed name, and a name that two
   * options share. Undefined when there is none.
   */
  error(): ParserDefError | undefined {
    return this.mistakes.length === 0 ? undefined : new ParserDefError(this.mistakes.slice());
  }

  /** The first declared option that has the given name. */
  private find(name: string): ArgDef | undefined {
    return this.options.find(option => option.matches(name));
  }

  /**
   * Compares parsed arguments with the declared options. It reports options that are not
   * declared, an option that needs a value and has none, a flag that was given a value, and free
   * arguments where none are accepted. Undefined when there is nothing to report.
   *
   * `parse` cannot know that an option is a flag: `-verbose input.txt` reads as the option
   * `verbose` with the value `input.txt`. This is reported as a flag that was given a value; a free
   * argument after a flag is written after `--`.
   *
   * The check is stricter than the upstream launcher, which ignores options that nobody declared
   * and free arguments that nobody accepts.
   */
  check(args: EntrypointArgs, freeArgsAllowed: boolean): UsageError | undefined {
    const problems: string[] = [];
    for (const flag of args.flags) {
      const option = this.find(flag.name);
      if (option === undefined) {
        problems.push(`unknown option ${quote(flag.name)}`);
      } else if (option.takesValue) {
        problems.push(`the option ${option.toString()} needs a value`);
      }
    }
    for (const value of args.values) {
      const option = this.find(value.name);
      if (option === undefined) {
        problems.push(`unknown option ${quote(value.name)}`);
      } else if (!option.takesValue) {
        problems.push(
          `the flag ${option.toString()} takes no value, but was given ${quote(value.value)}; write free arguments after ${quote(OPTIONS_END)}`,
        );
      }
    }
    if (args.freeArgs.length > 0 && !freeArgsAllowed) {
      problems.push(`unexpected arguments: ${args.freeArgs.join(' ')}`);
    }
    return problems.length === 0 ? undefined : new UsageError(problems);
  }
}

/** Describes the options of the application itself, for the help. */
export interface GlobalArgsSchema {
  /** The options of the application; a definition without options when it has none. */
  readonly parser: ParserDef;
  /** Precedes the options in the help; may be empty. */
  readonly doc: string;
  /** Follows the options in the help; may be empty. */
  readonly notes: string;
}

/** Describes the command line of one role, for the help. */
export interface RoleParserSchema {
  /** The name of the role. */
  readonly id: string;
  /** The options of the role; a definition without options when it has none. */
  readonly parser: ParserDef;
  /** Precedes the options in the help; may be empty. */
  readonly doc: string;
  /** Follows the options in the help; may be empty. */
  readonly notes: string;
  /** Tells whether the role accepts free arguments. */
  readonly freeArgsAllowed: boolean;
}

/** Describes the whole command line of an application, for the help. */
export interface ParserSchema {
  readonly globalArgsSchema: GlobalArgsSchema;
  /** The roles, in the order in which the help lists them. */
  readonly descriptors: readonly RoleParserSchema[];
}
