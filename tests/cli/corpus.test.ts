import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  DOC_NAMES,
  EXHAUSTIVE_LENGTH,
  RANDOM_MAX_LENGTH,
  RANDOM_MIN_LENGTH,
  TOKENS,
  canon,
  docSchemas,
  exhaustiveQuestions,
  loadCliCorpus,
} from '../support/cli-corpus.js';
import { makeDocs, parse } from '../../src/cli/index.js';

const ORACLE = 'oracle: io.7mind.izumi:fundamentals-platform_2.13:1.2.25';
const GENERATOR = 'generator: seed 20261207, 34425 command lines (20000 random), 6 help schemas';
const DRIVER_DIGEST_MARK = 'driver sha256: ';
/** Starts the one line that the copy of the driver has and the original has not. */
const DRIVER_ORIGIN_MARK = '// Copied from github.com/7mind/gore';

describe('the command-line parser against the Scala role launcher', () => {
  it('reads the questions that the header of the corpus announces', () => {
    const corpus = loadCliCorpus();
    expect(corpus.header).toContain(ORACLE);
    expect(corpus.header).toContain(GENERATOR);

    const exhaustive = exhaustiveQuestions();
    const questions = corpus.cases.map(recorded => recorded.args);
    expect(questions.slice(0, exhaustive.length)).toEqual(exhaustive);

    const random = questions.slice(exhaustive.length);
    const lengths = new Set(random.map(args => args.length));
    const expectedLengths = new Set<number>();
    for (let length = RANDOM_MIN_LENGTH; length <= RANDOM_MAX_LENGTH; length++) {
      expectedLengths.add(length);
    }
    expect(lengths).toEqual(expectedLengths);
    expect(random.every(args => args.every(arg => TOKENS.includes(arg)))).toBe(true);
    expect({ tokens: TOKENS.length, depth: EXHAUSTIVE_LENGTH, exhaustive: exhaustive.length, random: random.length }).toEqual({
      tokens: 24,
      depth: 3,
      // 1 + 24 + 24^2 + 24^3
      exhaustive: 14425,
      random: 20000,
    });
  });

  it('was recorded by the driver in tests/conformance/oracle', () => {
    const driver = readFileSync(new URL('../conformance/oracle/cli.scala', import.meta.url), 'utf8');
    const lines = driver.split('\n');
    const original = lines.filter(line => !line.startsWith(DRIVER_ORIGIN_MARK));
    expect(lines.length - original.length).toBe(1);
    const digest = createHash('sha256').update(original.join('\n'), 'utf8').digest('hex');
    expect(loadCliCorpus().header).toContain(`${DRIVER_DIGEST_MARK}${digest}`);
  });

  // Replays every recorded command line against the parser.
  //
  // A case agrees when the outcome of `parse`, printed the way the driver prints an upstream
  // answer, equals the recorded line. There is no designed exception: Gore replays the same file
  // without a mismatch, and so must this port.
  it('gives the recorded answer of fundamentals-platform 1.2.25 for every command line', () => {
    const corpus = loadCliCorpus();
    let upstreamAccepts = 0;
    let upstreamRefuses = 0;
    let accepted = 0;
    let refused = 0;
    let withRoles = 0;
    let agree = 0;
    const mismatches: string[] = [];
    for (const recorded of corpus.cases) {
      if (recorded.upstream.startsWith('OK ')) {
        upstreamAccepts++;
      }
      if (recorded.upstream.startsWith('ERR ')) {
        upstreamRefuses++;
      }
      const result = parse(recorded.args);
      if (result.ok) {
        accepted++;
      } else {
        refused++;
      }
      if (result.args.roles.length > 0) {
        withRoles++;
      }
      const got = canon(result);
      if (got === recorded.upstream) {
        agree++;
      } else if (mismatches.length < 5) {
        mismatches.push(`parse(${JSON.stringify(recorded.args)})\n  upstream: ${recorded.upstream}\n  here:     ${got}`);
      }
    }
    expect(mismatches).toEqual([]);
    // the numbers are facts about the corpus; Gore replays the same file to the same counts
    expect({ cases: corpus.cases.length, upstreamAccepts, upstreamRefuses, accepted, refused, withRoles, agree }).toEqual({
      cases: 34425,
      upstreamAccepts: 31496,
      upstreamRefuses: 2929,
      accepted: 31496,
      refused: 2929,
      withRoles: 20071,
      agree: 34425,
    });
  });

  it('renders the recorded help of fundamentals-platform 1.2.25 for every schema, byte for byte', () => {
    const corpus = loadCliCorpus();
    expect([...corpus.docs.keys()]).toEqual([...DOC_NAMES]);
    const schemas = docSchemas();
    let agree = 0;
    for (const name of DOC_NAMES) {
      expect(makeDocs(schemas[name], false), `the help of the schema ${name}`).toBe(corpus.docs.get(name));
      agree++;
    }
    expect({ schemas: corpus.docs.size, agree }).toEqual({ schemas: 6, agree: 6 });
    // the recorded help is what this test takes it for
    expect(corpus.docs.get('launcher')).toContain(
      '  Options:\n  \n    -ll {trace|debug|info|warn|error|critical}, --log-level-root={trace|debug|info|warn|error|critical}\n        root log level\n',
    );
    expect(corpus.docs.get('empty')).toBe('');
  });
});
