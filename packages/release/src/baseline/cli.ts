import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { remoteCatalogSource } from './catalog';
import { DeadProbeError } from './features';
import { generateBaseline } from './generate';
import { ghIssueSource } from './issues';
import { renderBaseline } from './render';
import { BaselineRefError } from './types';
import type { KnownGap, PlanClaim } from './types';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '../../../..');

/** Known gaps measured against the repository; `trackedBy` is filled from docs/release/known-gaps.json when present. */
export function loadKnownGaps(root = repoRoot): KnownGap[] {
  const p = join(root, 'docs/release/known-gaps.json');
  return existsSync(p) ? (JSON.parse(readFileSync(p, 'utf8')) as KnownGap[]) : [];
}

function ledgerAnchors(root: string): string[] {
  const p = join(root, 'docs/release/ledger.json');
  const l = JSON.parse(readFileSync(p, 'utf8')) as { tasks: { anchors: string[] }[] };
  return l.tasks.flatMap((t) => t.anchors);
}

export async function main(argv: string[]): Promise<number> {
  if (argv[0] !== 'generate') {
    console.error('usage: baseline generate [--out <dir>]');
    return 2;
  }
  const outIdx = argv.indexOf('--out');
  const outDir = outIdx >= 0 ? resolve(argv[outIdx + 1] ?? '') : join(repoRoot, 'docs/release');
  const claims = JSON.parse(readFileSync(join(here, 'plan-of-record.json'), 'utf8')) as PlanClaim[];
  try {
    const baseline = await generateBaseline({
      repoDir: repoRoot,
      now: new Date().toISOString(),
      bunVersion: Bun.version,
      command: 'bun run --cwd packages/release baseline generate',
      catalogSource: remoteCatalogSource,
      issueSource: ghIssueSource,
      anchors: ledgerAnchors(repoRoot),
      claims,
      knownGaps: loadKnownGaps(),
    });
    mkdirSync(outDir, { recursive: true });
    writeFileSync(join(outDir, 'baseline.json'), JSON.stringify(baseline, null, 2) + '\n');
    writeFileSync(join(outDir, 'BASELINE.md'), renderBaseline(baseline));
    console.log(`baseline written to ${outDir}`);
    return 0;
  } catch (e) {
    if (e instanceof BaselineRefError) {
      console.error(`baseline: ${e.message}`);
      return e.exitCode;
    }
    if (e instanceof DeadProbeError) {
      console.error(`baseline: ${e.message}`);
      return e.exitCode;
    }
    console.error(`baseline: ${(e as Error).message}`);
    return 1;
  }
}

if (import.meta.main) process.exit(await main(process.argv.slice(2)));
