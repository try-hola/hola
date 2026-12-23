/**
 * Read-only, anonymous GHCR evidence for spec 013 (research R13, FR-024/FR-031).
 *
 * For each reference it asks GHCR for an ANONYMOUS pull token, then sends HEAD to the
 * manifest (status + digest) and looks for a cosign signature three ways: the legacy
 * `sha256-<hex>.sig` tag, the OCI referrers API, and the referrers fallback tag
 * `sha256-<hex>` (cosign v3 attaches its Sigstore bundle as a referrer). Only GET/HEAD;
 * no credentials are ever sent, so the result is exactly what an anonymous host sees.
 *
 * Spec 023: it also counts the attestations attached to each reference by their
 * predicate type, and says whether the reference is on the frozen grandfather list.
 * This is PRESENCE only; nothing here checks who signed anything.
 */

import { ATTESTATION_PREDICATE_TYPES, GRANDFATHERED_OFFICIAL_BUNDLES, type GrandfatherEntry } from '@hola/shared';

export type Fetch = (
  url: string,
  init: { method: 'GET' | 'HEAD'; headers: Record<string, string> },
) => Promise<{ status: number; headers: { get(name: string): string | null }; json(): Promise<unknown> }>;

export interface RefEvidence {
  ref: string;
  /** HTTP status of the anonymous manifest HEAD (0 = the token request itself failed). */
  manifestStatus: number;
  digest: string | null;
  signature: {
    sigTag: number | null;
    referrers: number | null;
    referrerSignatures: number;
    fallbackTag: number | null;
  };
  signed: boolean;
  /** Attestation referrers present, by predicate type. Presence, never verification. */
  attestations: { sbom: number; scan: number; provenance: number };
  /**
   * Whether the attached referrers could be read at all (referrers API 200, or no
   * fallback-tag index, or a fallback-tag index that was read). When false the
   * counts above are zero because nothing was read, not because nothing is there.
   */
  attestationsReadable: boolean;
  /** On the frozen list of official bundles published before attestations. */
  grandfathered: boolean;
}

const PROVENANCE_PREDICATE = 'https://slsa.dev/provenance/v1';
const PREDICATE_ANNOTATION = 'dev.sigstore.bundle.predicateType';

interface Referrer {
  artifactType?: string;
  annotations?: Record<string, string>;
}

function countAttestations(manifests: Referrer[]): RefEvidence['attestations'] {
  const count = (type: string) => manifests.filter((m) => m.annotations?.[PREDICATE_ANNOTATION] === type).length;
  return {
    sbom: count(ATTESTATION_PREDICATE_TYPES.sbom),
    scan: count(ATTESTATION_PREDICATE_TYPES.scan),
    provenance: count(PROVENANCE_PREDICATE),
  };
}

const ACCEPT = [
  'application/vnd.oci.image.index.v1+json',
  'application/vnd.oci.image.manifest.v1+json',
  'application/vnd.docker.distribution.manifest.list.v2+json',
  'application/vnd.docker.distribution.manifest.v2+json',
].join(', ');

/** Signature artifact types cosign writes as referrers. */
const SIG_TYPES = [/^application\/vnd\.dev\.sigstore\.bundle/, /^application\/vnd\.dev\.cosign\.artifact\.sig/];

export function parseRef(ref: string): { registry: string; repo: string; tag: string } {
  const m = /^([^/]+)\/(.+?)(?::([^:/@]+))?(?:@(sha256:[0-9a-f]{64}))?$/.exec(ref);
  if (!m) throw new Error(`not an OCI reference: ${ref}`);
  return { registry: m[1]!, repo: m[2]!, tag: m[4] ?? m[3] ?? 'latest' };
}

