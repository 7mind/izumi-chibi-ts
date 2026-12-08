import { describe, expect, it, vi } from 'vitest';
import { type LogLevel, type LogRecord, LOG_FORMATS, LOG_LEVELS, Logger, createLogger, formatJson, formatText, makeTask } from '../../src/roles/index.js';
import { Fixture, Task, launched } from '../support/roles.js';

const TIME = 'time=2026-12-06T12:00:00.000Z';

function shop(): Fixture {
  return new Fixture().task('t').service('s');
}

// After TestLogOptions of Gore.
describe('the log of a launch', () => {
  it('says what the launcher does, step by step, at the level info and in the text format', async () => {
    const { log, output } = await launched(shop().app({ name: 'shop', version: '1.2' }), [':t', ':s']);
    expect(log).toBe([
      'level=INFO msg="Application is about to start" name=shop version=1.2',
      'level=INFO msg=Roles launching="[t s]" available="[s t]"',
      'level=INFO msg="Planning finished" activation={} steps=2',
      'level=INFO msg="Going to run tasks" tasks=1',
      'level=INFO msg="Task is about to start" task=t',
      'level=INFO msg="Task finished" task=t',
      'level=INFO msg="Going to run services" services=1',
      'level=INFO msg="Role is about to initialize" role=s',
      'level=INFO msg="Role initialized" role=s',
      'level=INFO msg="Going to shut down..."',
      'level=INFO msg="Role stopped" role=s',
      'level=INFO msg="Application finished"',
    ].map(line => `${TIME} ${line}\n`).join(''));
    // the log is not the output
    expect(output).toBe('');
  });

  it('says that there are no services to wait for', async () => {
    const { log } = await launched(shop().app(), [':t']);
    expect(log).toContain('level=INFO msg="No services to run, exiting..."\n');
    expect(log).not.toContain('Going to run services');
  });

  it('has the plan at the level debug', async () => {
    const { log } = await launched(shop().app(), ['-ll', 'DEBUG', ':t']);
    expect(log).toContain(`${TIME} level=DEBUG msg=Plan plan="Plan of [Task@t] under {}:\\n  1. Task@t := function"\n`);
  });

  it('is empty at a level above its records', async () => {
    expect((await launched(shop().app(), ['--log-level-root=error', ':t', ':s'])).log).toBe('');
    expect((await launched(shop().app(), ['-ll', 'critical', ':t'])).log).toBe('');
  });

  it('is in the format that -lf names, in any case', async () => {
    expect((await launched(shop().app(), ['-lf', 'TEXT', ':t'])).log).toContain('level=INFO msg="Task finished" task=t\n');

    const { log } = await launched(shop().app({ name: 'shop' }), ['-lf', 'json', '-ll', 'trace', ':t']);
    const records = log.trimEnd().split('\n').map(line => JSON.parse(line) as Record<string, unknown>);
    expect(records.length).toBeGreaterThanOrEqual(6);
    expect(records[0]).toEqual({ time: '2026-12-06T12:00:00.000Z', level: 'INFO', msg: 'Application is about to start', name: 'shop', version: '' });
    expect(records[1]).toEqual({ time: '2026-12-06T12:00:00.000Z', level: 'INFO', msg: 'Roles', launching: ['t'], available: ['s', 't'] });
    expect(records.map(record => record['level'])).toContain('DEBUG');
  });

  it('is discarded when the launch is given nowhere to write it, and has the time of the system when it is given no clock', async () => {
    await shop().app().run([':t']);
    let log = '';
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date(Date.UTC(2031, 0, 2, 3, 4, 5, 6)));
      await shop().app().run([':t'], { log: text => { log += text; } });
    } finally {
      vi.useRealTimers();
    }
    const lines = log.trimEnd().split('\n');
    expect(lines.length).toBeGreaterThan(5);
    expect(lines.every(line => line.startsWith('time=2031-01-02T03:04:05.006Z level=INFO '))).toBe(true);
  });
});

// After TestLoggerComponent of Gore.
describe('the logger of the launcher', () => {
  function logging(fixture: Fixture): Fixture {
    return fixture.with(module =>
      makeTask(module, Task, { id: 'log' }).from().func([Logger], log =>
        new Task('log', fixture.journal, () => {
          log.trace('finest');
          log.critical('worst');
          log.debug('fine', { n: 1 });
          log.log('warn', 'by its level');
          fixture.journal.add(`enabled: ${LOG_LEVELS.filter(level => log.enabled(level)).join(' ')}`);
        })));
  }

  it('is a component, with the level of the command line', async () => {
    const all = logging(new Fixture());
    const trace = await launched(all.app(), ['-ll', 'trace', ':log']);
    for (const line of ['level=TRACE msg=finest\n', 'level=CRITICAL msg=worst\n', 'level=DEBUG msg=fine n=1\n', 'level=WARN msg="by its level"\n']) {
      expect(trace.log).toContain(line);
    }
    const debug = await launched(all.app(), ['-ll', 'debug', ':log']);
    expect(debug.log).not.toContain('finest');
    expect(debug.log).toContain('msg=fine');
    await launched(all.app(), ['-ll', 'error', ':log']);
    expect(all.journal.events.filter(event => event.startsWith('enabled'))).toEqual([
      'enabled: trace debug info warn error critical',
      'enabled: debug info warn error critical',
      'enabled: error critical',
    ]);
  });

  it('is replaced for the components by a logger that the application binds; the launcher keeps its own', async () => {
    const own: string[] = [];
    const fixture = logging(new Fixture());
    fixture.with(module => module.make(Logger).from().value(createLogger({ level: 'trace', clock: () => new Date(0), write: record => own.push(record.message) })));
    const { log } = await launched(fixture.app(), ['-ll', 'trace', ':log']);
    expect(own).toEqual(['finest', 'worst', 'fine', 'by its level']);
    expect(log).not.toContain('worst');
    expect(log).toContain('msg="Task finished" task=log');
  });
});

