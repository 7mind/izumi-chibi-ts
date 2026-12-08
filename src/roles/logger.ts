import { DIKey } from '../distage/index.js';
import { describeCause } from './errors.js';

/** The levels of the log, from the least to the most severe. */
export const LOG_LEVELS = Object.freeze(['trace', 'debug', 'info', 'warn', 'error', 'critical'] as const);

/** A level of the log. */
export type LogLevel = (typeof LOG_LEVELS)[number];

/** The formats of the log: lines of `key=value` pairs, or a JSON object per line. */
export const LOG_FORMATS = Object.freeze(['text', 'json'] as const);

/** A format of the log. */
export type LogFormat = (typeof LOG_FORMATS)[number];

/** What a record says beside its message: values by name. */
export type LogFields = Readonly<Record<string, unknown>>;

/** One entry of the log. */
export interface LogRecord {
  readonly time: Date;
  readonly level: LogLevel;
  readonly message: string;
  readonly fields: LogFields;
}

/**
 * The logger that the launcher configures from `-ll` and `-lf`, logs with itself and provides to
 * the application. It is an interface and not a logging library: an application that has a
 * library of its own binds this key to an adapter, which {@link createLogger} makes from one
 * function.
 */
export interface Logger {
  /** Writes a record of the level, unless the level is below that of the logger. */
  log(level: LogLevel, message: string, fields?: LogFields): void;
  /** {@link log} at the level `trace`: what is of use only while a defect is hunted. */
  trace(message: string, fields?: LogFields): void;
  /** {@link log} at the level `debug`. */
  debug(message: string, fields?: LogFields): void;
  /** {@link log} at the level `info`. */
  info(message: string, fields?: LogFields): void;
  /** {@link log} at the level `warn`. */
  warn(message: string, fields?: LogFields): void;
  /** {@link log} at the level `error`. */
  error(message: string, fields?: LogFields): void;
  /** {@link log} at the level `critical`: what the application does not survive. */
  critical(message: string, fields?: LogFields): void;
  /** Tells whether a record of the level would be written: for records that are costly to make. */
  enabled(level: LogLevel): boolean;
}

/** The key of the {@link Logger}. */
export const Logger: DIKey<Logger> = DIKey.token<Logger>('Logger');

/** What {@link createLogger} makes a logger of. */
export interface LoggerSettings {
  /** The least severe level that is written. */
  readonly level: LogLevel;
  /** Tells the time of a record. */
  readonly clock: () => Date;
  /** Receives every record that is written. */
  readonly write: (record: LogRecord) => void;
}

const NO_FIELDS: LogFields = Object.freeze({});

function severity(level: LogLevel): number {
  return LOG_LEVELS.indexOf(level);
}

/**
 * A logger that passes the records at or above a level to a function, each with the time of a
 * clock:
 *
 *     createLogger({ level: 'info', clock: () => new Date(), write: record => sink(formatText(record)) })
 */
export function createLogger(settings: LoggerSettings): Logger {
  const { level: minimum, clock, write } = settings;
  const enabled = (level: LogLevel): boolean => severity(level) >= severity(minimum);
  const log = (level: LogLevel, message: string, fields?: LogFields): void => {
    if (enabled(level)) {
      write({ time: clock(), level, message, fields: fields ?? NO_FIELDS });
    }
  };
  const at = (level: LogLevel) => (message: string, fields?: LogFields): void => log(level, message, fields);
  return Object.freeze({
    log,
    trace: at('trace'),
    debug: at('debug'),
    info: at('info'),
    warn: at('warn'),
    error: at('error'),
    critical: at('critical'),
    enabled,
  });
}

/** The keys of a record that every line of the log has. */
const TIME_KEY = 'time';
const LEVEL_KEY = 'level';
const MESSAGE_KEY = 'msg';

