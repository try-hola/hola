import { catalogRefs } from '../artifacts/check';
import { canonicalFingerprint } from './fingerprint';
import { ARTIFACT_IDS } from './types';
import type { Bundle, CandidateFreeze } from './types';

export interface FreezeInput {
  /** Platform commit (40 hex). */
  commit: string;
  /** `x.y.z`, or null when the owner has not chosen a candidate version. */
  version: string | null;
  /** The published pre-release of `version` whose build is frozen (`cli-v<version>-rc.N`), if any. */
  buildTag?: string | null;
  /** try-hola/apps commit the catalog was read at (40 hex). */
  catalogCommit: string;
  /** Parsed apps `catalog.json`. */
  catalog: unknown;
  /** `YYYY-MM-DD`, supplied by the caller: this module never reads the clock. */
  frozenOn: string;
}

export const NOT_BUILT_REASON = 'no release built from this commit';
export const NO_VERSION_REASON = 'candidate version not chosen by the owner';
export const UNRESOLVED_DIGEST_REASON = 'not resolved: run candidate verify';

interface CatalogApp {
  id?: string;
  qualification?: { level?: string; assessedBy?: string; assessedAt?: string | null } | null;
  versions?: { version?: string; channel?: string; refs?: { oci?: string } }[];
}

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** One bundle per catalog version that has an OCI ref, sorted by app then version. */
export function bundlesOf(catalog: unknown): Bundle[] {
  const apps = ((catalog as { apps?: CatalogApp[] } | null)?.apps ?? []) as CatalogApp[];
  const known = new Set(catalogRefs(catalog));
  const out: Bundle[] = [];
  for (const a of apps) {
    const q = a.qualification;
    for (const v of a.versions ?? []) {
      const oci = v.refs?.oci;
      if (!a.id || !v.version || !oci || !known.has(oci)) continue;
      out.push({
        app: a.id,
        version: v.version,
        channel: v.channel === 'beta' ? 'beta' : 'stable',
        oci,
        digest: null,
        digestReason: UNRESOLVED_DIGEST_REASON,
        qualification:
          q && typeof q.level === 'string'
            ? { level: q.level, assessedBy: q.assessedBy ?? '', assessedAt: q.assessedAt ?? null }
            : null,
      });
    }
  }
  return out.sort((x, y) => cmp(x.app, y.app) || cmp(x.version, y.version));
}

/** Pure builder: the same inputs always give the same record. Always `verification: null`. */
export function buildFreeze(input: FreezeInput): CandidateFreeze {
  const draft: CandidateFreeze = {
    $schema: './candidate.schema.json',
    schemaVersion: 1,
    frozenOn: input.frozenOn,
    version: input.version,
    tagToBe: input.version === null ? null : `cli-v${input.version}`,
    ...(input.version === null ? { tagReason: NO_VERSION_REASON } : {}),
    ...(input.buildTag ? { buildTag: input.buildTag } : {}),
    platform: { repo: 'try-hola/hola', commit: input.commit },
    artifacts: [...ARTIFACT_IDS].map((id) => ({ id, state: 'notBuilt' as const, reason: NOT_BUILT_REASON })),
    catalog: { repo: 'try-hola/apps', commit: input.catalogCommit, bundles: bundlesOf(input.catalog) },
    fingerprint: '0'.repeat(64),
    verification: null,
  };
  return { ...draft, fingerprint: canonicalFingerprint(draft) };
}

/** The line `freeze` prints when a rewrite changes the identity, or null when it did not. */
export function fingerprintNotice(previous: CandidateFreeze | null, next: CandidateFreeze): string | null {
  if (!previous || previous.fingerprint === next.fingerprint) return null;
  return `fingerprint changed: evidence bound to ${previous.fingerprint} no longer counts`;
}

/**
 * Keeps the digests an earlier record pinned for bundles that are unchanged (same app, version
 * and OCI ref), so re-running `freeze` over a verified record is idempotent instead of looking
 * like an identity change. A bundle whose ref changed starts unresolved again.
 */
export function carryPinnedDigests(previous: CandidateFreeze | null, next: CandidateFreeze): CandidateFreeze {
  const prior = new Map<string, string>();
  for (const b of previous?.catalog?.bundles ?? []) {
    if (typeof b?.digest === 'string') prior.set(`${b.app}\u0000${b.version}\u0000${b.oci}`, b.digest);
  }
  if (prior.size === 0) return next;
  const bundles = next.catalog.bundles.map((b) => {
    const d = prior.get(`${b.app}\u0000${b.version}\u0000${b.oci}`);
    if (!d || b.digest !== null) return b;
    const pinned: Bundle = { ...b, digest: d };
    delete pinned.digestReason;
    return pinned;
  });
  const draft: CandidateFreeze = { ...next, catalog: { ...next.catalog, bundles } };
  return { ...draft, fingerprint: canonicalFingerprint(draft) };
}
