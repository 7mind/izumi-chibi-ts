import { describe, expect, it } from 'vitest';
import { Activation, Axis, ModuleDef, PlanningError } from '../../src/distage/index.js';
import { CommandLineError, RoleApp, makeTask } from '../../src/roles/index.js';
import { Fixture, Journal, Task, failed, launched, str } from '../support/roles.js';

const Repo = Axis.of('repo', ['prod', 'dummy']);
const World = Axis.of('world', ['real', 'mock']);

/** A task that shows which repository and which world it was given, and one that needs neither. */
function activationApp(journal: Journal): RoleApp {
  const components = new ModuleDef()
    .make(String).named('repo').tagged(Repo, 'prod').from().value('postgres')
    .make(String).named('repo').tagged(Repo, 'dummy').from().value('memory')
    .make(String).named('world').tagged(World, 'real').from().value('internet')
    .make(String).named('world').tagged(World, 'mock').from().value('fake');
  const show = makeTask(components, Task, { id: 'show' }).from().func([str('repo'), str('world')], (repo, world) =>
    new Task('show', journal, () => {
      journal.add(`${repo}+${world}`);
    }));
  return new RoleApp({ module: makeTask(show, Task, { id: 'plain' }).named('plain').from().value(new Task('plain', journal)) });
}

// Upstream RoleAppTest "override config activations from command-line", after TestActivation of Gore.
describe('the activation of a launch', () => {
  it('has the choices of the command line', async () => {
    const journal = new Journal();
    await launched(activationApp(journal), ['-u', 'repo:dummy', '--use=world:mock', ':show']);
    expect(journal.events).toEqual(['task show()', 'memory+fake']);
  });

  it('has the defaults of the application, each replaced by a choice of the command line on its axis', async () => {
    const journal = new Journal();
    const app = activationApp(journal).with({ defaultActivation: Activation.of(Repo.is('prod'), World.is('real')) });
    await launched(app, [':show']);
    await launched(app, ['-u', 'world:mock', ':show']);
    await launched(app, ['-u', 'repo:dummy', '-u', 'repo:dummy', ':show']); // the same choice twice is one choice
    expect(journal.events).toEqual(['task show()', 'postgres+internet', 'task show()', 'postgres+fake', 'task show()', 'memory+internet']);
  });

  // After TestActivationMistakes of Gore.
  const mistakes: readonly (readonly [string, readonly string[], string])[] = [
    ['without a colon', ['-u', 'repo', ':show'], 'invalid axis choice "repo": the syntax is axisName:axisChoice, as in repo:prod'],
    ['without a choice', ['-u', 'repo:', ':show'], 'invalid axis choice "repo:": the syntax is axisName:axisChoice, as in repo:prod'],
    ['without an axis: the text starts a role', ['-u', ':prod', ':show'], 'the arguments before the first role: the option -u, --use needs a value'],
    ['on an axis that the application does not have', ['-u', 'mode:test', ':show'], 'unknown axis "mode"; the application has repo:(prod|dummy) world:(real|mock)'],
    ['that the axis does not have', ['-u', 'repo:staging', ':show'], 'unknown choice "staging" of the axis "repo" (choices: prod, dummy)'],
    ['that contradicts another one on its axis', ['-u', 'repo:prod', '-u', 'world:mock', '-u', 'repo:dummy', ':show'], 'conflicting choices, one choice can be activated on each axis: repo: prod, dummy'],
  ];

  it.each(mistakes)('is refused with a choice %s', async (_name, args, problem) => {
    const journal = new Journal();
    const { error } = await failed(activationApp(journal), args);
    expect(error).toBeInstanceOf(CommandLineError);
    expect((error as CommandLineError).problems).toContain(problem);
    expect(journal.events).toEqual([]);
  });

  it('is refused with every mistake of its choices at once', async () => {
    const { error } = await failed(activationApp(new Journal()), ['-u', 'repo', '-u', 'mode:test', '-u', 'repo:staging', '-u', 'world:real', '-u', 'world:mock', '-u', 'repo:prod', '-u', 'repo:dummy', ':show']);
    expect((error as CommandLineError).problems).toEqual([
      'invalid axis choice "repo": the syntax is axisName:axisChoice, as in repo:prod',
      'unknown axis "mode"; the application has repo:(prod|dummy) world:(real|mock)',
      'unknown choice "staging" of the axis "repo" (choices: prod, dummy)',
      'conflicting choices, one choice can be activated on each axis: world: real, mock; repo: prod, dummy',
    ]);
  });

  it('is refused with a choice when the application has no axes', async () => {
    const fixture = new Fixture().task('t');
    const { error } = await failed(fixture.app(), ['-u', 'repo:prod', ':t']);
    expect(error.message).toBe('unknown axis "repo": the application has no axes');
  });

  it('may leave an axis open: planning decides whether that matters, and the log says what is open', async () => {
    const journal = new Journal();
    const app = activationApp(journal);
    const undecided = await failed(app, ['-u', 'repo:prod', ':show']);
    expect(undecided.error).toBeInstanceOf(PlanningError);
    expect(undecided.error.message).toContain('conflicting bindings: String@world');
    expect(journal.events).toEqual([]);

    // a role that does not depend on the open axis runs
    const open = await launched(app, ['-u', 'repo:prod', ':plain']);
    expect(open.log).toContain('level=WARN msg="Some axes have no choice, neither on the command line nor by default" axes=world:(real|mock)\n');
    expect(journal.events).toEqual(['task plain()']);
    const complete = await launched(app, ['-u', 'repo:prod', '-u', 'world:real', ':plain']);
    expect(complete.log).not.toContain('Some axes have no choice');
    expect(complete.log).toContain('msg="Planning finished" activation="{repo:prod, world:real}" steps=1\n');
  });
});
