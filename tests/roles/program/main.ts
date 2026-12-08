/**
 * A role application as a program. `tests/roles/process.test.ts` compiles it with tsc and runs it
 * with node, to see what `runMain` does with a real process: its command line, its signals, its
 * streams and its exit status.
 *
 *   :echo <args>    a task that prints its arguments
 *   :flood <n>      a task that prints n lines
 *   :fail           a task that fails
 *   :serve          a service that says when it runs and when it has stopped
 *   :stubborn       a service whose stop function never returns
 *   :twice          a service whose stop function sends the process SIGINT once more, as a parent
 *                   such as npm passes a Ctrl-C on, and returns when that signal has arrived
 *
 * None of the roles holds a timer, a socket or anything else that keeps a process of Node alive.
 */
import process from 'node:process';
import type { EntrypointArgs } from '../../../src/cli/index.js';
import { ModuleDef } from '../../../src/distage/index.js';
import { Output, RoleApp, type RoleService, type RoleTask, type StopService, makeService, makeTask, runMain } from '../../../src/roles/index.js';

/** The exit status of a program whose test went away. */
const ORPHANED = 70;

// The test holds the standard input of the program open. When it ends, the test is gone, and a
// service that waits for a signal would wait for ever. The watch does not keep the process alive.
process.stdin.on('end', () => process.exit(ORPHANED)).resume().unref();

class Echo implements RoleTask {
  constructor(private readonly out: Output) {}

  start(args: EntrypointArgs): void {
    this.out.line(args.freeArgs.join(' '));
  }
}

class Flood implements RoleTask {
  constructor(private readonly out: Output) {}

  start(args: EntrypointArgs): void {
    for (let line = 0; line < Number(args.freeArgs[0]); line++) {
      this.out.line(`line ${line} of the flood`);
    }
  }
}

class Fail implements RoleTask {
  start(): never {
    throw new Error('this task always fails');
  }
}

class Serve implements RoleService {
  constructor(private readonly out: Output) {}

  start(): StopService {
    this.out.line('serving');
    return () => this.out.line('stopped');
  }
}

class Stubborn implements RoleService {
  constructor(private readonly out: Output) {}

  start(): StopService {
    this.out.line('serving');
    return () => {
      this.out.line('stopping');
      // the launch never ends; nothing of this program keeps the process alive
      return new Promise<void>(() => undefined);
    };
  }
}

class Twice implements RoleService {
  constructor(private readonly out: Output) {}

  start(): StopService {
    this.out.line('serving');
    return () => new Promise<void>(resolve => {
      // the listener of runMain is older and is called first
      process.once('SIGINT', () => {
        this.out.line('repeated');
        resolve();
      });
      process.kill(process.pid, 'SIGINT');
    });
  }
}

const roles: readonly ((module: ModuleDef) => ModuleDef)[] = [
  module => makeTask(module, Echo, { id: 'echo', freeArgs: true }).from().type(Echo, [Output]),
  module => makeTask(module, Flood, { id: 'flood', freeArgs: true }).from().type(Flood, [Output]),
  module => makeTask(module, Fail, { id: 'fail' }).from().type(Fail),
  module => makeService(module, Serve, { id: 'serve' }).from().type(Serve, [Output]),
  module => makeService(module, Stubborn, { id: 'stubborn' }).from().type(Stubborn, [Output]),
  module => makeService(module, Twice, { id: 'twice' }).from().type(Twice, [Output]),
];

await runMain(new RoleApp({ name: 'program', version: '1', module: roles.reduce((module, add) => add(module), new ModuleDef()) }));
