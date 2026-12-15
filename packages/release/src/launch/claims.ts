/**
 * Launch claims registry (spec 019, data-model.md "Claims registry").
 *
 * `docs/launch/claims.json` is the one source of truth for what launch material may say:
 * each claim names its sources (a repository file, optionally a heading in it, or a GitHub
 * URL under the try-hola organization) and the readiness-ledger entry it rests on.
 * `docs/launch/CLAIMS.md` is rendered from it and must never be edited by hand.
 *
 * The rendered view deliberately carries ledger REFERENCES, not ledger statuses, so that
 * another spec moving a ledger task never makes this file stale. Statuses are checked where
 * they are quoted: in the private drafts (`launch drafts`), which go stale on purpose when
 * the ledger moves.
 *
 * It also owns the single definition of the landing-page placeholder (`HOLA_LANDING_URL` in
 * double braces): no tracked file outside
 * `docs/launch/` and `specs/` may contain the placeholder.
 */

import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';

import { anchorsOf } from '../docs/check';
import type { Ledger, Status } from '../ledger/types';

export const CLAIM_KINDS = ['capability', 'limit', 'process', 'cut'] as const;
export type ClaimKind = (typeof CLAIM_KINDS)[number];

export type Source = { path: string; anchor?: string } | { url: string };

export interface Claim {
  id: string;
  statement: string;
  kind: ClaimKind;
  qualifier?: string;
  sources: Source[];
  ledger: string | null;
  reason?: string;
  /** Cut claims only: phrases (case-insensitive) a draft must never contain. */
  forbid?: string[];
}

export interface Placeholder {
  value: string | null;
  owner: string;
  note: string;
}

export interface ClaimsRegistry {
  schemaVersion: 1;
  placeholders: Record<string, Placeholder>;
  allowedUrlPrefixes: string[];
  claims: Claim[];
}

export type ClaimsRule =
  | 'schema'
  | 'id'
  | 'source-path'
  | 'source-anchor'
  | 'source-url'
  | 'ledger-ref'
  | 'ledger-status'
  | 'cut-reason'
  | 'placeholder'
  | 'stale';

export interface ClaimsIssue {
  where: string;
  rule: ClaimsRule;
  message: string;
}

export const REGISTRY_PATH = 'docs/launch/claims.json';
export const RENDERED_PATH = 'docs/launch/CLAIMS.md';
export const LEDGER_PATH = 'docs/release/ledger.json';
export const LANDING_PLACEHOLDER = 'HOLA_LANDING_URL';
/** The only places the landing placeholder may appear in the repository. */
export const PLACEHOLDER_HOMES: readonly string[] = Object.freeze(['docs/launch/', 'specs/']);
export const CLAIM_ID = /^HC-\d{3}$/;
const LEDGER_REF = /^(task):(\d{2})$|^(gate):(G\d{2})$/;
const NOT_CLAIMABLE: readonly Status[] = ['Not started', 'Deferred'];

export function loadRegistry(root: string): ClaimsRegistry {
  return JSON.parse(readFileSync(join(root, REGISTRY_PATH), 'utf8')) as ClaimsRegistry;
}

export function loadLedger(root: string): Ledger {
  return JSON.parse(readFileSync(join(root, LEDGER_PATH), 'utf8')) as Ledger;
}

/** The ledger entry a reference names, or undefined. */
export function ledgerEntry(ledger: Ledger, ref: string): { label: string; status: Status } | undefined {
  const m = LEDGER_REF.exec(ref);
  if (!m) return undefined;
  if (m[1]) {
    const t = ledger.tasks.find((x) => x.id === m[2]);
    return t && { label: `task ${t.id}`, status: t.status };
  }
  const g = ledger.gates.find((x) => x.id === m[4]);
  return g && { label: `gate ${g.id}`, status: g.status };
}

/** The ledger cell a draft must quote for a claim: `task NN: Status`, `gate GNN: Status` or `limit`. */
export function ledgerCell(ledger: Ledger, claim: Claim): string {
  if (claim.ledger === null) return 'limit';
  const e = ledgerEntry(ledger, claim.ledger);
  return e ? `${e.label}: ${e.status}` : `unknown ${claim.ledger}`;
}

/** Files the placeholder rule scans: tracked plus untracked-but-not-ignored when `root` is a git work tree. */
export function repositoryFiles(root: string): string[] {
  const git = spawnSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], { cwd: root, encoding: 'utf8' });
  if (git.status === 0 && git.stdout.trim()) return git.stdout.split('\n').filter(Boolean);
  const out: string[] = [];
  const walk = (d: string) => {
    for (const e of readdirSync(d)) {
      if (e === 'node_modules' || e === '.git') continue;
      const p = join(d, e);
      if (statSync(p).isDirectory()) walk(p);
      else out.push(relative(root, p));
    }
  };
  walk(root);
  return out;
}

