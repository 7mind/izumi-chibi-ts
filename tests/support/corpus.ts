import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { type Corpus, parseCorpus } from './conformance.js';

const loaded = new Map<string, Corpus>();

function load(file: string): Corpus {
  let corpus = loaded.get(file);
  if (corpus === undefined) {
    const packed = readFileSync(new URL(`../conformance/corpus/${file}`, import.meta.url));
    corpus = parseCorpus(gunzipSync(packed).toString('utf8'));
    loaded.set(file, corpus);
  }
  return corpus;
}

/**
 * The answers of distage-core 1.2.25 that Gore recorded: see tests/conformance/corpus/README.md.
 * The result is shared: do not modify it.
 */
export function loadCorpus(): Corpus {
  return load('distage-1.2.25.txt.gz');
}

/** The answers of distage-core 1.2.25 for modules whose sets have references, weak and not. */
export function loadReferencesCorpus(): Corpus {
  return load('distage-1.2.25-references.txt.gz');
}
