import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { type Corpus, parseCorpus } from './conformance.js';

let loaded: Corpus | undefined;

/**
 * The answers of distage-core 1.2.25 that Gore recorded: see tests/conformance/corpus/README.md.
 * The result is shared: do not modify it.
 */
export function loadCorpus(): Corpus {
  if (loaded === undefined) {
    const packed = readFileSync(new URL('../conformance/corpus/distage-1.2.25.txt.gz', import.meta.url));
    loaded = parseCorpus(gunzipSync(packed).toString('utf8'));
  }
  return loaded;
}