/** True when git ignores `path` in `root` (a build output, `node_modules`, a local file): not a source anyone else can read. */
function gitIgnored(root: string, path: string): boolean {
  return spawnSync('git', ['check-ignore', '-q', '--', path], { cwd: root }).status === 0;
}

export function validateRegistry(root: string, reg: ClaimsRegistry, ledger: Ledger, files?: string[]): ClaimsIssue[] {
  const issues: ClaimsIssue[] = [];
  const add = (where: string, rule: ClaimsRule, message: string) => issues.push({ where, rule, message });

  if (reg.schemaVersion !== 1) add('schemaVersion', 'schema', 'schemaVersion must be 1');
  if (!Array.isArray(reg.claims)) {
    add('claims', 'schema', 'claims must be an array');
    return issues;
  }
  const prefixes = Array.isArray(reg.allowedUrlPrefixes) ? reg.allowedUrlPrefixes : [];
  if (prefixes.length === 0) add('allowedUrlPrefixes', 'schema', 'allowedUrlPrefixes must list at least one https prefix');
  for (const p of prefixes) if (!p.startsWith('https://')) add('allowedUrlPrefixes', 'source-url', `${p} is not https`);

  const anchorCache = new Map<string, Set<string>>();
  const seen = new Set<string>();
  for (const [i, c] of reg.claims.entries()) {
    const w = `claims[${c.id ?? i}]`;
    if (typeof c.id !== 'string' || !CLAIM_ID.test(c.id)) add(w, 'id', `id ${JSON.stringify(c.id)} must match HC-NNN`);
    else if (seen.has(c.id)) add(w, 'id', `duplicate id ${c.id}`);
    seen.add(c.id);
    if (typeof c.statement !== 'string' || !c.statement.trim()) add(w, 'schema', 'statement is required');
    if (!(CLAIM_KINDS as readonly string[]).includes(c.kind)) add(w, 'schema', `kind must be one of ${CLAIM_KINDS.join(' | ')}`);

    const sources = Array.isArray(c.sources) ? c.sources : [];
    if (c.kind !== 'cut' && sources.length === 0) add(w, 'schema', 'a claim needs at least one source');
    for (const s of sources) {
      if ('url' in s) {
        if (!prefixes.some((p) => s.url.startsWith(p))) add(w, 'source-url', `${s.url} is not under an allowed prefix`);
        continue;
      }
      if (typeof s.path !== 'string' || !s.path) {
        add(w, 'source-path', 'a source needs a path or a url');
        continue;
      }
      const abs = resolve(root, s.path);
      const rel = relative(root, abs);
      if (isAbsolute(s.path) || rel === '' || rel.startsWith('..') || rel.startsWith(sep) || isAbsolute(rel)) {
        add(w, 'source-path', `${s.path} is not a repository-relative path inside the repository`);
        continue;
      }
      if (!existsSync(abs)) {
        add(w, 'source-path', `${s.path} does not exist`);
        continue;
      }
      if (gitIgnored(root, s.path)) {
        add(w, 'source-path', `${s.path} is ignored by git, so it is not in the repository`);
        continue;
      }
      if (s.anchor !== undefined) {
        if (!s.path.endsWith('.md') || !statSync(abs).isFile()) {
          add(w, 'source-anchor', `${s.path}: anchors are only checked in Markdown files`);
          continue;
        }
        let a = anchorCache.get(abs);
        if (!a) {
          a = anchorsOf(readFileSync(abs, 'utf8'));
          anchorCache.set(abs, a);
        }
        if (!a.has(s.anchor)) add(w, 'source-anchor', `${s.path}#${s.anchor}: no such heading`);
      }
    }

    if (c.ledger === null || c.ledger === undefined) {
      if (c.kind === 'capability' || c.kind === 'process') add(w, 'ledger-ref', `a ${c.kind} claim must name the ledger task or gate it rests on`);
    } else {
      const e = ledgerEntry(ledger, c.ledger);
      if (!e) add(w, 'ledger-ref', `${c.ledger} names no ledger task or gate (use task:NN or gate:GNN)`);
      else if ((c.kind === 'capability' || c.kind === 'process') && NOT_CLAIMABLE.includes(e.status)) {
        add(w, 'ledger-status', `${e.label} is ${e.status}: state it as a limit or cut it`);
      }
    }
    if (c.kind === 'cut' && !(typeof c.reason === 'string' && c.reason.trim())) add(w, 'cut-reason', 'a cut claim must say why it must not be made');
    if (c.forbid !== undefined) {
      if (c.kind !== 'cut') add(w, 'schema', 'only cut claims carry forbidden phrases');
      else if (!Array.isArray(c.forbid) || c.forbid.some((f) => typeof f !== 'string' || f.trim().length < 3)) {
        add(w, 'schema', 'forbid must be a list of phrases of at least three characters');
      }
    }
  }

  const names = Object.keys(reg.placeholders ?? {});
  if (names.length !== 1 || names[0] !== LANDING_PLACEHOLDER) {
    add('placeholders', 'placeholder', `placeholders must define exactly ${LANDING_PLACEHOLDER} (found: ${names.join(', ') || 'none'})`);
  } else {
    const ph = reg.placeholders[LANDING_PLACEHOLDER]!;
    if (!ph.owner) add('placeholders', 'placeholder', `${LANDING_PLACEHOLDER} must name its owner`);
  }
  const literal = `{{${LANDING_PLACEHOLDER}}}`;
  const anySpelling = new RegExp(`\\{\\{\\s*${LANDING_PLACEHOLDER}\\s*\\}\\}`); // `{{ X }}` too, as drafts accept it
  for (const f of files ?? repositoryFiles(root)) {
    if (PLACEHOLDER_HOMES.some((h) => f.startsWith(h))) continue;
    const abs = join(root, f);
    if (!existsSync(abs) || statSync(abs).size > 2 * 1024 * 1024) continue;
    const buf = readFileSync(abs);
    if (buf.includes(0)) continue; // binary
    if (anySpelling.test(buf.toString('utf8'))) add(f, 'placeholder', `${literal} may only be defined in ${REGISTRY_PATH}`);
  }
  return issues;
}

