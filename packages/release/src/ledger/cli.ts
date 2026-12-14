import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { render } from './render';
import type { Ledger } from './types';
import { errorsOf, validate } from './validate';
import type { Violation } from './validate';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '../../../..');

export function ledgerPath(): string {
  return process.env.HOLA_LEDGER_PATH ?? resolve(repoRoot, 'docs/release/ledger.json');
}

export function ledgerMdPath(): string {
  return process.env.HOLA_LEDGER_MD ?? resolve(repoRoot, 'docs/release/LEDGER.md');
}

export function loadLedger(path = ledgerPath()): Ledger {
  return JSON.parse(readFileSync(path, 'utf8')) as Ledger;
}

export function formatViolations(vs: Violation[]): string[] {
  return vs.map((v) => `${v.path}: ${v.rule}: ${v.message}${v.severity === 'warning' ? ' (warning)' : ''}`);
}

/** Pure check used by the CLI and tests: returns lines to print and the exit code. */
export function check(ledger: Ledger, currentMd: string | null): { code: number; lines: string[] } {
  const vs = validate(ledger);
  const lines = formatViolations(vs);
  const errors = errorsOf(vs);
  let code = errors.length > 0 ? 1 : 0;
  if (errors.length === 0 && currentMd !== render(ledger)) {
    lines.push(`LEDGER.md: stale: differs from render(ledger.json); run \`bun run --cwd packages/release ledger render\``);
    code = 1;
  }
  return { code, lines };
}

export function main(argv: string[]): number {
  const cmd = argv[0];
  if (cmd !== 'check' && cmd !== 'render') {
    console.error('usage: ledger <check|render>');
    return 2;
  }
  let ledger: Ledger;
  try {
    ledger = loadLedger();
  } catch (e) {
    console.error(`${ledgerPath()}: unreadable: ${(e as Error).message}`);
    return 1;
  }
  if (cmd === 'render') {
    const errors = errorsOf(validate(ledger));
    if (errors.length > 0) {
      for (const l of formatViolations(errors)) console.error(l);
      console.error('refusing to render an invalid ledger');
      return 1;
    }
    writeFileSync(ledgerMdPath(), render(ledger));
    return 0;
  }
  const md = existsSync(ledgerMdPath()) ? readFileSync(ledgerMdPath(), 'utf8') : null;
  const { code, lines } = check(ledger, md);
  for (const l of lines) (code === 0 ? console.log : console.error)(l);
  if (code === 0) console.log('ledger ok');
  return code;
}

if (import.meta.main) process.exit(main(process.argv.slice(2)));
