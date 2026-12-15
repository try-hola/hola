/**
 * Read-only, anonymous GHCR evidence for spec 013 (research R13, FR-024/FR-031).
 *
 * For each reference it asks GHCR for an ANONYMOUS pull token, then sends HEAD to the
 * manifest (status + digest) and looks for a cosign signature three ways: the legacy
 * `sha256-<hex>.sig` tag, the OCI referrers API, and the referrers fallback tag
 * `sha256-<hex>` (cosign v3 attaches its Sigstore bundle as a referrer). Only GET/HEAD;
 * no credentials are ever sent, so the result is exactly what an anonymous host sees.
 */

export type Fetch = (url: string, init: { method: 'GET' | 'HEAD'; headers: Record<string, string> }) => Promise<{ status: number; headers: { get(name: string): string | null }; json(): Promise<unknown> }>;

export interface RefEvidence {
  ref: string;
  /** HTTP status of the anonymous manifest HEAD (0 = the token request itself failed). */
  manifestStatus: number;
  digest: string | null;
  signature: { sigTag: number | null; referrers: number | null; referrerSignatures: number; fallbackTag: number | null };
  signed: boolean;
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

export async function checkRef(fetchImpl: Fetch, ref: string): Promise<RefEvidence> {
  const { registry, repo, tag } = parseRef(ref);
  const none = { sigTag: null, referrers: null, referrerSignatures: 0, fallbackTag: null };
  const tok = await fetchImpl(`https://${registry}/token?scope=repository:${repo}:pull`, { method: 'GET', headers: {} });
  if (tok.status !== 200) return { ref, manifestStatus: 0, digest: null, signature: none, signed: false };
  const token = (await tok.json()) as { token?: string };
  const auth = { Authorization: `Bearer ${token.token ?? ''}` };
  const base = `https://${registry}/v2/${repo}`;

  const head = await fetchImpl(`${base}/manifests/${tag}`, { method: 'HEAD', headers: { ...auth, Accept: ACCEPT } });
  const digest = head.status === 200 ? head.headers.get('docker-content-digest') : null;
  if (!digest || !/^sha256:[0-9a-f]{64}$/.test(digest)) return { ref, manifestStatus: head.status, digest: null, signature: none, signed: false };

  const hex = digest.slice('sha256:'.length);
  const sigTag = (await fetchImpl(`${base}/manifests/sha256-${hex}.sig`, { method: 'HEAD', headers: { ...auth, Accept: ACCEPT } })).status;
  const refs = await fetchImpl(`${base}/referrers/${digest}`, { method: 'GET', headers: { ...auth, Accept: 'application/vnd.oci.image.index.v1+json' } });
  let referrerSignatures = 0;
  if (refs.status === 200) {
    const body = (await refs.json()) as { manifests?: { artifactType?: string }[] };
    referrerSignatures = (body.manifests ?? []).filter((m) => SIG_TYPES.some((t) => t.test(m.artifactType ?? ''))).length;
  }
  const fallbackTag = (await fetchImpl(`${base}/manifests/sha256-${hex}`, { method: 'HEAD', headers: { ...auth, Accept: ACCEPT } })).status;
  return {
    ref,
    manifestStatus: head.status,
    digest,
    signature: { sigTag, referrers: refs.status, referrerSignatures, fallbackTag },
    signed: sigTag === 200 || referrerSignatures > 0 || fallbackTag === 200,
  };
}

/** Every `refs.oci` in an apps `catalog.json`, in catalog order, de-duplicated. */
export function catalogRefs(catalog: unknown): string[] {
  const apps = (catalog as { apps?: { versions?: { refs?: { oci?: string } }[] }[] }).apps ?? [];
  const out: string[] = [];
  for (const a of apps) for (const v of a.versions ?? []) if (v.refs?.oci && !out.includes(v.refs.oci)) out.push(v.refs.oci);
  return out;
}

export const PLATFORM_REFS = ['ghcr.io/try-hola/server:latest', 'ghcr.io/try-hola/web:latest'];

export interface ArtifactTrust {
  schemaVersion: 1;
  checkedAt: string;
  checker: { command: string; anonymous: true };
  summary: { refs: number; anonymousPullable: number; signed: number };
  refs: RefEvidence[];
}

export async function artifactsCheck(refs: string[], deps: { fetch: Fetch; now: () => string; command: string }): Promise<ArtifactTrust> {
  const results: RefEvidence[] = [];
  for (const r of refs) results.push(await checkRef(deps.fetch, r));
  return {
    schemaVersion: 1,
    checkedAt: deps.now(),
    checker: { command: deps.command, anonymous: true },
    summary: { refs: results.length, anonymousPullable: results.filter((r) => r.manifestStatus === 200).length, signed: results.filter((r) => r.signed).length },
    refs: results,
  };
}
