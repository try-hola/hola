/**
 * `bun run --cwd packages/release candidate <check|freeze|verify>` (spec 022, contracts/commands.md).
 * `check` is hermetic. `verify` is the only command that touches the network, and only to read.
 * Nothing here tags, pushes, publishes or changes a setting.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { Fetch } from '../artifacts/check';
import { remoteCatalogSource } from '../baseline/catalog';
import type { CatalogSource } from '../baseline/catalog';
import { formatViolations } from '../ledger/cli';
import { buildFreeze, carryPinnedDigests, fingerprintNotice } from './freeze';
import { recordRefs } from './types';
import type { CandidateFreeze } from './types';
import { frozenProblems, validateCandidate } from './validate';
import { spawnRunner, verifyCandidate } from './verify';
import type { Runner } from './verify';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '../../../..');

export function candidatePath(): string {
  return process.env.HOLA_CANDIDATE_PATH ?? resolve(repoRoot, 'docs/release/candidate.json');
}

export function loadCandidate(path = candidatePath()): unknown {
  return JSON.parse(readFileSync(path, 'utf8'));
}

export const serialize = (r: CandidateFreeze): string => JSON.stringify(r, null, 2) + '\n';

export interface CheckResult {
  code: number;
  violations: string[];
  notFrozen: string[];
  frozen: boolean;
}

/** Pure check: rule violations, then one line per ref that is not `present` (or never verified). */
export function checkCandidate(record: unknown): CheckResult {
  const vs = validateCandidate(record);
  const violations = formatViolations(vs);
  if (vs.length > 0) return { code: 1, violations, notFrozen: [], frozen: false };
  const rec = record as CandidateFreeze;
  const notFrozen = frozenProblems(rec);
  if (rec.verification === null) for (const r of recordRefs(rec)) notFrozen.push(`ref ${r.ref}: never verified`);
  return { code: notFrozen.length > 0 ? 1 : 0, violations, notFrozen, frozen: notFrozen.length === 0 };
}

interface Opts {
  version?: string;
  buildTag?: string;
  commit?: string;
  catalog?: string;
  out?: string;
  frozenOn?: string;
  json: boolean;
}

function parse(argv: string[]): Opts | string {
  const o: Opts = { json: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    const next = () => argv[++i];
    if (a === '--json') o.json = true;
    else if (a === '--version') o.version = next();
    else if (a === '--build-tag') o.buildTag = next();
    else if (a === '--commit') o.commit = next();
    else if (a === '--catalog') o.catalog = next();
    else if (a === '--out') o.out = next();
    else if (a === '--frozen-on') o.frozenOn = next();
    else return `unknown option ${a}`;
  }
  return o;
}

export interface Deps {
  run: Runner;
  fetch: Fetch;
  catalogSource: CatalogSource;
  today: () => string;
}

const defaults = (): Deps => ({
  run: spawnRunner,
  fetch: fetch as unknown as Fetch,
  catalogSource: remoteCatalogSource,
  today: () => new Date().toISOString().slice(0, 10),
});

