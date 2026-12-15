/**
 * Drafts validation (spec 019, data-model.md "Draft").
 *
 * The announcement, the articles and the series plan are private: they live outside the
 * repository and are validated here against the committed claims registry and ledger before
 * the owner places them. Every factual sentence cites `[HC-NNN]`; every draft except the
 * series plan ends with a `## Claims` table whose ledger cells quote the ledger as it is now,
 * so a draft goes stale (and fails) the moment the ledger moves under it.
 */

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';

import type { Ledger } from '../ledger/types';
import { type Claim, CLAIM_ID, type ClaimsRegistry, LANDING_PLACEHOLDER, ledgerCell } from './claims';
import { type Finding, isDocumentationDomain, scanText } from './sanitize';

export type DraftRule =
  | 'unregistered'
  | 'cut'
  | 'table-missing'
  | 'table-mismatch'
  | 'ledger-stale'
  | 'placeholder'
  | 'unlisted-host';

export interface DraftIssue {
  file: string;
  line: number;
  rule: DraftRule;
  message: string;
}

export const SERIES_PLAN = 'series-plan.md';
/** The announcement is the draft whose name starts with `00-`. */
export const isAnnouncement = (file: string): boolean => basename(file).startsWith('00-');

/** Hosts a draft may name; everything else is either the landing placeholder or a leak. */
export const ALLOWED_HOSTS: readonly string[] = Object.freeze(['github.com', 'raw.githubusercontent.com', 'ghcr.io']);

export function isAllowedHost(host: string): boolean {
  const h = host.toLowerCase().replace(/\.$/, '');
  return ALLOWED_HOSTS.includes(h) || h.endsWith('.github.com') || isDocumentationDomain(h);
}

/** Hosts whose first path segment is an account: a draft may only point at the project's own. */
const ACCOUNT_HOSTS: readonly string[] = Object.freeze(['github.com', 'www.github.com', 'gist.github.com', 'raw.githubusercontent.com', 'ghcr.io']);
export const PROJECT_ACCOUNT = 'try-hola';

