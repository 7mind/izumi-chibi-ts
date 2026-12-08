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
import { type Corpus } from '../support/conformance.js';
import { loadCorpus, loadReferencesCorpus } from '../support/corpus.js';
import { isComplete } from '../../src/distage/solver/problem.js';
import { solve } from '../../src/distage/solver/solve.js';

interface Replay {
  readonly models: number;
  readonly cases: number;
  readonly partial: number;
  readonly upstreamRefuses: number;
  readonly agree: number;
  readonly moduleWide: number;
  readonly mismatches: string[];
}

/**
 * Replays every recorded question against the solver. A case agrees when the solver's answer,
 * printed the way the oracle prints an upstream plan, equals the recorded line. The one designed
 * exception is counted separately and must be the only kind of difference: upstream refuses a
 * module that has a set element or a mutator on an unset axis anywhere, this port only when the
 * key is reached.
 */
function replay(corpus: Corpus): Replay {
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
  return { models: corpus.models.length, cases: corpus.cases.length, partial, upstreamRefuses, agree, moduleWide, mismatches };
}

describe('the solver against Scala distage', () => {
  // the numbers are facts about the corpus and the rule; Gore replays the same file to the same counts
  it('gives the recorded answer of distage-core 1.2.25 in every case', () => {
    const corpus = loadCorpus();
    expect(corpus.header).toContain('oracle: io.7mind.izumi:distage-core_2.13:1.2.25');
    expect(replay(corpus)).toEqual({ models: 4000, cases: 56459, partial: 39184, upstreamRefuses: 26160, agree: 52885, moduleWide: 3574, mismatches: [] });
  });

  // recorded for this port: sets whose elements are references to other keys, weak and not
  it('gives the recorded answer for references in sets, weak and not', () => {
    const corpus = loadReferencesCorpus();
    expect(corpus.header).toContain('oracle: io.7mind.izumi:distage-core_2.13:1.2.25');
    expect(replay(corpus)).toEqual({ models: 3000, cases: 51535, partial: 35128, upstreamRefuses: 30238, agree: 46343, moduleWide: 5192, mismatches: [] });
  });
});