/** A text that can stand in a line of `key=value` pairs without quotes. */
const BARE = /^[^\s"=\u0000-\u001f\u007f]+$/;

function quoted(text: string): string {
  return BARE.test(text) ? text : JSON.stringify(text);
}

/** The time of a record; a clock that gives no valid date does not make the logger fail. */
function timestamp(time: Date): string {
  return Number.isNaN(time.getTime()) ? String(time) : time.toISOString();
}

/** The JSON text of a value, or undefined where JSON has none: for a cycle, a function, a symbol. */
function jsonOf(value: unknown): string | undefined {
  try {
    return JSON.stringify(value, (_key, nested: unknown) => (typeof nested === 'bigint' ? nested.toString() : nested instanceof Error ? describeCause(nested) : nested));
  } catch {
    return undefined;
  }
}

function textValue(value: unknown): string {
  switch (typeof value) {
    case 'string':
      return value;
    case 'number':
    case 'boolean':
    case 'bigint':
    case 'undefined':
      return String(value);
    default:
      break;
  }
  if (value === null) {
    return 'null';
  }
  if (value instanceof Error) {
    return describeCause(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(textValue).join(' ')}]`;
  }
  return jsonOf(value) ?? describeCause(value);
}

/**
 * A record as a line of `key=value` pairs, without the end of the line:
 *
 *     time=2026-12-06T12:00:00.000Z level=INFO msg="Task finished" task=seed
 *
 * The time, the level and the message come first, then the fields in their order. A string is
 * written as it is; numbers, booleans, `null` and `undefined` by their names; an error as its
 * name and message; an array as its elements between brackets, separated by spaces; anything
 * else as JSON. A key or a value that is empty or has a space, a quote, an equals sign or a
 * control character is quoted as a JSON string.
 */
export function formatText(record: LogRecord): string {
  const pairs: (readonly [string, string])[] = [
    [TIME_KEY, timestamp(record.time)],
    [LEVEL_KEY, record.level.toUpperCase()],
    [MESSAGE_KEY, record.message],
    ...Object.entries(record.fields).map(([key, value]) => [key, textValue(value)] as const),
  ];
  return pairs.map(([key, value]) => `${quoted(key)}=${quoted(value)}`).join(' ');
}

/**
 * A record as a JSON object on one line, without the end of the line:
 *
 *     {"time":"2026-12-06T12:00:00.000Z","level":"INFO","msg":"Task finished","task":"seed"}
 *
 * The time, the level and the message come first, then the fields in their order. A field named
 * like one of the three is written as well, after them: the line then has the name twice, as a
 * line of the text format has. An error is written as its name and message, a big integer as its
 * digits, and what JSON cannot express (`undefined`, a function, a cycle) as `null` or as a text.
 */
export function formatJson(record: LogRecord): string {
  const members: (readonly [string, unknown])[] = [
    [TIME_KEY, timestamp(record.time)],
    [LEVEL_KEY, record.level.toUpperCase()],
    [MESSAGE_KEY, record.message],
    ...Object.entries(record.fields),
  ];
  return `{${members.map(([key, value]) => `${JSON.stringify(key)}:${value === undefined ? 'null' : (jsonOf(value) ?? JSON.stringify(describeCause(value)))}`).join(',')}}`;
}

/** The function that renders a record in each format. */
const LOG_FORMATTERS: Readonly<Record<LogFormat, (record: LogRecord) => string>> = Object.freeze({ text: formatText, json: formatJson });

/** Ends a line of the log. */
const LINE_END = '\n';

/** What a logger writes with when its log is a text: every record as a line of a format, with its end, in one piece. */
export function lineWriter(format: LogFormat, sink: (text: string) => void): (record: LogRecord) => void {
  const render = LOG_FORMATTERS[format];
  return record => sink(`${render(record)}${LINE_END}`);
}

/** The level of a name as the command line gives it, in any case; undefined for a name that is none. */
export function parseLogLevel(name: string): LogLevel | undefined {
  const lower = name.toLowerCase();
  return LOG_LEVELS.find(level => level === lower);
}

/** The format of a name as the command line gives it, in any case; undefined for a name that is none. */
export function parseLogFormat(name: string): LogFormat | undefined {
  const lower = name.toLowerCase();
  return LOG_FORMATS.find(format => format === lower);
}
