/**
 * The mutation check: a fixed list of deliberate defects, each a single change of the sources that
 * breaks a behaviour the documents promise. Every one of them must make the tests fail. A mutant
 * that survives means a promise without a test.
 *
 *   npm run mutants                 # all of them
 *   npm run mutants -- weak cycle   # those whose name contains one of the words
 *
 * The list is fixed before the run and is part of the repository: a mutant is added when a
 * behaviour is added, and never removed because it is hard to kill.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';

interface Mutant {
  /** what stops holding */
  readonly name: string;
  readonly file: string;
  /** a text that occurs exactly once in the file */
  readonly find: string;
  readonly replace: string;
}

const SOLVER = 'src/distage/solver';
const MODEL = 'src/distage/model';
const RUNTIME = 'src/distage/runtime';
const ROLES = 'src/roles';

const MUTANTS: readonly Mutant[] = [
  // ---- the selection rule ----
  { name: 'rule: specificity is inclusion of tags, not their number', file: `${SOLVER}/problem.ts`, find: '  for (const x of a) {', replace: '  return true;\n  for (const x of a) {' },
  { name: 'rule: a default does not win while the axis of the alternative is open', file: `${SOLVER}/solve.ts`, find: "    return outcome('bound', def, mutators ?? NO_BINDINGS, NO_BINDINGS, NO_BINDINGS, undetermined);", replace: "    return outcome('bound', def, mutators ?? NO_BINDINGS, NO_BINDINGS, NO_BINDINGS, false);" },
  { name: 'rule: a weak reference is a member only where its key is bound', file: `${SOLVER}/solve.ts`, find: "status[problem.bindings[element]!.weak] === 'bound'", replace: "status[problem.bindings[element]!.weak] !== 'failed'" },
  { name: 'rule: a set is made after the keys of its weak members', file: 'src/distage/planner/compile.ts', find: '        if (binding.weak !== NONE) {\n          add(binding.weak);\n        }', replace: '' },
  { name: 'verify: a weak reference that never is a member is not unused', file: `${SOLVER}/verify.ts`, find: 'this.used[i] === true || binding.weak !== NONE', replace: 'this.used[i] === true' },
  // ---- keys ----
  { name: 'keys: the name is part of the key', file: `${MODEL}/key.ts`, find: 'this.identity === other.identity && this.name === other.name && this.kind === other.kind', replace: 'this.identity === other.identity && this.kind === other.kind' },
  { name: 'keys: the kind is part of the key in a map', file: `${MODEL}/key.ts`, find: 'return key.name === undefined ? key.kind : `${key.kind}:${key.name}`;', replace: "return key.name === undefined ? '' : `:${key.name}`;" },
  // ---- definitions ----
  { name: 'modules: a definition that arrives twice is there once', file: 'src/distage/dsl/module.ts', find: 'Object.freeze(bindings === undefined ? [] : [...new Set(bindings)])', replace: 'Object.freeze(bindings === undefined ? [] : [...bindings])' },
  { name: 'modules: overriding replaces every alternative of a key', file: 'src/distage/dsl/module.ts', find: '!replaced.some(key => key.equals(binding.key))', replace: '!replaced.some(key => key.equals(binding.key) && binding.tags.length === 0)' },
  { name: 'modules: overriding keeps set elements', file: 'src/distage/dsl/module.ts', find: "const replacing = (binding: Binding): boolean => binding.kind === 'make' || binding.kind === 'set';", replace: "const replacing = (binding: Binding): boolean => binding.kind !== 'modify';" },
  { name: 'definitions: a constructor with parameters must be described', file: `${MODEL}/reflection.ts`, find: '    if (cls.length > 0) {', replace: '    if (cls.length > 99) {' },
  { name: 'definitions: a subclass does not inherit a description', file: `${MODEL}/reflection.ts`, find: 'if (parent.length > 0 || (described !== undefined && described.length > 0)) {', replace: 'if (parent.length > 99) {' },
  { name: 'definitions: a function may not declare more parameters than keys', file: `${MODEL}/provider.ts`, find: '  if (fn.length > dependencies.length) {', replace: '  if (fn.length > dependencies.length + 99) {' },
  { name: 'definitions: two axes of one name must agree', file: `${MODEL}/axis.ts`, find: 'first.choices.length !== axis.choices.length || axis.choices.some(choice => !first.choices.includes(choice))', replace: 'false' },
  // ---- planning ----
  { name: 'planning: a modification does not depend on what it modifies', file: 'src/distage/planner/compile.ts', find: "if (binding.kind === 'modify' && dependency.equals(binding.key)) {", replace: 'if (false) {' },
  { name: 'planning: what a parent locator has is available', file: 'src/distage/injector.ts', find: '    return key => parent.has(key);', replace: '    return () => false;' },
  { name: 'planning: the keys of a subcontext fall back to the module around it', file: 'src/distage/planner/compile.ts', find: '        standIn = this.key(sc.parent, key);', replace: '        standIn = NONE;' },
  { name: 'planning: among ready keys, the one defined first comes first', file: 'src/distage/planner/compile.ts', find: 'priority[a] !== priority[b] ? (priority[a] as number) < (priority[b] as number) : a < b', replace: 'priority[a] !== priority[b] ? (priority[a] as number) > (priority[b] as number) : a < b' },
  // ---- execution ----
  { name: 'execution: the synchronous driver refuses a promise', file: `${RUNTIME}/execute.ts`, find: '  if (isPromiseLike(acquired)) {\n    const cause = new DistageError(', replace: '  if (false as boolean && isPromiseLike(acquired)) {\n    const cause = new DistageError(' },
  { name: 'execution: a late arrival in the synchronous driver is released', file: `${RUNTIME}/execute.ts`, find: '        record(execution, late.step, late.call, key, acquired);\n', replace: '' },
  { name: 'execution: nothing is released under a provider that is still running', file: `${RUNTIME}/execute.ts`, find: '        releaseAfter(execution, step.key, thrown.late);\n        throw new ProvisioningError([failure], []);', replace: '        throw new ProvisioningError([failure], releaseAllSync(execution.state));' },
  { name: 'execution: a component with a then method is not awaited', file: `${RUNTIME}/execute.ts`, find: '  execution.state.instances[index] = made.value;', replace: '  execution.state.instances[index] = await made.value;' },
  { name: 'execution: an asynchronous release that a failure sets off is reported as not awaited', file: `${RUNTIME}/execute.ts`, find: 'const unawaited: ReleaseFailure[] = thrownIs(thrown, CallFailure) && thrown.unawaited', replace: 'const unawaited: ReleaseFailure[] = false as boolean' },
  { name: 'execution: closeSync refuses while close() runs', file: `${RUNTIME}/locator.ts`, find: '    if (this.state.closing !== undefined && !this.state.released) {', replace: '    if (false as boolean) {' },
  { name: 'errors: a failure and the failure of its release are reported together', file: `${MODEL}/lifecycle.ts`, find: '    throw withReleaseFailures(error, [releaseError]);', replace: '    throw error;' },
  { name: 'errors: a failure without a string form is still reported', file: `${MODEL}/errors.ts`, find: "    // an object without a usable conversion to a string, such as one without a prototype\n    try {\n      return Object.prototype.toString.call(cause);\n    } catch {\n      return INDESCRIBABLE;\n    }", replace: '    throw new TypeError(\'no string form\');' },
  { name: 'errors: a thrown value that refuses every question is still described', file: `${MODEL}/errors.ts`, find: '    } catch {\n      return INDESCRIBABLE;\n    }', replace: '    } catch (error) {\n      throw error;\n    }' },
  { name: 'errors: asking what a thrown value is does not keep a release from running', file: `${MODEL}/errors.ts`, find: '  try {\n    return value instanceof type;\n  } catch {\n    return false;\n  }', replace: '  return value instanceof type;' },
  { name: 'verify: a binding is unused only when no subcontext selects it', file: 'src/distage/injector.ts', find: 'if (!named.has(binding) && !used.has(definition)) {', replace: 'if (!named.has(binding)) {' },
  { name: 'verify: the candidates of a conflict are not listed as unused', file: 'src/distage/injector.ts', find: 'if (!named.has(binding) && !used.has(definition)) {', replace: 'if (!used.has(definition)) {' },
  { name: 'verify: a defect of a shared module is one issue', file: 'src/distage/injector.ts', find: '      if (known < 0) {', replace: '      if (true as boolean) {' },
  { name: 'definitions: the position is found in a path with parentheses', file: `${MODEL}/origin.ts`, find: "text.slice(open + 2, -1)", replace: "text.slice(text.lastIndexOf(' (') + 2, -1)" },
  { name: 'definitions: a local dependency of a subcontext may not be bound by its module', file: 'src/distage/dsl/module.ts', find: '    if (bound !== undefined) {', replace: '    if (false as boolean) {' },
  { name: 'keys: the empty activation cannot be changed', file: `${MODEL}/axis.ts`, find: 'new Activation(Object.freeze([]))', replace: 'new Activation([])' },
  { name: 'execution: releases run in the reverse order of the plan', file: `${RUNTIME}/locator.ts`, find: 'a.step !== b.step ? b.step - a.step : b.call - a.call', replace: 'a.step !== b.step ? a.step - b.step : a.call - b.call' },
  { name: 'execution: every release runs when one fails', file: `${RUNTIME}/locator.ts`, find: "    } catch (cause) {\n      failures.push({ key, cause });\n    }\n  }\n  state.released = true;\n  return failures;\n}\n\n/** Runs every release in order without waiting", replace: "    } catch (cause) {\n      failures.push({ key, cause });\n      break;\n    }\n  }\n  state.released = true;\n  return failures;\n}\n\n/** Runs every release in order without waiting" },
  { name: 'execution: closing twice releases once', file: `${RUNTIME}/locator.ts`, find: '  const releases = state.releases.splice(0);', replace: '  const releases = state.releases.slice();' },
  { name: 'execution: after a failure nothing new is started', file: `${RUNTIME}/execute.ts`, find: '          if (failures.length === 0) {\n            for (const dependent', replace: '          if (true as boolean) {\n            for (const dependent' },
  { name: 'execution: what is running is awaited before releasing', file: `${RUNTIME}/execute.ts`, find: '    const settle = (): void => {\n      if (running > 0) {\n        return;\n      }', replace: '    const settle = (): void => {\n      if (running > 0 && failures.length === 0) {\n        return;\n      }' },
  { name: 'execution: the release of a resource is recorded', file: `${RUNTIME}/execute.ts`, find: '  if (acquired.release !== undefined) {\n    execution.state.releases.push', replace: '  if (false as boolean && acquired.release !== undefined) {\n    execution.state.releases.push' },
  { name: 'execution: a modification receives the component so far', file: `${RUNTIME}/execute.ts`, find: 'current !== undefined && dependency.equals(binding.key) ? current.value : lookup(execution, dependency)', replace: 'lookup(execution, dependency)' },
  { name: 'execution: a closed locator gives nothing', file: `${RUNTIME}/locator.ts`, find: '    if (this.state.closed) {\n      throw new LocatorError', replace: '    if (false as boolean) {\n      throw new LocatorError' },
  { name: 'execution: run releases after a failure of the function', file: `${RUNTIME}/execute.ts`, find: '  } catch (error) {\n    closeSyncAfter(locator, error);\n    throw error;\n  }', replace: '  } catch (error) {\n    throw error;\n  }' },
  { name: 'execution: the local dependencies of a subcontext must be given', file: `${RUNTIME}/execute.ts`, find: '      if (!preset.has(step.key)) {', replace: '      if (false as boolean) {' },
  { name: 'execution: the components of run are kept while its function is still running', file: `${RUNTIME}/execute.ts`, find: "      .then(() => locator.close())\n      .then(undefined, () => undefined);\n    throw new DistageError('distage: the function returned a promise", replace: "      .then(undefined, () => undefined);\n    locator.closeSync();\n    throw new DistageError('distage: the function returned a promise" },
  { name: 'execution: what a mapping function returns is awaited as await does', file: `${MODEL}/provider.ts`, find: 'Promise.resolve(result).then(mapped, error => releaseAndRethrow(acquired.release, error))', replace: '(result as PromiseLike<unknown>).then(mapped, error => releaseAndRethrow(acquired.release, error)) as PromiseLike<Acquired<unknown>>' },
  { name: 'errors: further failed releases are listed beside the first, not around it', file: `${MODEL}/lifecycle.ts`, find: '  return thrownIs(error, FailureWithReleases)\n    ? new FailureWithReleases(error.errors[0], [...error.errors.slice(1), ...failures])\n    : new FailureWithReleases(error, failures);', replace: '  return new FailureWithReleases(error, failures);' },
  { name: 'calls: an unfinished definition is not taken for a module', file: 'src/distage/dsl/module.ts', find: '  if (value instanceof ModuleDef) {\n    return;\n  }\n  const unfinished', replace: '  if (value instanceof ModuleDef || typeof value === \'object\') {\n    return;\n  }\n  const unfinished' },
  { name: 'calls: run checks its function before anything is constructed', file: 'src/distage/injector.ts', find: "    requireFunction(fn, 'run');\n", replace: '' },
  // ---- lifecycles ----
  { name: 'functoid: a mapped resource is released when the mapping fails', file: `${MODEL}/provider.ts`, find: '      } catch (error) {\n        return releaseAndRethrow(acquired.release, error);\n      }', replace: '      } catch (error) {\n        throw error;\n      }' },
  { name: 'lifecycle: a mapped lifecycle releases the original', file: `${MODEL}/lifecycle.ts`, find: '          return { value: fn(acquired.value), release: acquired.release };', replace: '          return { value: fn(acquired.value), release: undefined };' },
  { name: 'lifecycle: a chained lifecycle releases the inner value first', file: `${MODEL}/lifecycle.ts`, find: 'releaseBoth(inner.release, outer.release)', replace: 'releaseBoth(outer.release, inner.release)' },
  { name: 'lifecycle: the outer value is released when the inner acquisition fails', file: `${MODEL}/lifecycle.ts`, find: 'Promise.resolve(inner).then(combine, error => releaseAndRethrow(outer.release, error))', replace: 'Promise.resolve(inner).then(combine)' },
  // ---- roles ----
  { name: 'roles: nothing is planned or constructed for a command line that is refused', file: `${ROLES}/commandline.ts`, find: '  if (problems.length > 0) {\n    const aboutOptions', replace: '  if (problems.length > 99) {\n    const aboutOptions' },
  { name: 'roles: a required role that the command line names is launched once', file: `${ROLES}/commandline.ts`, find: '    if (!seen.has(role.role)) {', replace: '    if (true as boolean) {' },
  { name: 'roles: an unknown level or format of the log is refused', file: `${ROLES}/commandline.ts`, find: '    if (parsed === undefined) {\n      problems.push(`unknown log', replace: '    if (false as boolean) {\n      problems.push(`unknown log' },
  { name: 'roles: free arguments for a role that takes none are refused', file: `${ROLES}/role.ts`, find: '    freeArgsAllowed: descriptor.freeArgs === true,', replace: '    freeArgsAllowed: true,' },
  { name: 'roles: two choices on one axis are refused', file: `${ROLES}/activation.ts`, find: '  if (conflicts.length > 0) {', replace: '  if (conflicts.length > 99) {' },
  { name: 'roles: two components under one role name are refused', file: `${ROLES}/info.ts`, find: '    } else if (!first.key.equals(binding.key)) {', replace: '    } else if (false as boolean) {' },
  { name: 'roles: the bindings of one role declare it alike', file: `${ROLES}/info.ts`, find: '    } else if (!sameDeclaration(first, declaration)) {', replace: '    } else if (false as boolean) {' },
  { name: 'roles: a choice of -u replaces the default on its axis, and the default holds elsewhere', file: `${ROLES}/launcher.ts`, find: '(this.definition.defaultActivation ?? Activation.empty).with(...accepted.choices)', replace: 'Activation.of(...accepted.choices)' },
  { name: 'roles: a binding of the application replaces the one of the launcher', file: `${ROLES}/launcher.ts`, find: 'withEntries.overriddenBy(this.definition.module)', replace: 'withEntries.append(this.definition.module)' },
  { name: 'roles: the log has the level of the command line', file: `${ROLES}/launcher.ts`, find: 'createLogger({ level: accepted.logLevel,', replace: 'createLogger({ level: \'info\',' },
  { name: 'roles: tasks and services run in the order of the command line', file: `${ROLES}/launcher.ts`, find: 'launch.roles.filter(({ role }) => role.kind === kind)', replace: '[...launch.roles].reverse().filter(({ role }) => role.kind === kind)' },
  { name: 'roles: a role is given the signal of the launch', file: `${ROLES}/role.ts`, find: 'return (component as { readonly start: Start }).start(args, signal);', replace: 'return (component as { readonly start: Start }).start(args, undefined as never);' },
  { name: 'roles: a task that fails ends the launch', file: `${ROLES}/running.ts`, find: '      return { phase: \'task\', role: id, cause };', replace: '      continue;' },
  { name: 'roles: a launch that was asked to end starts no further task', file: `${ROLES}/running.ts`, find: '    if (signal.aborted) {\n      return { phase: \'interrupt\', role: id, cause: signal.reason };', replace: '    if (false as boolean) {\n      return { phase: \'interrupt\', role: id, cause: signal.reason };' },
  { name: 'roles: a launch that was asked to end starts no further service', file: `${ROLES}/running.ts`, find: '    if (signal.aborted) {\n      break;', replace: '    if (false as boolean) {\n      break;' },
  { name: 'roles: services are stopped in the reverse order of their start', file: `${ROLES}/running.ts`, find: '[...running].reverse()', replace: '[...running]' },
  { name: 'roles: every service is stopped when one fails to stop', file: `${ROLES}/running.ts`, find: '      log.error(\'Role failed to stop\', { role: id, error: describeCause(cause) });\n      continue;', replace: '      log.error(\'Role failed to stop\', { role: id, error: describeCause(cause) });\n      break;' },
  { name: 'roles: the services that run are stopped when one fails to start', file: `${ROLES}/launcher.ts`, find: '      await stopServices(running, log, journal.record);', replace: '      await stopServices(failure === undefined ? running : [], log, journal.record);' },
  { name: 'roles: what was acquired is released after a failure too', file: `${ROLES}/launcher.ts`, find: '        await locator.close();', replace: '        if (failures.length === 0) {\n          await locator.close();\n        }' },
  { name: 'roles: a release that fails is a failure of the launch', file: `${ROLES}/launcher.ts`, find: "          journal.record({ phase: 'release', role: undefined, cause });", replace: '' },
  { name: 'roles: a cause given to the shutdown initiator makes the launch fail', file: `${ROLES}/shutdown.ts`, find: '        if (cause !== undefined) {\n          onCause(cause);\n        }', replace: '' },
  { name: 'roles: a cause is a failure from the moment it is given', file: `${ROLES}/launcher.ts`, find: '    // read last: a cause may have been given while the components were released, and the lines above may have failed to be written\n    const failures = journal.failures();', replace: '    const failures = [...journal.failures()].sort((a, b) => Number(a.phase === \'shutdown\') - Number(b.phase === \'shutdown\'));' },
  { name: 'roles: a log that cannot be written does not interrupt the launch', file: `${ROLES}/launcher.ts`, find: "    const logger = guardedLogger(createLogger({ level: accepted.logLevel, clock: settings.clock, write: lineWriter(accepted.logFormat, sink) }), logFailed);", replace: "    const logger = createLogger({ level: accepted.logLevel, clock: settings.clock, write: lineWriter(accepted.logFormat, sink) });" },
  { name: 'roles: a log that cannot be written is a failure of the launch', file: `${ROLES}/launcher.ts`, find: "        journal.record({ phase: 'log', role: undefined, cause });", replace: '' },
  { name: 'roles: the roles of the launcher log through a guard of the logger of the application', file: `${ROLES}/launcher.ts`, find: '.from().func([Logger], logger => guardedLogger(logger, logFailed))', replace: '.from().func([Logger], logger => logger)' },
  { name: 'roles: one component is one role', file: `${ROLES}/info.ts`, find: '    if (sameComponent !== undefined) {', replace: '    if (false as boolean) {' },
  { name: 'roles: every definition of the component of a role declares the role', file: `${ROLES}/info.ts`, find: "    const role = binding.kind === 'make' && binding.marker(roleMarker) === undefined ? ", replace: '    const role = false as boolean ? ' },
  { name: 'roles: the axes of the default activation agree with those of the module', file: `${ROLES}/declared.ts`, find: '    } else if (declaredAxis.choices.length !== axis.choices.length || !axis.choices.every(choice => declaredAxis.choices.includes(choice))) {', replace: '    } else if (false as boolean) {' },
  { name: 'roles: the same choices in another order are the same axis', file: `${ROLES}/declared.ts`, find: '!axis.choices.every(choice => declaredAxis.choices.includes(choice))) {', replace: '!axis.choices.every((choice, i) => declaredAxis.choices[i] === choice)) {' },
  { name: 'roles: the same number of choices is not the same choices', file: `${ROLES}/declared.ts`, find: 'declaredAxis.choices.length !== axis.choices.length || !axis.choices.every(choice => declaredAxis.choices.includes(choice))', replace: 'declaredAxis.choices.length !== axis.choices.length' },
  { name: 'roles: one failure of the log per launch', file: `${ROLES}/launcher.ts`, find: '      if (!logHasFailed) {\n        logHasFailed = true;', replace: '      if (true as boolean) {\n        logHasFailed = true;' },
  { name: 'roles: a rejected promise of the function that receives the log is a failure of the log', file: `${ROLES}/launcher.ts`, find: '        Promise.resolve(written).then(undefined, logFailed);', replace: '        Promise.resolve(written).then(undefined, () => undefined);' },
  { name: 'roles: the arguments that the command line gives a role are read-only', file: `${ROLES}/commandline.ts`, find: 'withRequired(parsed.args.roles.map(frozenRoleArgs), required)', replace: 'withRequired(parsed.args.roles, required)' },
  { name: 'roles: the required roles are kept as a copy that cannot change', file: `${ROLES}/launcher.ts`, find: 'requiredRoles: Object.freeze(definition.requiredRoles.map(frozenRoleArgs))', replace: 'requiredRoles: Object.freeze([...definition.requiredRoles])' },
  { name: 'roles: the advice to try the help is left out of the format where there is no help', file: `${ROLES}/commandline.ts`, find: '[all.find(HELP_ROLE.id) !== undefined ? EXAMPLE : FORMAT_WITHOUT_ADVICE]', replace: '[EXAMPLE]' },
  { name: 'roles: only the first call of the shutdown initiator counts', file: `${ROLES}/shutdown.ts`, find: '        if (requested) {\n          return;\n        }', replace: '' },
  { name: 'roles: a launch leaves no listener on its signal', file: `${ROLES}/launcher.ts`, find: '      signal.removeEventListener(ABORT, onAbort);', replace: '' },
  { name: 'roles: the bundled roles are not among the roles that :all-tasks and :all-roles run', file: `${ROLES}/launcher.ts`, find: '.filter(({ role }) => !role.bundled)', replace: '.filter(() => true)' },
  { name: 'roles: the wiring check verifies the module that a launch plans', file: `${ROLES}/launcher.ts`, find: 'return new Injector().verify(module, selected.roles.map(role => role.key)', replace: 'return new Injector().verify(this.definition.module, selected.roles.map(role => role.key)' },
  { name: 'roles: an excluded combination of several choices forbids them together only', file: `${ROLES}/check.ts`, find: '      combinations.push(Activation.of(...choices.points));', replace: '      combinations.push(...choices.points.map(point => Activation.of(point)));' },
  { name: 'roles: a signal after the repetition interval ends the process', file: `${ROLES}/main.ts`, find: '    host.exit(EXIT_BY_SIGNAL[signal]);\n', replace: '' },
  { name: 'roles: a signal that repeats the first within the interval is ignored', file: `${ROLES}/main.ts`, find: '* MILLISECONDS_PER_SECOND < SIGNAL_REPETITION_MS) {', replace: '* MILLISECONDS_PER_SECOND < 0) {' },
  { name: 'roles: the repetition interval ends', file: `${ROLES}/main.ts`, find: '* MILLISECONDS_PER_SECOND < SIGNAL_REPETITION_MS) {', replace: '* MILLISECONDS_PER_SECOND < Infinity) {' },
  { name: 'roles: the repetition interval is half a second, the bound excluded', file: `${ROLES}/main.ts`, find: '* MILLISECONDS_PER_SECOND < SIGNAL_REPETITION_MS) {', replace: '* MILLISECONDS_PER_SECOND <= SIGNAL_REPETITION_MS) {' },
  { name: 'roles: the repetition interval is measured from the first signal', file: `${ROLES}/main.ts`, find: '      // the same request once more: see SIGNAL_REPETITION_MS\n      return;', replace: '      askedAt = host.uptime();\n      return;' },
  { name: 'roles: the uptime of the process is in seconds', file: `${ROLES}/main.ts`, find: '(host.uptime() - askedAt) * MILLISECONDS_PER_SECOND <', replace: '(host.uptime() - askedAt) <' },
  { name: 'roles: a process without uptime is refused before the launch', file: `${ROLES}/main.ts`, find: "  if (typeof host.uptime !== 'function') {", replace: '  if (false as boolean) {' },
  { name: 'roles: the exit status is 1 after a failure', file: `${ROLES}/main.ts`, find: '    status = EXIT_FAILURE;', replace: '    status = EXIT_SUCCESS;' },
  { name: 'roles: the process exits when what was written has left it', file: `${ROLES}/main.ts`, find: '  await flushed(host.stdout);\n  await flushed(host.stderr);', replace: '' },
  { name: 'roles: the process stays alive while the launch runs', file: `${ROLES}/main.ts`, find: '  const release = keepAlive();', replace: '  const release = (): void => undefined;' },
];

