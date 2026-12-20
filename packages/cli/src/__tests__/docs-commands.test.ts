// Every `hola <command>` the operator docs tell someone to run must exist
// (spec 016, SC-001). Catches drift like #615, where OPERATIONS.md told
// operators to run `hola refresh` before that command existed.

import { readFileSync } from 'fs';
import { join } from 'path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..', '..', '..', '..');
const DOCS = ['docs/GETTING_STARTED.md', 'docs/OPERATIONS.md'];

function registeredCommands(): Set<string> {
  const src = readFileSync(join(__dirname, '..', 'index.ts'), 'utf8');
  const names = new Set<string>();
  for (const m of src.matchAll(/\.command\(\s*'([^']+)'/g)) names.add(m[1].split(/\s+/)[0]);
  return names;
}

/** `hola <word>` from fenced blocks (line starts) and inline code spans. */
export function documentedCommands(markdown: string): string[] {
  const found: string[] = [];
  let inFence = false;
  for (const line of markdown.split('\n')) {
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) {
      const m = /^\s*(?:\$\s+)?hola\s+([a-z][a-z-]*)/.exec(line);
      if (m) found.push(m[1]);
      continue;
    }
    for (const span of line.matchAll(/`hola\s+([a-z][a-z-]*)[^`]*`/g)) found.push(span[1]);
  }
  return found;
}

describe('documented hola commands exist (SC-001)', () => {
  const known = registeredCommands();

  it('finds the registered commands', () => {
    for (const c of ['install', 'logs', 'start', 'stop', 'restart', 'uninstall', 'bootstrap'])
      expect(known.has(c), c).toBe(true);
  });

  for (const doc of DOCS) {
    it(`${doc} only names commands the CLI has`, () => {
      const cmds = documentedCommands(readFileSync(join(ROOT, doc), 'utf8'));
      expect(cmds.length).toBeGreaterThan(0);
      const missing = [...new Set(cmds.filter((c) => !known.has(c)))];
      expect(missing, `${doc} documents commands that do not exist`).toEqual([]);
    });
  }

  it('the extractor sees fenced and inline commands', () => {
    expect(documentedCommands('run `hola refresh` now\n```bash\n$ hola doctor --json\nhola-x\n```')).toEqual([
      'refresh',
      'doctor',
    ]);
  });
});
