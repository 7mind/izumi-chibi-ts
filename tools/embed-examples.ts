/**
 * Rewrites the fenced blocks of the documents that show a file of the examples in full
 * (```ts file=examples/x.ts) with the current content of that file, and the blocks that show
 * what it prints (```text output=examples/x.output.txt) likewise.
 *
 *   npm run docs:embed
 *
 * `tests/docs/examples.test.ts` fails when a document and a file differ.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

const DOCUMENTS = ['README.md', 'docs/roles.md'];
const BLOCK = /^(```(?:ts file|text output)=(\S+)\n)[\s\S]*?^```$/gm;

for (const document of DOCUMENTS) {
  if (!existsSync(document)) {
    continue;
  }
  const before = readFileSync(document, 'utf8');
  const after = before.replace(BLOCK, (_, head: string, file: string) => `${head}${readFileSync(file, 'utf8')}\`\`\``);
  if (after !== before) {
    writeFileSync(document, after);
    console.error(`${document}: updated`);
  }
}
