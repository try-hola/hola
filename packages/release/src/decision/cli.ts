/**
 * `bun run --cwd packages/release decision <render|check> [--dir <dir>] [--json]`
 * (spec 022, contracts/commands.md). Reads committed records, never the clock, never the network.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { bodyDisagreements, hasBlock, hasDraftBanner, renderCandidateBlock, replaceBlock } from './block';
import { decide } from './decide';
import { DEFAULT_DIR, loadInputs } from './inputs';
import { REPORT_FILES, renderJson, renderMarkdown } from './render';
import { DECISIONS } from './scope';
import type { DecisionName } from './scope';
import type { GoNoGo } from './types';

export const PUBLIC_BETA_DOCS = ['RELEASE_NOTES', 'VERIFY_AND_INSTALL', 'ROLLBACK_AND_RECOVERY', 'RELEASE_ORDER'].map(
  (n) => `public-beta/${n}.md`,
);
export const RENDER_COMMAND = 'bun run --cwd packages/release decision render';

export interface Rendered {
  /** The release decision (go-no-go.json, GO_NO_GO.md). */
  report: GoNoGo;
  /** Both decisions, by name. */
  reports: Record<DecisionName, GoNoGo>;
  /** Files that should exist, as release-dir-relative path to expected content. */
  files: Map<string, string>;
  /** Problems that make the committed documents wrong regardless of staleness. */
  documentProblems: string[];
}

/** Computes every generated output for a release directory without writing anything. */
export function renderAll(dir: string): { rendered: Rendered | null; problems: string[] } {
  const { inputs, problems } = loadInputs(dir);
  if (problems.length > 0) return { rendered: null, problems };
  const reports = Object.fromEntries(DECISIONS.map((d) => [d, decide(inputs, d)])) as Record<DecisionName, GoNoGo>;
  const report = reports.release;
  const files = new Map<string, string>();
  for (const d of DECISIONS) {
    files.set(REPORT_FILES[d].json, renderJson(reports[d]));
    files.set(REPORT_FILES[d].md, renderMarkdown(reports[d], inputs.candidate));
  }
  const documentProblems: string[] = [];
  const block = renderCandidateBlock(inputs.candidate);
  for (const rel of PUBLIC_BETA_DOCS) {
    const path = join(dir, rel);
    if (!existsSync(path)) {
      documentProblems.push(`${rel}: missing`);
      continue;
    }
    const doc = readFileSync(path, 'utf8');
    if (!hasDraftBanner(doc)) documentProblems.push(`${rel}: missing the draft banner`);
    if (!hasBlock(doc)) {
      documentProblems.push(`${rel}: needs exactly one generated candidate block`);
      continue;
    }
    for (const d of bodyDisagreements(doc, inputs.candidate)) documentProblems.push(`${rel}: ${d}`);
    files.set(rel, replaceBlock(doc, block));
  }
  return { rendered: { report, reports, files, documentProblems }, problems: [] };
}

export function main(argv: string[]): number {
  const cmd = argv[0];
  if (cmd !== 'render' && cmd !== 'check') {
    console.error('usage: decision <render|check> [--dir <docs-release-dir>] [--json]');
    return 2;
  }
  let dir = DEFAULT_DIR;
  let json = false;
  for (let i = 1; i < argv.length; i++) {
    if (argv[i] === '--dir') dir = resolve(argv[++i] ?? '');
    else if (argv[i] === '--json') json = true;
    else {
      console.error(`decision ${cmd}: unknown option ${argv[i]}`);
      return 2;
    }
  }
  const { rendered, problems } = renderAll(dir);
  if (!rendered) {
    for (const p of problems) console.error(p);
    console.error(cmd === 'render' ? 'refusing to render from invalid inputs' : 'cannot check: the inputs are invalid');
    return 1;
  }
  if (cmd === 'render') {
    if (rendered.documentProblems.length > 0) {
      for (const p of rendered.documentProblems) console.error(p);
      console.error('refusing to render: fix the public-beta documents first');
      return 1;
    }
    for (const [rel, content] of rendered.files) writeFileSync(join(dir, rel), content);
    console.log(
      `release ${rendered.reports.release.decision}, announcement ${rendered.reports.announcement.decision}: wrote ${rendered.files.size} file(s) under ${dir}`,
    );
    return 0;
  }
  const stale: string[] = [];
  for (const [rel, content] of rendered.files) {
    const path = join(dir, rel);
    if (!existsSync(path) || readFileSync(path, 'utf8') !== content) stale.push(rel);
  }
  const bad = stale.length > 0 || rendered.documentProblems.length > 0;
  const { release, announcement } = rendered.reports;
  if (json)
    console.log(
      JSON.stringify(
        {
          decision: release.decision,
          reasons: release.reasons,
          announcement: { decision: announcement.decision, reasons: announcement.reasons },
          stale,
          documentProblems: rendered.documentProblems,
        },
        null,
        2,
      ),
    );
  else {
    for (const f of stale) console.error(`${f}: stale: differs from a fresh render; run \`${RENDER_COMMAND}\``);
    for (const p of rendered.documentProblems) console.error(p);
    if (!bad)
      console.log(
        `decision ok: ${release.decision} (${release.reasons.length} reason(s)); announcement ${announcement.decision} (${announcement.reasons.length} reason(s)); outputs are current`,
      );
  }
  return bad ? 1 : 0;
}

export type { GoNoGo };
if (import.meta.main) process.exit(main(process.argv.slice(2)));