/** The account a URL path names on an account host (`/orgs/x` counts as `x`), or null for no account. */
export function accountOf(path: string): string | null {
  const seg = path.split(/[/?#]/).filter(Boolean);
  const first = seg[0] === 'orgs' ? seg[1] : seg[0];
  return first ? first.toLowerCase() : null;
}

/**
 * Text normalised for phrase matching: compatibility forms folded (NFKC), every dash and
 * non-breaking hyphen made `-`, invisible characters and Markdown emphasis removed, and
 * whitespace collapsed, so `One‑Click`, `one-**click**` and a phrase wrapped across two
 * lines all read as `one-click`.
 */
export function normalizePhrase(s: string): string {
  return s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\u00ad\u200b-\u200d\u2060\ufeff]/g, '')
    .replace(/[\u2010-\u2015\u2212\ufe58\ufe63\uff0d]/g, '-')
    .replace(/[*`]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Every line on which a normalised phrase occurs in `lines`, matching across line breaks. */
export function phraseLines(lines: readonly string[], phrase: string): number[] {
  const want = normalizePhrase(phrase);
  if (!want) return [];
  const starts: number[] = [];
  let joined = '';
  lines.forEach((l, i) => {
    const n = normalizePhrase(l);
    if (!n) return;
    if (joined && !joined.endsWith('-')) joined += ' '; // a word hyphenated at the wrap stays one word
    starts.push(joined.length, i + 1);
    joined += n;
  });
  const found = new Set<number>();
  for (let at = joined.indexOf(want); at !== -1; at = joined.indexOf(want, at + 1)) {
    let line = starts[1] ?? 1;
    for (let k = 0; k < starts.length; k += 2) if (starts[k]! <= at) line = starts[k + 1]!;
    found.add(line);
  }
  return [...found];
}

/** The path or URL tokens a claims-table source cell names, with any `#anchor` also stripped. */
export function sourceTokens(cell: string): Set<string> {
  const out = new Set<string>();
  for (const raw of cell.split(/<br\s*\/?>|[\s,;]+/i)) {
    const t = raw.replace(/^[`<([]+|[`>)\].]+$/g, '');
    if (!t) continue;
    out.add(t);
    if (!/^https?:/.test(t)) out.add(t.replace(/#.*$/, ''));
  }
  return out;
}

const ID_TOKEN = /\bHC-\d+\b/g;
const PLACEHOLDER = /\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g;
const URL_HOST = /\bhttps?:\/\/([^/\s)>\]"'`:]+)(?::\d+)?(\/[^\s)>\]"'`]*)?/gi;
// A scheme-less mention of an account on an account host, e.g. `github.com/someone`.
const BARE_ACCOUNT = /(?<![\w.@/-])((?:www\.|gist\.)?github\.com|raw\.githubusercontent\.com|ghcr\.io)\/([^\s)>\]"'`]+)/gi;
// Bare host names on the generic and country TLDs a site would plausibly use. `.md`, `.sh`,
// `.js`, `.ts` and `.py` are left out on purpose: they are file names far more often than hosts.
const BARE_HOST = /(?<![\w.@/-])((?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+(?:com|net|org|io|dev|app|ai|co|me|cloud|xyz|info|tech|site|online|page|so|gg|tv|us|uk|de|eu))(?![\w-]|\.[a-z0-9])/gi;

interface Section {
  bodyLines: [number, string][];
  table: { line: number; cells: string[] }[] | null;
}

/** Split a draft into its body and its `## Claims` table (the last such section). */
export function splitDraft(text: string): Section {
  const lines = text.split('\n');
  let start = -1;
  lines.forEach((l, i) => {
    if (/^##\s+Claims\s*$/.test(l.trim())) start = i;
  });
  if (start === -1) return { bodyLines: lines.map((l, i) => [i + 1, l]), table: null };
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    if (/^#{1,2}\s/.test(lines[i]!)) {
      end = i;
      break;
    }
  }
  const bodyLines: [number, string][] = [];
  lines.forEach((l, i) => {
    if (i < start || i >= end) bodyLines.push([i + 1, l]);
  });
  const table: { line: number; cells: string[] }[] = [];
  for (let i = start + 1; i < end; i++) {
    const l = lines[i]!.trim();
    if (!l.startsWith('|')) continue;
    const cells = l
      .replace(/^\|/, '')
      .replace(/\|$/, '')
      .split(/(?<!\\)\|/)
      .map((c) => c.trim());
    if (cells.every((c) => /^:?-{3,}:?$/.test(c))) continue; // separator
    if (cells[0]?.toLowerCase() === 'id') continue; // header
    table.push({ line: i + 1, cells });
  }
  return { bodyLines, table };
}

function sourceStrings(c: Claim): string[] {
  return c.sources.map((s) => ('url' in s ? s.url : s.path));
}

export interface DraftsOptions {
  /** The operator's private deny list (names, domains, hosts). */
  deny?: string[];
}

export interface DraftsResult {
  files: string[];
  issues: DraftIssue[];
  findings: Finding[];
}

/** Validate one draft's text. `file` is used for reporting and to recognise the announcement and the series plan. */
export function checkDraft(file: string, text: string, reg: ClaimsRegistry, ledger: Ledger, opts: DraftsOptions = {}): DraftsResult {
  const issues: DraftIssue[] = [];
  const add = (line: number, rule: DraftRule, message: string) => issues.push({ file, line, rule, message });
  const byId = new Map(reg.claims.map((c) => [c.id, c]));
  const placeholders = new Set(Object.keys(reg.placeholders ?? {}));
  const name = basename(file);
  const isPlan = name === SERIES_PLAN;
  const { bodyLines, table } = splitDraft(text);

  // Every identifier-shaped token anywhere in the file must be a registered, citable claim.
  const lines = text.split('\n');
  lines.forEach((l, i) => {
    for (const m of l.matchAll(ID_TOKEN)) {
      const id = m[0];
      const c = byId.get(id);
      if (!CLAIM_ID.test(id) || !c) add(i + 1, 'unregistered', `${id} is not a registered claim`);
      else if (c.kind === 'cut') add(i + 1, 'cut', `${id} is a cut claim and must never be made`);
    }
    for (const m of l.matchAll(PLACEHOLDER)) {
      if (!placeholders.has(m[1]!)) add(i + 1, 'placeholder', `{{${m[1]}}} is not a defined placeholder`);
    }
    const hosts = new Set<string>();
    const accounts: [string, string | null][] = [];
    for (const m of l.matchAll(URL_HOST)) {
      const h = m[1]!.replace(/^[^@]*@/, '');
      hosts.add(h);
      accounts.push([h.toLowerCase(), accountOf(m[2] ?? '')]);
    }
    for (const m of l.matchAll(BARE_HOST)) hosts.add(m[1]!);
    for (const m of l.matchAll(BARE_ACCOUNT)) accounts.push([m[1]!.toLowerCase(), accountOf(m[2]!)]);
    for (const h of hosts) {
      if (!isAllowedHost(h)) add(i + 1, 'unlisted-host', `${h} is not an allowed host; the landing page is only ever {{${LANDING_PLACEHOLDER}}}`);
    }
    for (const [h, account] of accounts) {
      if (ACCOUNT_HOSTS.includes(h) && account !== null && account !== PROJECT_ACCOUNT) {
        add(i + 1, 'unlisted-host', `${h}/${account} is not the ${PROJECT_ACCOUNT} organization; a draft names no personal account`);
      }
    }
  });

  // Forbidden phrases, matched on normalised text so a dash variant or a line wrap cannot hide one.
  for (const c of reg.claims) {
    if (c.kind !== 'cut') continue;
    for (const phrase of c.forbid ?? []) {
      for (const n of phraseLines(lines, phrase)) add(n, 'cut', `says "${phrase}", which ${c.id} cuts: ${c.reason ?? ''}`.trim());
    }
  }

  if (isAnnouncement(file) && !text.includes(`{{${LANDING_PLACEHOLDER}}}`)) {
    add(1, 'placeholder', `the announcement must link the landing page as {{${LANDING_PLACEHOLDER}}}`);
  }

  if (!isPlan) {
    const bodyIds = new Map<string, number>();
    for (const [n, l] of bodyLines) for (const m of l.matchAll(ID_TOKEN)) if (!bodyIds.has(m[0])) bodyIds.set(m[0], n);
    if (table === null || table.length === 0) {
      add(lines.length, 'table-missing', 'a draft must end with a `## Claims` table: | ID | Claim | Source | Ledger |');
    } else {
      const tableIds = new Set<string>();
      for (const row of table) {
        const [id = '', , source = '', ledgerText = ''] = row.cells;
        if (row.cells.length !== 4) {
          add(row.line, 'table-mismatch', `claims rows have four cells (ID, Claim, Source, Ledger); found ${row.cells.length}`);
          continue;
        }
        tableIds.add(id);
        if (!bodyIds.has(id)) add(row.line, 'table-mismatch', `${id} is in the claims table but not cited in the text`);
        const c = byId.get(id);
        if (!c) continue; // already reported as unregistered
        const sources = sourceStrings(c);
        const named = sourceTokens(source);
        if (sources.length > 0 && !sources.some((s) => named.has(s))) {
          add(row.line, 'table-mismatch', `${id}: the source cell names none of the registered sources (${sources.join(', ')})`);
        }
        const want = ledgerCell(ledger, c);
        if (ledgerText.replace(/`/g, '') !== want) add(row.line, 'ledger-stale', `${id}: ledger cell is "${ledgerText}", the ledger says "${want}"`);
      }
      for (const [id, n] of bodyIds) if (!tableIds.has(id)) add(n, 'table-mismatch', `${id} is cited but missing from the claims table`);
    }
  }

  const findings = scanText(text, file, { secrets: [], deny: (opts.deny ?? []).filter((d) => d.trim().length >= 3).map((d) => d.trim()) });
  return { files: [file], issues, findings };
}

/** Validate every `*.md` directly inside `dir`. */
export function checkDrafts(dir: string, reg: ClaimsRegistry, ledger: Ledger, opts: DraftsOptions = {}): DraftsResult {
  const files = readdirSync(dir)
    .filter((f) => f.endsWith('.md') && statSync(join(dir, f)).isFile())
    .sort();
  const out: DraftsResult = { files: [], issues: [], findings: [] };
  for (const f of files) {
    const r = checkDraft(f, readFileSync(join(dir, f), 'utf8'), reg, ledger, opts);
    out.files.push(f);
    out.issues.push(...r.issues);
    out.findings.push(...r.findings);
  }
  return out;
}
