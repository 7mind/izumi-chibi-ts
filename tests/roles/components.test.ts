import { describe, expect, it } from 'vitest';
import { EMPTY_ARGS, ParserDef, findValue } from '../../src/cli/index.js';
import { Axis, DIKey } from '../../src/distage/index.js';
import { ActivationInfo, AppInfo, Logger, Output, ParserSchema, RoleAppArgs, RoleBinding, RolesInfo, ShutdownInitiator, makeTask } from '../../src/roles/index.js';
import { Fixture, Task, descriptor, launched } from '../support/roles.js';

const Repo = Axis.of('repo', ['prod', 'dummy']);

// Upstream RoleAppTest "roles do have access to selected components from MainAppModule", after TestLauncherComponents of Gore.
describe('the launcher provides', () => {
  const global = new ParserDef();
  const tenant = global.arg('tenant', 't', 'the tenant to serve', '<name>');

  interface Seen {
    readonly args: RoleAppArgs;
    readonly info: RolesInfo;
    readonly activation: ActivationInfo;
    readonly app: AppInfo;
    readonly out: Output;
    readonly shutdown: ShutdownInitiator;
    readonly logger: Logger;
    readonly schema: ParserSchema;
  }

  async function inspect(options?: { readonly colors: boolean }): Promise<{ readonly seen: Seen; readonly output: string }> {
    const seen: Seen[] = [];
    const fixture = new Fixture().service('svc');
    fixture.with(module =>
      makeTask(module, Task, descriptor('inspect'))
        .from().func([RoleAppArgs, RolesInfo, ActivationInfo, AppInfo, Output, ShutdownInitiator, Logger, ParserSchema], (args, info, activation, app, out, shutdown, logger, schema) => {
          seen.push({ args, info, activation, app, out, shutdown, logger, schema });
          return new Task('inspect', fixture.journal, () => {
            out.write('printed by ');
            out.line('the role');
          });
        })
        .make(Number).tagged(Repo, 'prod').from().value(1));
    const app = fixture.app({ name: 'shop', version: '7', options: global, requiredRoles: [{ role: 'svc', roleParameters: EMPTY_ARGS }] });
    const { output } = await launched(app, ['--tenant=acme', ':inspect', 'a', '-f'], options);
    expect(seen).toHaveLength(1);
    return { seen: seen[0]!, output };
  }

  it('the parsed command line, with the options of the application and with the required roles', async () => {
    const { seen } = await inspect();
    expect(findValue(seen.args.globalParameters, tenant)?.value).toBe('acme');
    expect(seen.args.roles.map(role => [role.role, role.roleParameters.freeArgs, role.roleParameters.flags])).toEqual([['inspect', ['a'], [{ name: 'f' }]], ['svc', [], []]]);
    expect([Object.isFrozen(seen.args), Object.isFrozen(seen.args.roles)]).toEqual([true, true]);
  });

  it('the roles of the application and those of the launch', async () => {
    const { seen } = await inspect();
    const ids = (info: RolesInfo['available']): string[] => info.map(role => `${role.id}:${role.kind}:${role.key}:${role.bundled}`);
    expect(ids(seen.info.available)).toEqual(['inspect:task:Task:false', 'svc:service:Service@svc:false']);
    expect(ids(seen.info.required)).toEqual(['inspect:task:Task:false', 'svc:service:Service@svc:false']);
    expect(seen.info.find('svc')).toBe(seen.info.available[1]);
    expect(seen.info.find('absent')).toBeUndefined();
    expect(seen.info.available[0]!.descriptor).toEqual(descriptor('inspect'));
    expect(String(seen.info)).toMatch(/^\[\+\] inspect, task Task \(at .*components\.test\.ts:\d+:\d+\)\n\[\+\] svc, service Service@svc \(at .*support\/roles\.ts:\d+:\d+\)$/);
    expect([Object.isFrozen(seen.info), Object.isFrozen(seen.info.available), Object.isFrozen(seen.info.available[0])]).toEqual([true, true, true]);
  });

  it('the roles as lines of a list, also where the engine cannot tell the position of a binding', () => {
    const role = new RoleBinding({ id: 'seed' }, 'task', DIKey.of(Task).named('seed'), undefined, false);
    expect(String(role)).toBe('seed, task Task@seed (at unknown position)');
    expect(String(new RolesInfo([role], []))).toBe('[ ] seed, task Task@seed (at unknown position)');
    expect(String(new RolesInfo([role], [role]))).toBe('[+] seed, task Task@seed (at unknown position)');
    expect(String(new RolesInfo([], []))).toBe('');
  });

  it('the axes, the name and the version of the application', async () => {
    const { seen } = await inspect();
    expect(seen.activation.axes).toEqual([Repo]);
    expect(String(seen.activation)).toBe('repo:(prod|dummy)');
    expect(seen.app).toEqual({ name: 'shop', version: '7' });
    expect([Object.isFrozen(seen.activation), Object.isFrozen(seen.activation.axes), Object.isFrozen(seen.app)]).toEqual([true, true, true]);
  });

  it('the output of the roles, with what the launch says about colours', async () => {
    const plain = await inspect();
    expect(plain.output).toBe('printed by the role\n');
    expect(plain.seen.out.colors).toBe(false);
    expect((await inspect({ colors: true })).seen.out.colors).toBe(true);
  });

  it('the shutdown initiator, the logger and the description of the command line', async () => {
    const { seen } = await inspect();
    expect(typeof seen.shutdown.initiate).toBe('function');
    expect(seen.logger.enabled('info')).toBe(true);
    expect(seen.schema.descriptors.map(role => role.id)).toEqual(['inspect', 'svc']);
    expect(seen.schema.globalArgsSchema.parser.enumerate().map(String)).toEqual(['-ll, --log-level-root', '-lf, --log-format', '-u, --use', '-t, --tenant']);
  });

  it('nothing that the application binds itself: its binding replaces the one of the launcher', async () => {
    const printed: string[] = [];
    const own: Output = { write: text => printed.push(`write ${text}`), line: text => printed.push(`line ${text}`), colors: true };
    const fixture = new Fixture();
    fixture.with(module =>
      makeTask(module, Task, descriptor('print')).from().func([Output, AppInfo], (out, app) => new Task('print', fixture.journal, () => out.line(app.name)))
        .make(Output).from().value(own)
        .make(AppInfo).from().func([], () => new AppInfo('renamed', '0')));
    const { output } = await launched(fixture.app({ name: 'shop' }), [':print']);
    expect(printed).toEqual(['line renamed']);
    expect(output).toBe('');
  });

  it('nothing to a launch that needs none of it: the plan has what the roles need and no more', async () => {
    const fixture = new Fixture().task('t');
    const { log } = await launched(fixture.app(), ['-ll', 'debug', ':t']);
    expect(log).toContain('msg="Planning finished" activation={} steps=1\n');
  });
});