const KIND_TITLES: Record<ClaimKind, string> = {
  capability: 'Capabilities (true on `main`; see each qualifier)',
  limit: 'Stated limits (say these; never imply the opposite)',
  process: 'How the project works',
  cut: 'Cut (never claim these)',
};

const cell = (s: string): string => s.replace(/\|/g, '\\|').replace(/\n/g, ' ');

function sourceText(s: Source): string {
  if ('url' in s) return `<${s.url}>`;
  return s.anchor ? `\`${s.path}#${s.anchor}\`` : `\`${s.path}\``;
}

/** The human view of the registry. Ledger references only, never statuses (see the module note). */
export function renderClaims(reg: ClaimsRegistry): string {
  const lines: string[] = [
    '# Launch claims',
    '',
    '<!-- Generated from claims.json by `bun run --cwd packages/release launch claims render`. Do not edit. -->',
    '',
    'Every factual statement in launch material (the announcement, the articles, captions)',
    'cites one of these claims as `[HC-NNN]`. Edit [claims.json](claims.json), then re-render.',
    'Current ledger statuses: `bun run --cwd packages/release launch claims check`.',
    '',
    '## Placeholders',
    '',
    '| Placeholder | Value | Owner | Note |',
    '|---|---|---|---|',
  ];
  for (const [k, p] of Object.entries(reg.placeholders)) {
    lines.push(`| \`{{${k}}}\` | ${p.value === null ? '_not set_' : cell(p.value)} | ${cell(p.owner)} | ${cell(p.note)} |`);
  }
  for (const kind of CLAIM_KINDS) {
    const cs = reg.claims.filter((c) => c.kind === kind);
    if (cs.length === 0) continue;
    lines.push('', `## ${KIND_TITLES[kind]}`, '');
    if (kind === 'cut') {
      lines.push('| ID | Do not claim | Why | Drafts may not say |', '|---|---|---|---|');
      for (const c of cs) {
        lines.push(`| ${c.id} | ${cell(c.statement)} | ${cell(c.reason ?? '')} | ${(c.forbid ?? []).map((f) => `\`${cell(f)}\``).join(', ')} |`);
      }
      continue;
    }
    lines.push('| ID | Claim | Qualifier | Sources | Ledger |', '|---|---|---|---|---|');
    for (const c of cs) {
      lines.push(
        `| ${c.id} | ${cell(c.statement)} | ${cell(c.qualifier ?? '')} | ${c.sources.map(sourceText).join('<br>')} | ${c.ledger ?? '—'} |`,
      );
    }
  }
  return `${lines.join('\n')}\n`;
}

/** Validate and check the rendered view is current. */
export function checkClaims(root: string, files?: string[]): ClaimsIssue[] {
  const reg = loadRegistry(root);
  const issues = validateRegistry(root, reg, loadLedger(root), files);
  const md = existsSync(join(root, RENDERED_PATH)) ? readFileSync(join(root, RENDERED_PATH), 'utf8') : null;
  if (md !== renderClaims(reg)) {
    issues.push({ where: RENDERED_PATH, rule: 'stale', message: 'differs from render(claims.json); run `bun run --cwd packages/release launch claims render`' });
  }
  return issues;
}
