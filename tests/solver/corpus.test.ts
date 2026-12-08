import { describe, expect, it } from 'vitest';
import {
  type Model,
  type Translation,
  activationString,
  protocolOf,
  solverActivation,
  translate,
  upstreamModuleWideFailure,
  upstreamView,
} from '../support/conformance.js';
import { loadCorpus } from '../support/corpus.js';
import { isComplete } from '../../src/distage/solver/problem.js';
import { solve } from '../../src/distage/solver/solve.js';

describe('the solver against Scala distage', () => {
  // Replays every recorded question against the solver.
  //
  // A case agrees when the solver's answer, printed the way the oracle prints an upstream plan,
  // equals the recorded line. The one designed exception is counted separately and must be the
  // only kind of difference: upstream refuses a module that has a set element or a mutator on an
  // unset axis anywhere, this port only when the key is reached.
  it('gives the recorded answer of distage-core 1.2.25 in every case', () => {
    const corpus = loadCorpus();
    expect(corpus.header).toContain('oracle: io.7mind.izumi:distage-core_2.13:1.2.25');
    const translations = new Map<Model, Translation>();
    let agree = 0;
    let moduleWide = 0;
    let partial = 0;
    let upstreamRefuses = 0;
    const mismatches: string[] = [];
    for (const recorded of corpus.cases) {
      let translation = translations.get(recorded.model);
      if (translation === undefined) {
        translation = translate(recorded.model);
        translations.set(recorded.model, translation);
      }
      const activation = solverActivation(translation, recorded.activation);
      if (!isComplete(activation)) {
        partial++;
      }
      if (recorded.upstream === 'ERR') {
        upstreamRefuses++;
      }
      const got = upstreamView(recorded.model, translation, solve(translation.indexed, activation));
      if (got === recorded.upstream) {
        agree++;
      } else if (recorded.upstream === 'ERR' && upstreamModuleWideFailure(recorded.model, translation, activation)) {
        moduleWide++;
      } else if (mismatches.length < 5) {
        mismatches.push(
          `model ${recorded.model.id} under {${activationString(recorded.activation)}}\n  upstream: ${recorded.upstream}\n  here:     ${got}\n${protocolOf(recorded.model)}`,
        );
      }
    }
    expect(mismatches).toEqual([]);
    // the numbers are facts about the corpus and the rule; Gore replays the same file to the same counts
    expect({ models: corpus.models.length, cases: corpus.cases.length, partial, upstreamRefuses, agree, moduleWide }).toEqual({
      models: 4000,
      cases: 56459,
      partial: 39184,
      upstreamRefuses: 26160,
      agree: 52885,
      moduleWide: 3574,
    });
  });
});
