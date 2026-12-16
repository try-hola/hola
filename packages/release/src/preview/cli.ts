/** `bun run --cwd packages/release preview check [--json]` (spec 022, contracts/commands.md). */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { formatViolations } from '../ledger/cli';
import { validatePreview } from './validate';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');

export function previewPath(): string {
  return process.env.HOLA_PREVIEW_PATH ?? resolve(repoRoot, 'docs/release/preview/outcomes.json');
}

export function main(argv: string[]): number {
  if (argv[0] !== 'check' || argv.slice(1).some((a) => a !== '--json')) {
    console.error('usage: preview check [--json]');
    return 2;
  }
  let record: unknown;
  try {
    record = JSON.parse(readFileSync(previewPath(), 'utf8'));
  } catch (e) {
    console.error(`${previewPath()}: unreadable: ${(e as Error).message}`);
    return 2;
  }
  const vs = validatePreview(record);
  if (argv.includes('--json')) console.log(JSON.stringify({ ok: vs.length === 0, violations: formatViolations(vs) }, null, 2));
  else if (vs.length === 0) console.log('preview outcomes ok');
  else for (const l of formatViolations(vs)) console.error(l);
  return vs.length === 0 ? 0 : 1;
}

if (import.meta.main) process.exit(main(process.argv.slice(2)));