function run(args: readonly string[]): boolean {
  return spawnSync('node_modules/.bin/vitest', ['run', '--bail=1', ...args], { stdio: 'ignore' }).status === 0;
}

function main(words: readonly string[]): number {
  const selected = MUTANTS.filter(mutant => words.length === 0 || words.some(word => mutant.name.includes(word)));
  if (selected.length === 0) {
    console.error(`no mutant has a name with one of [${words.join(', ')}]`);
    return 2;
  }
  // every mutant must apply before anything is run: a list that no longer matches the sources is a defect of the list
  let stale = 0;
  for (const mutant of selected) {
    const occurrences = readFileSync(mutant.file, 'utf8').split(mutant.find).length - 1;
    if (occurrences !== 1) {
      console.error(`${mutant.name}: the text to change occurs ${occurrences} times in ${mutant.file}, expected once`);
      stale++;
    }
  }
  if (stale > 0) {
    return 2;
  }
  console.error('the unchanged sources ...');
  if (!run([])) {
    console.error('the tests fail on the unchanged sources: nothing can be concluded');
    return 2;
  }
  const survivors: string[] = [];
  for (const [i, mutant] of selected.entries()) {
    const original = readFileSync(mutant.file, 'utf8');
    writeFileSync(mutant.file, original.replace(mutant.find, mutant.replace));
    let killed: boolean;
    try {
      killed = !run([]);
    } finally {
      writeFileSync(mutant.file, original);
    }
    console.error(`${String(i + 1).padStart(2)}/${selected.length} ${killed ? 'killed  ' : 'SURVIVED'} ${mutant.name}`);
    if (!killed) {
      survivors.push(mutant.name);
    }
  }
  console.error(survivors.length === 0 ? `all ${selected.length} mutants were killed` : `${survivors.length} of ${selected.length} mutants survived:\n${survivors.map(name => `  ${name}`).join('\n')}`);
  return survivors.length === 0 ? 0 : 1;
}

process.exitCode = main(process.argv.slice(2));
