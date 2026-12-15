/**
 * Refresh check for the CLI's embedded Sigstore trusted root (hola#651).
 *
 * `packages/cli/src/lib/trust/sigstore-trusted-root.json` is a snapshot of
 * `sigstore/root-signing` `targets/trusted_root.json`. When Sigstore adds or rotates a
 * Fulcio CA, a Rekor/CT log key or a timestamp authority the snapshot does not know, a
 * CLI built from it reports `unverifiable` for releases signed under the new material.
 * This module compares the snapshot with an upstream copy and says what changed.
 *
 * Pure over text: no network, no filesystem. The CLI (`cli.ts`) does the I/O.
 */
import { createHash } from 'node:crypto';

/** The upstream document the snapshot tracks. */
export const UPSTREAM_TRUSTED_ROOT_URL = 'https://raw.githubusercontent.com/sigstore/root-signing/main/targets/trusted_root.json';

export type EntryKind = 'tlog' | 'ctlog' | 'certificateAuthority' | 'timestampAuthority';

export interface ValidFor {
  start?: string;
  end?: string;
}

/** One piece of trust material, keyed by what it IS (key id or certificate bytes), not by position. */
export interface RootEntry {
  kind: EntryKind;
  /** tlog/ctlog: `logId.keyId`; CA/TSA: `sha256:` of the concatenated certificate chain bytes. */
  id: string;
  /** Human label: a log's `baseUrl`, a CA's `commonName (uri)`. */
  label: string;
  validFor: ValidFor;
  /** Canonical JSON of the whole entry. */
  canonical: string;
  /** Canonical JSON of the entry without its validity window, to tell a window change from any other. */
  rest: string;
}

export interface ChangedEntry {
  before: RootEntry;
  after: RootEntry;
  /** Which part changed: `validFor` (rotation window opened/closed) or `fields` (anything else). */
  what: Array<'validFor' | 'fields'>;
}

export interface RootComparison {
  status: 'current' | 'drift';
  embeddedSha256: string;
  upstreamSha256: string;
  added: RootEntry[];
  removed: RootEntry[];
  changed: ChangedEntry[];
  /** Differences outside the four entry lists (mediaType, unknown keys, ordering). */
  other: string[];
}

/** An input that is not a Sigstore trusted root. Never reported as drift: the caller must fail. */
export class TrustedRootError extends Error {}

const KINDS: Array<{ key: string; kind: EntryKind; required: boolean }> = [
  { key: 'tlogs', kind: 'tlog', required: true },
  { key: 'certificateAuthorities', kind: 'certificateAuthority', required: true },
  { key: 'ctlogs', kind: 'ctlog', required: true },
  { key: 'timestampAuthorities', kind: 'timestampAuthority', required: false },
];

const MEDIA_TYPE = /^application\/vnd\.dev\.sigstore\.trustedroot(\.v[0-9.]+)?\+json/;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string | undefined => (typeof v === 'string' && v.length > 0 ? v : undefined);