export async function checkRef(
  fetchImpl: Fetch,
  ref: string,
  grandfatherList: readonly GrandfatherEntry[] = GRANDFATHERED_OFFICIAL_BUNDLES,
): Promise<RefEvidence> {
  const { registry, repo, tag } = parseRef(ref);
  const none = { sigTag: null, referrers: null, referrerSignatures: 0, fallbackTag: null };
  const absent = {
    attestations: { sbom: 0, scan: 0, provenance: 0 },
    attestationsReadable: false,
    grandfathered: false,
  };
  const tok = await fetchImpl(`https://${registry}/token?scope=repository:${repo}:pull`, {
    method: 'GET',
    headers: {},
  });
  if (tok.status !== 200) return { ref, manifestStatus: 0, digest: null, signature: none, signed: false, ...absent };
  const token = (await tok.json()) as { token?: string };
  const auth = { Authorization: `Bearer ${token.token ?? ''}` };
  const base = `https://${registry}/v2/${repo}`;

  const head = await fetchImpl(`${base}/manifests/${tag}`, { method: 'HEAD', headers: { ...auth, Accept: ACCEPT } });
  const digest = head.status === 200 ? head.headers.get('docker-content-digest') : null;
  if (!digest || !/^sha256:[0-9a-f]{64}$/.test(digest))
    return { ref, manifestStatus: head.status, digest: null, signature: none, signed: false, ...absent };

  const hex = digest.slice('sha256:'.length);
  const sigTag = (
    await fetchImpl(`${base}/manifests/sha256-${hex}.sig`, { method: 'HEAD', headers: { ...auth, Accept: ACCEPT } })
  ).status;
  const refs = await fetchImpl(`${base}/referrers/${digest}`, {
    method: 'GET',
    headers: { ...auth, Accept: 'application/vnd.oci.image.index.v1+json' },
  });
  let referrerSignatures = 0;
  let attached: Referrer[] = [];
  if (refs.status === 200) {
    attached = ((await refs.json()) as { manifests?: Referrer[] }).manifests ?? [];
    referrerSignatures = attached.filter((m) => SIG_TYPES.some((t) => t.test(m.artifactType ?? ''))).length;
  }
  const fallbackTag = (
    await fetchImpl(`${base}/manifests/sha256-${hex}`, { method: 'HEAD', headers: { ...auth, Accept: ACCEPT } })
  ).status;
  // GHCR answers 404 to the referrers API and serves the same index under the fallback tag.
  let attestationsReadable = refs.status === 200 || fallbackTag === 404;
  if (refs.status !== 200 && fallbackTag === 200) {
    const index = await fetchImpl(`${base}/manifests/sha256-${hex}`, {
      method: 'GET',
      headers: { ...auth, Accept: ACCEPT },
    });
    if (index.status === 200) {
      attached = ((await index.json()) as { manifests?: Referrer[] }).manifests ?? [];
      attestationsReadable = true;
    }
  }
  const tagged = ref.split('@')[0];
  return {
    ref,
    manifestStatus: head.status,
    digest,
    signature: { sigTag, referrers: refs.status, referrerSignatures, fallbackTag },
    signed: sigTag === 200 || referrerSignatures > 0 || fallbackTag === 200,
    attestations: countAttestations(attached),
    attestationsReadable,
    grandfathered: grandfatherList.some((e) => e.ref === tagged && e.digest === digest),
  };
}

type CatalogVersion = { version?: string; refs?: { oci?: string } };

/** Every `refs.oci` entry (published and version-gated), in catalog order, de-duplicated. */
export function catalogEntries(catalog: unknown): { ref: string; version: string }[] {
  const apps = (catalog as { apps?: { versions?: CatalogVersion[]; gatedVersions?: CatalogVersion[] }[] }).apps ?? [];
  const out = new Map<string, string>();
  for (const a of apps) {
    for (const v of [...(a.versions ?? []), ...(a.gatedVersions ?? [])]) {
      const ref = v.refs?.oci;
      if (ref && !out.has(ref)) out.set(ref, v.version ?? parseRef(ref).tag);
    }
  }
  return [...out].map(([ref, version]) => ({ ref, version }));
}

export function catalogRefs(catalog: unknown): string[] {
  return catalogEntries(catalog).map((e) => e.ref);
}

export const PLATFORM_REFS = ['ghcr.io/try-hola/server:latest', 'ghcr.io/try-hola/web:latest'];

export interface ArtifactTrust {
  schemaVersion: 2;
  checkedAt: string;
  checker: { command: string; anonymous: true };
  summary: {
    refs: number;
    anonymousPullable: number;
    signed: number;
    /** Catalog references (platform images excluded) with at least one of each type present. */
    sbomAttested: number;
    scanAttested: number;
    grandfathered: number;
    /** Presence over catalog references that are not grandfathered; percentages. */
    coverage: { eligible: number; sbom: number | 'n/a'; scan: number | 'n/a' };
    grandfatheredRefs: string[];
    missing: { ref: string; types: ('sbom' | 'scan')[] }[];
  };
  refs: RefEvidence[];
}

export async function artifactsCheck(
  refs: string[],
  deps: { fetch: Fetch; now: () => string; command: string; grandfathered?: readonly GrandfatherEntry[] },
): Promise<ArtifactTrust> {
  const results: RefEvidence[] = [];
  for (const r of refs) results.push(await checkRef(deps.fetch, r, deps.grandfathered));
  const catalog = results.filter((r) => !PLATFORM_REFS.includes(r.ref));
  const grandfathered = catalog.filter((r) => r.grandfathered);
  const eligible = catalog.filter((r) => !r.grandfathered);
  const percent = (kind: 'sbom' | 'scan') =>
    eligible.length === 0
      ? ('n/a' as const)
      : Math.floor((eligible.filter((r) => r.attestations[kind] > 0).length / eligible.length) * 100);
  return {
    schemaVersion: 2,
    checkedAt: deps.now(),
    checker: { command: deps.command, anonymous: true },
    summary: {
      refs: results.length,
      anonymousPullable: results.filter((r) => r.manifestStatus === 200).length,
      signed: results.filter((r) => r.signed).length,
      sbomAttested: catalog.filter((r) => r.attestations.sbom > 0).length,
      scanAttested: catalog.filter((r) => r.attestations.scan > 0).length,
      grandfathered: grandfathered.length,
      coverage: { eligible: eligible.length, sbom: percent('sbom'), scan: percent('scan') },
      grandfatheredRefs: grandfathered.map((r) => r.ref),
      missing: eligible
        .map((r) => ({ ref: r.ref, types: (['sbom', 'scan'] as const).filter((k) => r.attestations[k] === 0) }))
        .filter((m) => m.types.length > 0),
    },
    refs: results,
  };
}
