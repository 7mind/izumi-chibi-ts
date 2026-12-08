import { afterAll, describe, expect, it, vi } from 'vitest';
import { DistageError, ModuleDef } from '../../src/distage/index.js';
import { HOST_SIGNALS, type HostProcess, type HostSignal, type HostStream, Output, RoleApp, SIGNAL_REPETITION_MS, makeTask, runMain } from '../../src/roles/index.js';
import { deferred, flush, rejection } from '../support/async.js';
import { Fixture, Task, descriptor, str } from '../support/roles.js';

/** A stream that keeps what was written, and tells that it has left the process only when the test says so. */
class FakeStream implements HostStream {
  text = '';
  readonly isTTY?: boolean;
  private readonly waiting: (() => void)[] = [];

  constructor(private readonly holds: boolean, isTTY?: boolean) {
    if (isTTY !== undefined) {
      this.isTTY = isTTY;
    }
  }

  write(text: string, done?: () => void): boolean {
    this.text += text;
    if (done !== undefined) {
      if (this.holds) {
        this.waiting.push(done);
      } else {
        done();
      }
    }
    return true;
  }

  /** Everything written so far has left the process. */
  drain(): void {
    this.waiting.splice(0).forEach(done => done());
  }
}

interface FakeOptions {
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly isTTY?: boolean;
  /** The streams report what was written as gone only when the test drains them. */
  readonly holds?: boolean;
}

/** Stands in for the process of Node: nothing here touches the real one. */
class FakeProcess implements HostProcess {
  readonly argv: readonly string[];
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly stdout: FakeStream;
  readonly stderr: FakeStream;
  readonly exits: number[] = [];
  /** For how long the process has run, in seconds: the test moves it. */
  seconds = 100;
  private readonly listeners = new Map<HostSignal, (() => void)[]>(HOST_SIGNALS.map(signal => [signal, []]));

  constructor(args: readonly string[], options?: FakeOptions) {
    this.argv = ['/usr/bin/node', '/opt/shop/main.js', ...args];
    this.env = options?.env ?? {};
    this.stdout = new FakeStream(options?.holds === true, options?.isTTY);
    this.stderr = new FakeStream(options?.holds === true);
  }

  on(signal: HostSignal, listener: () => void): this {
    this.listeners.get(signal)!.push(listener);
    return this;
  }

  off(signal: HostSignal, listener: () => void): this {
    this.listeners.set(signal, this.listeners.get(signal)!.filter(present => present !== listener));
    return this;
  }

  exit(status: number): void {
    this.exits.push(status);
  }

  uptime(): number {
    return this.seconds;
  }

  /** The process receives a signal. Returns whether somebody listened: if not, a real process would end. */
  receive(signal: HostSignal): boolean {
    const listening = [...this.listeners.get(signal)!];
    listening.forEach(listener => listener());
    return listening.length > 0;
  }

  /** How many listeners each signal has. */
  listening(): Record<HostSignal, number> {
    return { SIGINT: this.listeners.get('SIGINT')!.length, SIGTERM: this.listeners.get('SIGTERM')!.length };
  }
}

const NOT_LISTENING = { SIGINT: 0, SIGTERM: 0 };

