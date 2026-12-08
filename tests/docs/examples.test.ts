import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../..', import.meta.url));
const examples = readdirSync(join(root, 'examples')).filter(name => name.endsWith('.ts')).sort();

/**
 * The fenced blocks of a Markdown file that show a file in full: a program
 * (```ts file=examples/x.ts) or what it prints (```text output=examples/x.output.txt).
 */
function programs(markdown: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const match of markdown.matchAll(/^```(?:ts file|text output)=(\S+)\n([\s\S]*?)^```$/gm)) {
    out.set(match[1] as string, match[2] as string);
  }
  return out;
}

describe('the examples', () => {
  // The examples import the package by its name, as a user does. They are compiled against the
  // built package into build/examples, where the name still resolves to this package, and run by
  // node; what they print is compared with the recorded output.
  it('compile against the built package and print what is recorded', { timeout: 180_000 }, () => {
    expect(examples.length).toBeGreaterThan(0);
    const tsc = join(root, 'node_modules/.bin/tsc');
    const out = join(root, 'build/examples');
    execFileSync(tsc, ['-p', join(root, 'tsconfig.build.json')], { cwd: root, stdio: 'pipe' });
    rmSync(out, { recursive: true, force: true });
    execFileSync(tsc, ['-p', join(root, 'examples'), '--outDir', out], { cwd: root, stdio: 'pipe' });
    for (const example of examples) {
      const name = example.slice(0, -'.ts'.length);
      const printed = execFileSync(process.execPath, [join(out, `${name}.js`)], { cwd: root, encoding: 'utf8' });
      const recorded = readFileSync(join(root, 'examples', `${name}.output.txt`), 'utf8');
      expect({ example, printed: printed.replace(/\(at [^)]*\)/g, '(at …)') }).toEqual({ example, printed: recorded });
    }
  });
});

describe('the documents', () => {
  // A program that a document shows in full is a file of the examples, character for character.
  it.each(['README.md', 'docs/roles.md'])('show the examples as they are: %s', document => {
    let markdown: string;
    try {
      markdown = readFileSync(join(root, document), 'utf8');
    } catch {
      return; // the document does not exist (yet)
    }
    for (const [file, shown] of programs(markdown)) {
      expect({ file, shown }).toEqual({ file, shown: readFileSync(join(root, file), 'utf8') });
    }
  });

  it('has the quick start in the README', () => {
    expect(programs(readFileSync(join(root, 'README.md'), 'utf8')).has('examples/quickstart.ts')).toBe(true);
  });
});