describe('a logger', () => {
  it('passes the records at or above its level on, with the time of its clock', () => {
    const records: LogRecord[] = [];
    let now = 0;
    const logger = createLogger({ level: 'warn', clock: () => new Date(++now), write: record => records.push(record) });
    const levels: readonly LogLevel[] = LOG_LEVELS;
    levels.forEach(level => logger.log(level, `by log: ${level}`));
    logger.trace('t');
    logger.debug('d');
    logger.info('i');
    logger.warn('w', { a: 1 });
    logger.error('e');
    logger.critical('c');
    expect(records.map(record => `${record.time.getTime()} ${record.level} ${record.message} ${JSON.stringify(record.fields)}`)).toEqual([
      '1 warn by log: warn {}',
      '2 error by log: error {}',
      '3 critical by log: critical {}',
      '4 warn w {"a":1}',
      '5 error e {}',
      '6 critical c {}',
    ]);
    expect(levels.map(level => logger.enabled(level))).toEqual([false, false, false, true, true, true]);
    expect(Object.isFrozen(logger)).toBe(true);
    // the levels and the formats are those of the command line
    expect([LOG_LEVELS, LOG_FORMATS]).toEqual([['trace', 'debug', 'info', 'warn', 'error', 'critical'], ['text', 'json']]);
  });

  const time = new Date(Date.UTC(2026, 11, 6, 12, 0, 0, 7));
  const cycle: Record<string, unknown> = {};
  cycle['self'] = cycle;
  const record: LogRecord = {
    time,
    level: 'warn',
    message: 'two words',
    fields: {
      word: 'plain',
      empty: '',
      spaced: 'a b',
      quote: 'say "x"',
      equals: 'a=b',
      newline: 'a\nb',
      count: 3,
      big: 10n,
      yes: true,
      nothing: null,
      absent: undefined,
      error: new TypeError('boom'),
      list: ['a', 2, 'b c'],
      object: { a: [1, { b: 2n }], e: new Error('inner') },
      cycle,
      'a key': 1,
      msg: 'again',
    },
  };

  it('writes a record as a line of pairs', () => {
    expect(formatText(record)).toBe([
      'time=2026-12-06T12:00:00.007Z',
      'level=WARN',
      'msg="two words"',
      'word=plain',
      'empty=""',
      'spaced="a b"',
      'quote="say \\"x\\""',
      'equals="a=b"',
      'newline="a\\nb"',
      'count=3',
      'big=10',
      'yes=true',
      'nothing=null',
      'absent=undefined',
      'error="TypeError: boom"',
      'list="[a 2 b c]"',
      'object="{\\"a\\":[1,{\\"b\\":\\"2\\"}],\\"e\\":\\"Error: inner\\"}"',
      'cycle="[object Object]"',
      '"a key"=1',
      'msg=again',
    ].join(' '));
    expect(formatText({ time, level: 'info', message: 'plain', fields: {} })).toBe('time=2026-12-06T12:00:00.007Z level=INFO msg=plain');
  });

  it('writes a record as a JSON object', () => {
    const line = formatJson(record);
    expect(line).toBe(
      '{"time":"2026-12-06T12:00:00.007Z","level":"WARN","msg":"two words","word":"plain","empty":"","spaced":"a b","quote":"say \\"x\\"","equals":"a=b","newline":"a\\nb",'
      + '"count":3,"big":"10","yes":true,"nothing":null,"absent":null,"error":"TypeError: boom","list":["a",2,"b c"],"object":{"a":[1,{"b":"2"}],"e":"Error: inner"},'
      + '"cycle":"[object Object]","a key":1,"msg":"again"}',
    );
    expect(line).not.toContain('\n');
    // a field named like a part of the record does not replace that part in the line
    expect(line.indexOf('"msg":"two words"')).toBeLessThan(line.indexOf('"msg":"again"'));
    // what JSON has no form for is written as a text
    const fn = (): void => undefined;
    expect(JSON.parse(formatJson({ time, level: 'trace', message: '', fields: { fn, symbol: Symbol('x') } }))).toEqual({ time: '2026-12-06T12:00:00.007Z', level: 'TRACE', msg: '', fn: String(fn), symbol: 'Symbol(x)' });
  });

  it('does not fail on a clock that gives no date', () => {
    const invalid = { time: new Date(Number.NaN), level: 'info', message: 'm', fields: {} } as const;
    expect(formatText(invalid)).toBe('time="Invalid Date" level=INFO msg=m');
    expect(formatJson(invalid)).toBe('{"time":"Invalid Date","level":"INFO","msg":"m"}');
  });
});