describe('runMain', () => {
  // no test of this file may reach the process of the test runner
  const listenersOfTheRealProcess = HOST_SIGNALS.map(signal => process.listenerCount(signal));
  afterAll(() => {
    expect(HOST_SIGNALS.map(signal => process.listenerCount(signal))).toEqual(listenersOfTheRealProcess);
  });

  it('launches the command line of the process, prints the output of the roles to the standard output and the log to the standard error, and exits with status 0', async () => {
    const fixture = new Fixture();
    fixture.with(module => makeTask(module, Task, descriptor('echo')).from().func([Output], out => new Task('echo', fixture.journal, args => out.line(args.freeArgs.join(' ')))));
    const host = new FakeProcess([':echo', 'a', 'b']);
    await runMain(fixture.app({ name: 'shop' }), host);
    expect(host.stdout.text).toBe('a b\n');
    expect(host.stderr.text).toMatch(/^time=\S+ level=INFO msg="Application is about to start" name=shop version=""\n/);
    expect(host.stderr.text).toMatch(/level=INFO msg="Application finished"\n$/);
    expect(host.exits).toEqual([0]);
    expect(host.listening()).toEqual(NOT_LISTENING);
    expect(fixture.journal.events).toEqual(['task echo(a,b)']);
  });

  it('prints the reason to the standard error and exits with status 1 when the command line is refused', async () => {
    const fixture = new Fixture().resource('r').task('t', str('r'));
    const host = new FakeProcess([':nope']);
    await runMain(fixture.app(), host);
    expect(host.stderr.text).toMatch(/^unknown roles: nope\n\nAvailable roles:\n\[ \] t, task Task@t \(at .*\)\n$/);
    expect(host.stdout.text).toBe('');
    expect(host.exits).toEqual([1]);
    expect(host.listening()).toEqual(NOT_LISTENING);
    expect(fixture.journal.events).toEqual([]);
  });

  it('prints the failure after the log and exits with status 1 when a role fails', async () => {
    const fixture = new Fixture().resource('r').taskOf('bad', () => {
      throw new Error('boom');
    }, str('r'));
    const host = new FakeProcess(['-ll', 'error', ':bad']);
    await runMain(fixture.app(), host);
    expect(host.stderr.text).toBe('the task :bad failed: Error: boom\n');
    expect(host.exits).toEqual([1]);
    expect(fixture.journal.events).toEqual(['open r', 'task bad()', 'close r']);
  });

  it('prints all there is of an error that is not one of the library', async () => {
    class Defective extends RoleApp {
      override run(): Promise<void> {
        return Promise.reject(new TypeError('a defect'));
      }
    }
    const host = new FakeProcess([':t']);
    await runMain(new Defective({ module: new ModuleDef() }), host);
    expect(host.stderr.text).toMatch(/^TypeError: a defect\n {4}at /);
    expect(host.exits).toEqual([1]);

    class Odd extends RoleApp {
      override run(): Promise<void> {
        return Promise.reject('no error at all');
      }
    }
    const other = new FakeProcess([':t']);
    await runMain(new Odd({ module: new ModuleDef() }), other);
    expect(other.stderr.text).toBe('no error at all\n');
    expect(other.exits).toEqual([1]);
  });

  it.each(HOST_SIGNALS)('listens to the signals of the process while the launch runs, and ends the launch on %s', async signal => {
    const up = deferred<void>();
    const seen: unknown[] = [];
    let host!: FakeProcess;
    const fixture = new Fixture().resource('r').serviceOf('s', {
      start: aborted => {
        seen.push(host.listening());
        aborted.addEventListener('abort', () => seen.push(aborted.reason));
        up.resolve();
      },
      // the process still listens while the launch shuts down: a later signal ends it
      stop: () => {
        seen.push(host.listening());
      },
    }, str('r'));
    host = new FakeProcess(['-ll', 'warn', ':s']);
    const running = runMain(fixture.app(), host);
    await up.promise;
    await flush();
    expect(host.exits).toEqual([]);
    expect(fixture.journal.events).toEqual(['open r', 'start s()']);

    expect(host.receive(signal)).toBe(true);
    await running;
    expect(fixture.journal.events).toEqual(['open r', 'start s()', 'stop s', 'close r']);
    const [whileRunning, reason, ...whileStopping] = seen;
    expect(whileRunning).toEqual({ SIGINT: 1, SIGTERM: 1 });
    expect(reason).toBeInstanceOf(Error);
    expect(String(reason)).toBe(`AbortError: the process received ${signal}`);
    expect(whileStopping).toEqual([{ SIGINT: 1, SIGTERM: 1 }]);
    expect(host.listening()).toEqual(NOT_LISTENING);
    // a requested end is not a failure
    expect(host.stderr.text).toMatch(/^time=\S+ level=WARN msg="Termination requested"\n$/);
    expect(host.exits).toEqual([0]);
  });

  /** A launch of one service that is asked to end at second 100 and does not stop before the test says so. */
  async function stopping(first: HostSignal): Promise<{ host: FakeProcess; fixture: Fixture; running: Promise<void>; stop(): void }> {
    const up = deferred<void>();
    const stopped = deferred<void>();
    const fixture = new Fixture().serviceOf('s', { start: () => up.resolve(), stop: () => stopped.promise });
    const host = new FakeProcess(['-ll', 'error', ':s']);
    const running = runMain(fixture.app(), host);
    await up.promise;
    await flush();
    host.receive(first);
    await flush();
    expect([fixture.journal.events, host.exits]).toEqual([['start s()', 'stop s'], []]);
    return { host, fixture, running, stop: () => stopped.resolve() };
  }

  // A terminal sends Ctrl-C to every process of the foreground group, and a parent such as npm
  // passes it on once more: one request arrives as two signals.
  it('takes a signal that follows the first within the repetition interval for the same request', async () => {
    expect(SIGNAL_REPETITION_MS).toBe(500);
    const { host, fixture, running, stop } = await stopping('SIGINT');
    host.seconds = 100.001;
    host.receive('SIGINT');
    host.seconds = 100.3;
    host.receive('SIGTERM');
    host.seconds = 100.499;
    host.receive('SIGINT');
    await flush();
    // nothing ended the process, and the launch is still shutting down as the first signal asked
    expect([fixture.journal.events, host.exits, host.listening()]).toEqual([['start s()', 'stop s'], [], { SIGINT: 1, SIGTERM: 1 }]);
    stop();
    await running;
    expect([fixture.journal.events, host.exits]).toEqual([['start s()', 'stop s'], [0]]);
  });

  it.each<[HostSignal, HostSignal, number, number]>([
    ['SIGINT', 'SIGINT', 100.5, 130],
    ['SIGINT', 'SIGTERM', 100.6, 143],
    ['SIGTERM', 'SIGINT', 3700, 130],
    ['SIGTERM', 'SIGTERM', 100.5, 143],
  ])('is ended at once by a signal after the interval: %s, then %s at second %d exits with status %i', async (first, later, at, status) => {
    const { host, running, stop } = await stopping(first);
    host.seconds = at;
    host.receive(later);
    // at once: the service has not stopped
    expect(host.exits).toEqual([status]);
    stop();
    await running;
  });

  it('measures the interval from the first signal, not from the last one that it ignored', async () => {
    const { host, running, stop } = await stopping('SIGINT');
    host.seconds = 100.3;
    host.receive('SIGINT');
    expect(host.exits).toEqual([]);
    host.seconds = 100.6;
    host.receive('SIGINT');
    expect(host.exits).toEqual([130]);
    stop();
    await running;
  });

  it('refuses a process that cannot tell for how long it has run, before it launches anything', async () => {
    const fixture = new Fixture().task('t');
    const host = new FakeProcess([':t']);
    Object.defineProperty(host, 'uptime', { value: undefined });
    const error = await rejection(() => runMain(fixture.app(), host));
    expect(error).toBeInstanceOf(DistageError);
    expect((error as Error).message).toBe('roles: runMain needs the uptime of the process to tell a repeated signal from a later one, and this process has none');
    expect([fixture.journal.events, host.exits, host.listening()]).toEqual([[], [], NOT_LISTENING]);
  });

  it('exits when what was written has left the process, and not before', async () => {
    const fixture = new Fixture();
    fixture.with(module => makeTask(module, Task, descriptor('echo')).from().func([Output], out => new Task('echo', fixture.journal, () => out.line('printed'))));
    const host = new FakeProcess(['-ll', 'error', ':echo', ':nope'], { holds: true });
    const running = runMain(fixture.app(), host);
    await flush();
    expect(host.stderr.text).toContain('unknown roles: nope');
    expect(host.exits).toEqual([]);
    host.stdout.drain();
    await flush();
    expect(host.exits).toEqual([]);
    host.stderr.drain();
    await running;
    expect(host.exits).toEqual([1]);
  });

  it('keeps the process alive with a timer while the launch runs, and no longer', async () => {
    const set = vi.spyOn(globalThis, 'setInterval');
    const cleared = vi.spyOn(globalThis, 'clearInterval');
    try {
      const up = deferred<void>();
      const fixture = new Fixture().serviceOf('s', { start: () => up.resolve() });
      const host = new FakeProcess(['-ll', 'error', ':s']);
      const running = runMain(fixture.app(), host);
      await up.promise;
      await flush();
      // nothing of the service would keep a process alive; the timer of runMain does
      expect(set.mock.calls.map(([, delay]) => delay)).toEqual([2 ** 31 - 1]);
      expect(cleared).not.toHaveBeenCalled();
      host.receive('SIGTERM');
      await running;
      expect(set).toHaveBeenCalledTimes(1);
      expect(cleared.mock.calls).toEqual([[set.mock.results[0]!.value]]);
    } finally {
      set.mockRestore();
      cleared.mockRestore();
    }
  });

  it('releases the timer when the launch fails, too', async () => {
    const set = vi.spyOn(globalThis, 'setInterval');
    const cleared = vi.spyOn(globalThis, 'clearInterval');
    try {
      await runMain(new Fixture().task('t').app(), new FakeProcess([':nope']));
      expect(cleared.mock.calls).toEqual([[set.mock.results[0]!.value]]);
    } finally {
      set.mockRestore();
      cleared.mockRestore();
    }
  });

  const colours: readonly (readonly [string, FakeOptions, boolean])[] = [
    ['a terminal', { isTTY: true }, true],
    ['a terminal and an empty NO_COLOR', { isTTY: true, env: { NO_COLOR: '', TERM: 'xterm' } }, true],
    ['a terminal and NO_COLOR', { isTTY: true, env: { NO_COLOR: '1' } }, false],
    ['a dumb terminal', { isTTY: true, env: { TERM: 'dumb' } }, false],
    ['a pipe', { isTTY: false }, false],
    ['a stream that does not say what it is', {}, false],
  ];

  it.each(colours)('tells the roles whether the output shows colours: with %s', async (_name, options, expected) => {
    const seen: boolean[] = [];
    const fixture = new Fixture();
    fixture.with(module => makeTask(module, Task, descriptor('look')).from().func([Output], out => new Task('look', fixture.journal, () => {
      seen.push(out.colors);
    })));
    const host = new FakeProcess([':look'], options);
    await runMain(fixture.app(), host);
    expect(seen).toEqual([expected]);
    expect(host.exits).toEqual([0]);
  });

  // The two tests below hide a global of the real environment. They restore it before anything is
  // awaited, and they call runMain only after they saw that the global is hidden: with the real
  // process in reach runMain would end the test runner.
  it('fails with a clear error where there is no process object', async () => {
    const descriptorOfProcess = Object.getOwnPropertyDescriptor(globalThis, 'process')!;
    let failing: Promise<unknown> | undefined;
    try {
      Object.defineProperty(globalThis, 'process', { value: undefined, configurable: true });
      if ((globalThis as { process?: unknown }).process === undefined) {
        failing = rejection(() => runMain(new Fixture().task('t').app()));
      }
    } finally {
      Object.defineProperty(globalThis, 'process', descriptorOfProcess);
    }
    expect(failing).toBeDefined();
    const error = await failing;
    expect(error).toBeInstanceOf(DistageError);
    expect((error as Error).message).toBe('roles: runMain needs the process object of Node, and this environment has none: launch the application with run, which takes the command line, the signal and the output as arguments');
  });

  it('fails with a clear error where there is no AbortController, before it touches the process', async () => {
    const host = new FakeProcess([':t']);
    const descriptorOfController = Object.getOwnPropertyDescriptor(globalThis, 'AbortController')!;
    let failing: Promise<unknown>;
    try {
      Object.defineProperty(globalThis, 'AbortController', { value: undefined, configurable: true });
      failing = rejection(() => runMain(new Fixture().task('t').app(), host));
    } finally {
      Object.defineProperty(globalThis, 'AbortController', descriptorOfController);
    }
    const error = await failing;
    expect(error).toBeInstanceOf(DistageError);
    expect((error as Error).message).toBe('roles: runMain needs an AbortController to turn the signals of the process into the end of the launch, and this environment has none');
    expect([host.listening(), host.exits, host.stderr.text]).toEqual([NOT_LISTENING, [], '']);
    expect(typeof AbortController).toBe('function');
  });

  it('fails with a clear error where there are no timers to keep the process alive with, before it touches the process', async () => {
    const host = new FakeProcess([':t']);
    const descriptorOfTimer = Object.getOwnPropertyDescriptor(globalThis, 'setInterval')!;
    let failing: Promise<unknown>;
    try {
      Object.defineProperty(globalThis, 'setInterval', { value: undefined, configurable: true });
      failing = rejection(() => runMain(new Fixture().task('t').app(), host));
    } finally {
      Object.defineProperty(globalThis, 'setInterval', descriptorOfTimer);
    }
    const error = await failing;
    expect(error).toBeInstanceOf(DistageError);
    expect((error as Error).message).toBe('roles: runMain needs setInterval and clearInterval to keep the process alive while the launch runs, and this environment has none');
    expect([host.listening(), host.exits, host.stderr.text]).toEqual([NOT_LISTENING, [], '']);
    expect(typeof setInterval).toBe('function');
  });
});
