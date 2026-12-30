import { frozenProblems, validateCandidate } from '../candidate/validate';
import type { CandidateFreeze } from '../candidate/types';

export const BLOCK_BEGIN = '<!-- candidate:begin -->';
export const BLOCK_END = '<!-- candidate:end -->';
export const DRAFT_BANNER = 'Draft — awaiting owner approval; not a published release';

/** Candidate values appear in documents only inside this generated block (FR-019). */
export function renderCandidateBlock(raw: unknown): string {
  const L: string[] = [
    BLOCK_BEGIN,
    '',
    '_Generated from `docs/release/candidate.json` by `decision render`; do not edit._',
    '',
  ];
  const violations = validateCandidate(raw);
  if (violations.length > 0) {
    L.push(
      '| Field | Value |',
      '| --- | --- |',
      '| Candidate record | invalid: run `bun run --cwd packages/release candidate check` |',
      '',
    );
    L.push(BLOCK_END);
    return L.join('\n');
  }
  const r = raw as CandidateFreeze;
  const problems = frozenProblems(r);
  const built = r.artifacts.filter((a) => a.state === 'built').length;
  const resolved = r.catalog.bundles.filter((b) => b.digest !== null).length;
  const rows: Array<[string, string]> = [
    ['Version', r.version ?? 'not chosen'],
    ['Tag to be created', r.tagToBe ?? `none (${r.tagReason ?? 'no reason recorded'})`],
    ...(r.buildTag ? ([['Frozen build (pre-release)', r.buildTag]] as Array<[string, string]>) : []),
    ['Platform commit', `\`${r.platform.commit}\``],
    ['Catalog commit', `\`${r.catalog.commit}\``],
    ['Artifacts built', `${built} of ${r.artifacts.length}`],
    ['Catalog bundles', `${r.catalog.bundles.length} (digests resolved: ${resolved})`],
    ['Last verified', r.verification ? r.verification.checkedOn : 'never'],
    ['Fingerprint', `\`${r.fingerprint}\``],
    ['Frozen', problems.length === 0 ? 'yes' : 'no'],
  ];
  L.push('| Field | Value |', '| --- | --- |', ...rows.map(([k, v]) => `| ${k} | ${v.replace(/\|/g, '\\|')} |`), '');
  if (problems.length > 0) {
    L.push('Not frozen because:', '', ...summarizeProblems(problems).map((p) => `- ${p}`), '');
  }
  L.push(BLOCK_END);
  return L.join('\n');
}

/** Collapses the repetitive per-artifact and per-ref lines so the block stays readable. */
export function summarizeProblems(problems: string[]): string[] {
  const artifacts = problems.filter((p) => /^artifact .* is notBuilt/.test(p));
  const rest = problems.filter((p) => !/^artifact .* is notBuilt/.test(p));
  const out = [...rest];
  if (artifacts.length > 0)
    out.splice(
      Math.min(1, out.length),
      0,
      `${artifacts.length} artifact(s) notBuilt: no release has been built from this commit`,
    );
  return out;
}

/** Replaces the single generated block in `doc`; throws unless there is exactly one pair. */
export function replaceBlock(doc: string, block: string): string {
  const begins = doc.split(BLOCK_BEGIN).length - 1;
  const ends = doc.split(BLOCK_END).length - 1;
  if (begins !== 1 || ends !== 1)
    throw new Error(`expected exactly one ${BLOCK_BEGIN} … ${BLOCK_END} block, found ${begins}/${ends}`);
  const start = doc.indexOf(BLOCK_BEGIN);
  const end = doc.indexOf(BLOCK_END) + BLOCK_END.length;
  if (end <= start) throw new Error('candidate block markers are out of order');
  return doc.slice(0, start) + block + doc.slice(end);
}

export function hasBlock(doc: string): boolean {
  return (
    doc.split(BLOCK_BEGIN).length === 2 &&
    doc.split(BLOCK_END).length === 2 &&
    doc.indexOf(BLOCK_BEGIN) < doc.indexOf(BLOCK_END)
  );
}

const TAG_RE = /cli-v\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?/g;
const DIGEST_RE = /sha256:[0-9a-f]{64}/g;
const SEMVER_RE = /(?<![\w.])v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?)(?![\w.]*\d)/g;

/** Document text with the generated block removed. */
export function outsideBlock(doc: string): string {
  if (!hasBlock(doc)) return doc;
  return doc.slice(0, doc.indexOf(BLOCK_BEGIN)) + doc.slice(doc.indexOf(BLOCK_END) + BLOCK_END.length);
}

/**
 * Candidate-specific values printed outside the block that disagree with the record: a
 * `cli-v…` tag other than `tagToBe` (or the frozen pre-release `buildTag`), a `sha256:` digest
 * the record does not name, or a bare version number other than `version` (or the build's).
 */
export function bodyDisagreements(doc: string, raw: unknown): string[] {
  const body = outsideBlock(doc);
  const rec = validateCandidate(raw).length === 0 ? (raw as CandidateFreeze) : null;
  const tag = rec?.tagToBe ?? null;
  const version = rec?.version ?? null;
  const buildTag = rec?.buildTag ?? null;
  const buildVersion = buildTag ? buildTag.replace(/^cli-v/, '') : null;
  const known = new Set<string>();
  if (rec) {
    for (const a of rec.artifacts) if (a.state === 'built') known.add(a.checksum);
    for (const b of rec.catalog.bundles) if (b.digest) known.add(b.digest);
  }
  const out: string[] = [];
  for (const m of body.matchAll(TAG_RE))
    if (m[0] !== tag && m[0] !== buildTag)
      out.push(`tag ${m[0]} disagrees with the record (${tag ?? 'no tag chosen'})`);
  for (const m of body.matchAll(DIGEST_RE))
    if (!known.has(m[0])) out.push(`digest ${m[0].slice(0, 19)}… is not in the record`);
  const stripped = body.replace(TAG_RE, ' ').replace(DIGEST_RE, ' ');
  for (const m of stripped.matchAll(SEMVER_RE))
    if (m[1] !== version && m[1] !== buildVersion)
      out.push(`version ${m[1]} disagrees with the record (${version ?? 'no version chosen'})`);
  return out;
}

/** True when the first lines of the document carry the draft banner (FR-020). */
export function hasDraftBanner(doc: string): boolean {
  return doc
    .split('\n')
    .slice(0, 6)
    .some((l) => l.includes(DRAFT_BANNER));
}
