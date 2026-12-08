/**
 * Records a conformance corpus: generates random models, has the Scala driver plan each of them
 * under every partial activation with the released upstream artifact, and stores the questions and
 * the answers. Ordinary tests only replay the result.
 *
 * It needs `scala-cli` on PATH and, on first use, the network:
 *
 *   nix develop .#record -c npm run record
 *
 * The corpus that Gore recorded (tests/conformance/corpus/distage-1.2.25.txt.gz) has no set
 * elements that are references. This tool records the corpus that has them.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { activationsOf, generateModel, parseCorpus, protocolOf } from '../tests/support/conformance.js';
import { Random } from '../tests/support/random.js';

const ORACLE = 'io.7mind.izumi:distage-core_2.13:1.2.25';
const DRIVER = 'tests/conformance/oracle/oracle.scala';

interface Options {
  readonly out: string;
  readonly models: number;
  readonly seed: number;
}

function parseOptions(args: readonly string[]): Options {
  let out = 'tests/conformance/corpus/distage-1.2.25-references.txt.gz';
  let models = 3000;
  let seed = 20261208;
  for (let i = 0; i < args.length; i += 2) {
    const value = args[i + 1];
    if (value === undefined) {
      throw new Error(`the option ${args[i]} needs a value`);
    }
    switch (args[i]) {
      case '--out':
        out = value;
        break;
      case '--models':
        models = Number(value);
        break;
      case '--seed':
        seed = Number(value);
        break;
      default:
        throw new Error(`unknown option ${args[i]}; known: --out FILE, --models N, --seed N`);
    }
  }
  if (!Number.isInteger(models) || models < 1 || !Number.isInteger(seed)) {
    throw new Error('--models and --seed take integers');
  }
  return { out, models, seed };
}

function record(options: Options): void {
  const driver = readFileSync(DRIVER, 'utf8');
  if (!driver.includes(`//> using dep ${ORACLE.replace('_2.13:', ':').replace('izumi:', 'izumi::')}`)) {
    throw new Error(`${DRIVER} does not depend on ${ORACLE}`);
  }
  const random = new Random(options.seed);
  const input: string[] = [];
  let pairs = 0;
  for (let i = 0; i < options.models; i++) {
    // a quarter of the models is larger; the number of partial activations grows fast with axes
    const large = i % 4 === 3;
    const model = generateModel(random, `m${i}`, {
      sets: true,
      mutators: i % 3 === 2,
      references: true,
      maxKeys: large ? 10 : 6,
      maxAxes: large ? 4 : 3,
    });
    const activations = activationsOf(model, true);
    pairs += activations.length;
    input.push(protocolOf(model, activations));
  }
  const inputText = input.join('\n') + '\n';

  const dir = mkdtempSync(join(tmpdir(), 'chibi-oracle-'));
  let answers: string;
  try {
    writeFileSync(join(dir, 'oracle.scala'), driver);
    writeFileSync(join(dir, 'in.txt'), inputText);
    execFileSync('scala-cli', ['run', 'oracle.scala', '--server=false', '--', 'in.txt', 'out.txt'], { cwd: dir, stdio: ['ignore', 'inherit', 'inherit'] });
    answers = readFileSync(join(dir, 'out.txt'), 'utf8');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  const answered = answers.split('\n').filter(line => line !== '').length;
  if (answered !== pairs) {
    throw new Error(`the oracle gave ${answered} answers to ${pairs} questions`);
  }
  if (answers.includes(' THROW ')) {
    throw new Error('the oracle threw on some question');
  }

  const text = [
    '# distage conformance corpus: set elements that are references, weak and not',
    `# oracle: ${ORACLE}`,
    `# driver sha256: ${createHash('sha256').update(driver).digest('hex')}`,
    `# generator: seed ${options.seed}, ${options.models} models, ${pairs} (model, activation) pairs`,
    `# recorded: ${new Date().toISOString().slice(0, 10)}`,
    '== INPUT',
    inputText + '== OUTPUT',
    answers,
  ].join('\n');

  // the parser is the reader of record: do not store what it cannot read back
  const corpus = parseCorpus(text);
  if (corpus.cases.length !== pairs) {
    throw new Error(`the recorded corpus has ${corpus.cases.length} cases, expected ${pairs}`);
  }
  const packed = gzipSync(text, { level: 9 });
  writeFileSync(options.out, packed);
  console.error(`recorded ${pairs} cases of ${options.models} models into ${options.out} (${packed.length} bytes)`);
}

record(parseOptions(process.argv.slice(2)));
