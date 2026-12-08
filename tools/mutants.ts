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
  { name: 'execution: an asynchronous release that a failure sets off is reported as not awaited', file: `${RUNTIME}/execute.ts`, find: 'const unawaited: ReleaseFailure[] = thrown instanceof CallFailure && thrown.unawaited', replace: 'const unawaited: ReleaseFailure[] = false as boolean' },
  { name: 'execution: closeSync refuses while close() runs', file: `${RUNTIME}/locator.ts`, find: '    if (this.state.closing !== undefined && !this.state.released) {', replace: '    if (false as boolean) {' },
  { name: 'errors: a failure and the failure of its release are reported together', file: `${MODEL}/lifecycle.ts`, find: '    throw withReleaseFailures(error, [releaseError]);', replace: '    throw error;' },
  { name: 'errors: a failure without a string form is still reported', file: `${MODEL}/errors.ts`, find: '  } catch {\n    return Object.prototype.toString.call(cause);\n  }', replace: '  } catch (error) {\n    throw error;\n  }' },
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
  // ---- lifecycles ----
  { name: 'functoid: a mapped resource is released when the mapping fails', file: `${MODEL}/provider.ts`, find: '      } catch (error) {\n        return releaseAndRethrow(acquired.release, error);\n      }', replace: '      } catch (error) {\n        throw error;\n      }' },
  { name: 'lifecycle: a mapped lifecycle releases the original', file: `${MODEL}/lifecycle.ts`, find: '          return { value: fn(acquired.value), release: acquired.release };', replace: '          return { value: fn(acquired.value), release: undefined };' },
  { name: 'lifecycle: a chained lifecycle releases the inner value first', file: `${MODEL}/lifecycle.ts`, find: 'releaseBoth(inner.release, outer.release)', replace: 'releaseBoth(outer.release, inner.release)' },
  { name: 'lifecycle: the outer value is released when the inner acquisition fails', file: `${MODEL}/lifecycle.ts`, find: 'inner.then(combine, error => releaseAndRethrow(outer.release, error))', replace: 'inner.then(combine)' },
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
