import { describe, expect, it } from 'vitest';
import { type Corpus, type Model, type Translation, activationString, protocolOf, solverActivation, translate, upstreamModuleWideFailure } from '../support/conformance.js';
import { loadCorpus, loadReferencesCorpus } from '../support/corpus.js';
import { type PublicModel, planPublicly, publicModel } from '../support/public.js';

/**
 * Replays a corpus through the public API: every model becomes a ModuleDef, every question a call
 * of Injector.plan, and the plan is printed as the oracle prints an upstream plan. This checks the
 * translation of modules into problems of the solver and of solutions into plans.
 */
function replay(corpus: Corpus): { agree: number; moduleWide: number; mismatches: string[] } {
  const models = new Map<Model, { translation: Translation; publicly: PublicModel }>();
  let agree = 0;
  let moduleWide = 0;
  const mismatches: string[] = [];
  for (const recorded of corpus.cases) {
    let model = models.get(recorded.model);
    if (model === undefined) {
      model = { translation: translate(recorded.model), publicly: publicModel(recorded.model) };
      models.set(recorded.model, model);
    }
    const got = planPublicly(model.publicly, recorded.activation);
    if (got === recorded.upstream) {
      agree++;
    } else if (recorded.upstream === 'ERR' && upstreamModuleWideFailure(recorded.model, model.translation, solverActivation(model.translation, recorded.activation))) {
      moduleWide++;
    } else if (mismatches.length < 5) {
      mismatches.push(`model ${recorded.model.id} under {${activationString(recorded.activation)}}\n  upstream: ${recorded.upstream}\n  here:     ${got}\n${protocolOf(recorded.model)}`);
    }
  }
  return { agree, moduleWide, mismatches };
}

describe('the public API against Scala distage', () => {
  it('plans the 56,459 recorded cases as distage-core 1.2.25 does', { timeout: 120_000 }, () => {
    expect(replay(loadCorpus())).toEqual({ agree: 52885, moduleWide: 3574, mismatches: [] });
  });

  it('plans the 51,535 recorded cases with references in sets as distage-core 1.2.25 does', { timeout: 120_000 }, () => {
    expect(replay(loadReferencesCorpus())).toEqual({ agree: 46343, moduleWide: 5192, mismatches: [] });
  });
});