async function freezeCmd(o: Opts, d: Deps): Promise<number> {
  if (o.version !== undefined && o.version !== 'none' && !/^\d+\.\d+\.\d+$/.test(o.version)) {
    console.error(`candidate freeze: --version must be x.y.z or none, got ${o.version}`);
    return 2;
  }
  const version = o.version === undefined || o.version === 'none' ? null : o.version;
  if (
    o.buildTag !== undefined &&
    (version === null ||
      !o.buildTag.startsWith(`cli-v${version}-`) ||
      !/^cli-v\d+\.\d+\.\d+-[0-9A-Za-z][0-9A-Za-z.]*$/.test(o.buildTag))
  ) {
    console.error(
      `candidate freeze: --build-tag must be a pre-release of --version (cli-v<version>-rc.N), got ${o.buildTag}`,
    );
    return 2;
  }
  let commit = o.commit;
  if (!commit) {
    const r = await d.run(['git', 'rev-parse', 'HEAD']).catch(() => null);
    commit = r && r.code === 0 ? r.stdout.trim() : undefined;
  } else if (!/^[0-9a-f]{40}$/.test(commit)) {
    const r = await d.run(['git', 'rev-parse', commit]).catch(() => null);
    commit = r && r.code === 0 ? r.stdout.trim() : undefined;
  }
  if (!commit || !/^[0-9a-f]{40}$/.test(commit)) {
    console.error('candidate freeze: could not resolve the platform commit; pass --commit <sha>');
    return 2;
  }
  let catalog: { sha: string; catalog: unknown };
  try {
    if (o.catalog) {
      const sha = await d.run(['git', '-C', o.catalog, 'rev-parse', 'HEAD']);
      if (sha.code !== 0) throw new Error(`git rev-parse failed in ${o.catalog}`);
      catalog = { sha: sha.stdout.trim(), catalog: JSON.parse(readFileSync(join(o.catalog, 'catalog.json'), 'utf8')) };
    } else catalog = await d.catalogSource.fetch();
  } catch (e) {
    console.error(`candidate freeze: catalog unreadable: ${(e as Error).message}`);
    return 2;
  }
  const built = buildFreeze({
    commit,
    version,
    buildTag: o.buildTag ?? null,
    catalogCommit: catalog.sha,
    catalog: catalog.catalog,
    frozenOn: o.frozenOn ?? d.today(),
  });
  const out = o.out ? resolve(o.out) : candidatePath();
  let previous: CandidateFreeze | null = null;
  if (existsSync(out)) {
    try {
      previous = JSON.parse(readFileSync(out, 'utf8')) as CandidateFreeze;
    } catch {
      previous = null;
    }
  }
  const next = carryPinnedDigests(previous, built);
  if (
    previous &&
    previous.fingerprint !== next.fingerprint &&
    previous.version === next.version &&
    previous.buildTag === next.buildTag &&
    previous.platform?.commit === next.platform.commit
  ) {
    console.error(
      `candidate freeze: refusing to overwrite ${out}: the identity changed (${previous.fingerprint} -> ${next.fingerprint}) without --version or --commit changing (the catalog moved or a bundle digest changed). Write elsewhere with --out to compare.`,
    );
    return 1;
  }
  writeFileSync(out, serialize(next));
  const notice = fingerprintNotice(previous, next);
  if (notice) console.log(notice);
  console.log(`wrote ${out} (fingerprint ${next.fingerprint})`);
  return 0;
}

async function verifyCmd(o: Opts, d: Deps): Promise<number> {
  let record: unknown;
  try {
    record = loadCandidate();
  } catch (e) {
    console.error(`${candidatePath()}: unreadable: ${(e as Error).message}`);
    return 2;
  }
  const vs = validateCandidate(record);
  if (vs.length > 0) {
    for (const l of formatViolations(vs)) console.error(l);
    console.error('refusing to verify an invalid record');
    return 1;
  }
  const out = await verifyCandidate(record as CandidateFreeze, {
    run: d.run,
    fetch: d.fetch,
    checkedOn: d.today(),
    command: 'bun run --cwd packages/release candidate verify',
  });
  writeFileSync(candidatePath(), serialize(out));
  const notice = fingerprintNotice(record as CandidateFreeze, out);
  if (notice) console.log(`${notice} (unresolved bundle digests were pinned)`);
  const counts = { present: 0, missing: 0, unverified: 0 };
  for (const r of out.verification!.refs) counts[r.result]++;
  if (o.json) console.log(JSON.stringify({ fingerprint: out.fingerprint, ...counts }));
  else
    console.log(
      `verified ${out.verification!.refs.length} ref(s): ${counts.present} present, ${counts.missing} missing, ${counts.unverified} unverified (fingerprint ${out.fingerprint})`,
    );
  return 0;
}

export async function main(argv: string[], deps: Deps = defaults()): Promise<number> {
  const cmd = argv[0];
  if (cmd !== 'check' && cmd !== 'freeze' && cmd !== 'verify') {
    console.error(
      'usage: candidate <check [--json] | freeze [--version x.y.z|none] [--build-tag cli-vx.y.z-rc.N] [--commit sha] [--catalog dir] [--out file] | verify [--json]>',
    );
    return 2;
  }
  const o = parse(argv.slice(1));
  if (typeof o === 'string') {
    console.error(`candidate ${cmd}: ${o}`);
    return 2;
  }
  if (cmd === 'freeze') return freezeCmd(o, deps);
  if (cmd === 'verify') return verifyCmd(o, deps);
  let record: unknown;
  try {
    record = loadCandidate();
  } catch (e) {
    console.error(`${candidatePath()}: unreadable: ${(e as Error).message}`);
    return 2;
  }
  const res = checkCandidate(record);
  if (o.json)
    console.log(JSON.stringify({ frozen: res.frozen, violations: res.violations, notFrozen: res.notFrozen }, null, 2));
  else {
    for (const l of res.violations) console.error(l);
    for (const l of res.notFrozen) console.error(`not frozen: ${l}`);
    if (res.code === 0) console.log('candidate frozen');
  }
  return res.code;
}

if (import.meta.main) process.exit(await main(process.argv.slice(2)));
