/**
 * `runMain` in a real process. The fake process of `main.test.ts` shows what `runMain` asks of a
 * process; these tests show that Node answers as `runMain` expects: a signal reaches the listener,
 * a second signal ends the process at once, and what was written arrives
 * before the process exits.
 */
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SIGNAL_REPETITION_MS } from '../../src/roles/index.js';

const root = fileURLToPath(new URL('../..', import.meta.url));
/** Signals are delivered to a process on POSIX systems only. */
const posix = process.platform !== 'win32';

/** How long after the repetition interval the test sends the signal that must end the program, in milliseconds. */
const AFTER_THE_INTERVAL_MS = 150;

interface Ended {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly stdout: string;
  readonly stderr: string;
}

/** A running program: what it has printed so far, and its end. */
class Program {
  private out = '';
  private err = '';
  private closed = false;
  private readonly watchers: (() => void)[] = [];
  readonly ended: Promise<Ended>;

  constructor(private readonly child: ChildProcess) {
    child.stdout!.setEncoding('utf8').on('data', (chunk: string) => {
      this.out += chunk;
      this.watchers.splice(0).forEach(watch => watch());
    });
    child.stderr!.setEncoding('utf8').on('data', (chunk: string) => {
      this.err += chunk;
    });
    this.ended = new Promise((resolve, reject) => {
      child.on('error', reject);
      // 'close' comes after the streams have ended: everything that was printed is here
      child.on('close', (code, signal) => {
        this.closed = true;
        resolve({ code, signal, stdout: this.out, stderr: this.err });
        this.watchers.splice(0).forEach(watch => watch());
      });
    });
  }

  /** Resolves when the program has printed the text to its standard output; fails when it ends without. */
  async printed(text: string): Promise<void> {
    while (!this.out.includes(text)) {
      if (this.closed) {
        throw new Error(`the program ended without printing ${JSON.stringify(text)}; it printed ${JSON.stringify(this.out)} and logged ${JSON.stringify(this.err)}`);
      }
      await new Promise<void>(resolve => {
        this.watchers.push(resolve);
      });
    }
  }

  send(signal: NodeJS.Signals): void {
    if (!this.child.kill(signal)) {
      throw new Error(`the program could not be sent ${signal}`);
    }
  }
}

// A test waits for what the program prints and for its end. One test also lets time pass, because
// the rule it checks is about time; being late cannot make it fail. The limit is for a machine
// that is slow to start a process.
describe('a role application as a program', { timeout: 60_000 }, () => {
  // The program imports the sources. It is compiled by tsc into a directory of its own under
  // build/, as the examples are, and run by node, as the program of a user is.
  const out = join(root, 'build/roles-program');
  const main = join(out, 'tests/roles/program/main.js');
  const running: ChildProcess[] = [];

  beforeAll(() => {
    rmSync(out, { recursive: true, force: true });
    execFileSync(join(root, 'node_modules/.bin/tsc'), ['-p', join(root, 'tests/roles/program'), '--outDir', out], { cwd: root, stdio: 'pipe' });
    writeFileSync(join(out, 'package.json'), JSON.stringify({ type: 'module', private: true }));
  }, 120_000);

  afterAll(() => {
    // a test that failed half-way must not leave its program behind
    running.filter(child => child.exitCode === null && child.signalCode === null).forEach(child => child.kill('SIGKILL'));
    rmSync(out, { recursive: true, force: true });
  });

  function start(...args: string[]): Program {
    // The program watches its standard input, which this process holds open: should the test
    // runner go away without ending the program, the program ends itself.
    const child = spawn(process.execPath, [main, ...args], { stdio: ['pipe', 'pipe', 'pipe'] });
    running.push(child);
    return new Program(child);
  }

  it('runs the roles of its command line, prints their output and its log apart, and exits with status 0', async () => {
    const { code, stdout, stderr } = await start(':echo', 'a', 'b').ended;
    expect(stdout).toBe('a b\n');
    expect(stderr).toMatch(/^time=\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z level=INFO msg="Application is about to start" name=program version=1\n/);
    expect(stderr).toMatch(/level=INFO msg="Task finished" task=echo\n/);
    expect(code).toBe(0);
  });

  it('keeps quiet at a log level above its records', async () => {
    expect(await start('-ll', 'error', ':echo', 'x').ended).toEqual({ code: 0, signal: null, stdout: 'x\n', stderr: '' });
  });

  it('exits with status 1 and the reason on the standard error when its command line is refused', async () => {
    const { code, stdout, stderr } = await start(':nope').ended;
    expect(stderr).toMatch(/^unknown roles: nope\n\nAvailable roles:\n\[ \] echo, task Echo \(at .*main\.js:\d+:\d+\)\n/);
    expect([code, stdout]).toEqual([1, '']);
  });

  it('exits with status 1 and the failure on the standard error when a task fails', async () => {
    const { code, stdout, stderr } = await start('-ll', 'error', ':fail').ended;
    expect([code, stdout, stderr]).toEqual([1, '', 'the task :fail failed: Error: this task always fails\n']);
  });

  it('has written everything when it exits, however much it is', async () => {
    const lines = 50_000;
    const { code, stdout } = await start('-ll', 'error', ':flood', String(lines)).ended;
    expect(code).toBe(0);
    expect(stdout.length).toBe(Array.from({ length: lines }, (_, line) => `line ${line} of the flood\n`).join('').length);
    expect(stdout.endsWith(`line ${lines - 1} of the flood\n`)).toBe(true);
  });

  it.runIf(posix).each(['SIGINT', 'SIGTERM'] as const)('stops its services and exits with status 0 on %s', async signal => {
    const program = start(':serve');
    await program.printed('serving\n');
    program.send(signal);
    const { code, stdout, stderr } = await program.ended;
    expect(stdout).toBe('serving\nstopped\n');
    const order = ['msg="Waiting for termination..."', 'level=WARN msg="Termination requested"', 'msg="Role stopped" role=serve', 'msg="Application finished"'].map(text => stderr.indexOf(text));
    expect(order.every(position => position >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(code).toBe(0);
  });

  it.runIf(posix)('takes a signal that is repeated at once for the same request, as one Ctrl-C arrives under npm', async () => {
    const program = start(':twice');
    await program.printed('serving\n');
    program.send('SIGINT');
    // the service sends the process the signal a second time while it stops, and stops when it has arrived
    const { code, signal, stdout } = await program.ended;
    expect([code, signal, stdout]).toEqual([0, null, 'serving\nrepeated\n']);
  });

  it.runIf(posix)('is ended at once by a signal that comes after the repetition interval, also while a service refuses to stop', async () => {
    const program = start(':stubborn');
    await program.printed('serving\n');
    program.send('SIGINT');
    // the launch is shutting down, and will never be done
    await program.printed('stopping\n');
    // The program has handled the first signal. A signal that it gets later than the interval
    // from then on is no repetition; a test that is slow only makes it later still.
    await new Promise(resolve => setTimeout(resolve, SIGNAL_REPETITION_MS + AFTER_THE_INTERVAL_MS));
    program.send('SIGINT');
    const { code, signal, stdout } = await program.ended;
    // the launcher ends the process itself, with the status of a process that SIGINT ended: it does not
    // rely on the default effect of the signal, which the first process of a container does not have
    expect([code, signal, stdout]).toEqual([130, null, 'serving\nstopping\n']);
  });
});