/** JSON with object keys sorted at every level (array order preserved). */
export function canonicalJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(',')}]`;
  if (isObj(v)) {
    return `{${Object.keys(v)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson(v[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(v);
}

/** A shallow copy of `o` without its `validFor` key. */
const withoutWindow = (o: Record<string, unknown>): Record<string, unknown> => Object.fromEntries(Object.entries(o).filter(([k]) => k !== 'validFor'));

const sha256 = (s: string): string => createHash('sha256').update(s).digest('hex');

function validFor(v: unknown): ValidFor {
  const o = isObj(v) ? v : {};
  const out: ValidFor = {};
  if (str(o.start)) out.start = o.start as string;
  if (str(o.end)) out.end = o.end as string;
  return out;
}

function entryOf(kind: EntryKind, raw: unknown, where: string): RootEntry {
  if (!isObj(raw)) throw new TrustedRootError(`${where} is not an object`);
  if (kind === 'tlog' || kind === 'ctlog') {
    const keyId = str(isObj(raw.logId) ? raw.logId.keyId : undefined);
    if (!keyId) throw new TrustedRootError(`${where} has no logId.keyId`);
    const pk = isObj(raw.publicKey) ? raw.publicKey : {};
    return {
      kind,
      id: keyId,
      label: str(raw.baseUrl) ?? '(no baseUrl)',
      validFor: validFor(pk.validFor),
      canonical: canonicalJson(raw),
      rest: canonicalJson({ ...raw, publicKey: withoutWindow(pk) }),
    };
  }
  const chain = isObj(raw.certChain) && Array.isArray(raw.certChain.certificates) ? raw.certChain.certificates : [];
  const certs = chain.map((c) => (isObj(c) ? str(c.rawBytes) : undefined));
  if (certs.length === 0 || certs.some((c) => c === undefined)) throw new TrustedRootError(`${where} has no certChain.certificates[].rawBytes`);
  const subject = isObj(raw.subject) ? raw.subject : {};
  const name = str(subject.commonName) ?? str(subject.organization) ?? '(no subject)';
  const uri = str(raw.uri);
  return {
    kind,
    id: `sha256:${sha256(certs.join('\n'))}`,
    label: uri ? `${name} (${uri})` : name,
    validFor: validFor(raw.validFor),
    canonical: canonicalJson(raw),
    rest: canonicalJson(withoutWindow(raw)),
  };
}

/** Parse and shape-check a trusted root. Throws `TrustedRootError` for anything else (an HTML error page, a truncated download). */
export function parseTrustedRoot(text: string, name: string): { doc: Record<string, unknown>; entries: RootEntry[] } {
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch (e) {
    throw new TrustedRootError(`${name}: not JSON (${(e as Error).message})`);
  }
  if (!isObj(doc)) throw new TrustedRootError(`${name}: not a JSON object`);
  if (!MEDIA_TYPE.test(String(doc.mediaType ?? ''))) throw new TrustedRootError(`${name}: mediaType ${JSON.stringify(doc.mediaType)} is not a Sigstore trusted root`);
  const entries: RootEntry[] = [];
  for (const { key, kind, required } of KINDS) {
    const list = doc[key];
    if (list === undefined && !required) continue;
    if (!Array.isArray(list)) throw new TrustedRootError(`${name}: ${key} is not an array`);
    list.forEach((raw, i) => entries.push(entryOf(kind, raw, `${name}: ${key}[${i}]`)));
  }
  const ids = new Set<string>();
  for (const e of entries) {
    const k = `${e.kind} ${e.id}`;
    if (ids.has(k)) throw new TrustedRootError(`${name}: duplicate ${e.kind} ${e.id}`);
    ids.add(k);
  }
  return { doc, entries };
}

/** Compare the embedded snapshot with upstream. Formatting differences alone are `current`. */
export function compareTrustedRoots(embeddedText: string, upstreamText: string): RootComparison {
  const embedded = parseTrustedRoot(embeddedText, 'embedded');
  const upstream = parseTrustedRoot(upstreamText, 'upstream');
  const key = (e: RootEntry): string => `${e.kind} ${e.id}`;
  const before = new Map(embedded.entries.map((e) => [key(e), e]));
  const after = new Map(upstream.entries.map((e) => [key(e), e]));

  const added = upstream.entries.filter((e) => !before.has(key(e)));
  const removed = embedded.entries.filter((e) => !after.has(key(e)));
  const changed: ChangedEntry[] = [];
  for (const a of upstream.entries) {
    const b = before.get(key(a));
    if (!b || b.canonical === a.canonical) continue;
    const what: ChangedEntry['what'] = [];
    if (canonicalJson(b.validFor) !== canonicalJson(a.validFor)) what.push('validFor');
    if (what.length === 0 || b.rest !== a.rest) what.push('fields');
    changed.push({ before: b, after: a, what });
  }

  const other: string[] = [];
  const listKeys = new Set(KINDS.map((k) => k.key));
  const topKeys = new Set([...Object.keys(embedded.doc), ...Object.keys(upstream.doc)]);
  for (const k of [...topKeys].sort()) {
    if (listKeys.has(k)) continue;
    if (canonicalJson(embedded.doc[k]) !== canonicalJson(upstream.doc[k])) other.push(`top-level \`${k}\` differs`);
  }
  const same = canonicalJson(embedded.doc) === canonicalJson(upstream.doc);
  if (!same && added.length + removed.length + changed.length + other.length === 0) other.push('entries reordered');

  return {
    status: same ? 'current' : 'drift',
    embeddedSha256: sha256(embeddedText),
    upstreamSha256: sha256(upstreamText),
    added,
    removed,
    changed,
    other,
  };
}

const KIND_LABEL: Record<EntryKind, string> = {
  tlog: 'Rekor transparency log',
  ctlog: 'CT log',
  certificateAuthority: 'Fulcio certificate authority',
  timestampAuthority: 'timestamp authority',
};

const window = (v: ValidFor): string => `${v.start ?? '?'} → ${v.end ?? 'open'}`;
const line = (e: RootEntry): string => `${KIND_LABEL[e.kind]} \`${e.label}\` (\`${e.id}\`), valid ${window(e.validFor)}`;

/** Markdown report: the body of the tracking issue and the job summary. */
export function renderReport(c: RootComparison, source: { embedded: string; upstream: string }): string {
  const out: string[] = [];
  if (c.status === 'current') {
    out.push('## Sigstore trusted root: current', '', `The embedded snapshot \`${source.embedded}\` matches \`${source.upstream}\`.`, '', `- sha256 \`${c.embeddedSha256}\``);
    return out.join('\n') + '\n';
  }
  out.push(
    '## Sigstore trusted root: the embedded snapshot is stale',
    '',
    `\`${source.embedded}\` no longer matches \`${source.upstream}\`. A CLI built from it reports`,
    '`unverifiable` (never `verified`, never `failed`) for a release signed under trust material it',
    'does not know, and refuses it without `--allow-unverified`.',
    '',
    `- embedded sha256 \`${c.embeddedSha256}\``,
    `- upstream sha256 \`${c.upstreamSha256}\``,
    '',
  );
  if (c.added.length) out.push('### Added upstream', '', ...c.added.map((e) => `- ${line(e)}`), '');
  if (c.removed.length) out.push('### Removed upstream', '', ...c.removed.map((e) => `- ${line(e)}`), '');
  if (c.changed.length) {
    out.push('### Changed', '', ...c.changed.map((ch) => `- ${line(ch.after)}; ${ch.what.includes('validFor') ? `validity was ${window(ch.before.validFor)}` : 'validity unchanged'}${ch.what.includes('fields') ? '; other fields changed' : ''}`), '');
  }
  if (c.other.length) out.push('### Other', '', ...c.other.map((o) => `- ${o}`), '');
  out.push(
    '### Refresh',
    '',
    'Follow "Refreshing the embedded snapshot" in `docs/release/ARTIFACT_TRUST.md` in its own pull',
    'request (the diff is the review), then re-run `bun run --cwd packages/release trusted-root`.',
  );
  return out.join('\n') + '\n';
}
