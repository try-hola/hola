/**
 * Catalog supply-chain attestations (spec 023): the shared vocabulary of the
 * server, the CLI, the dashboard and the release tooling.
 *
 * The official publishing workflow attests, against each bundle digest, one SPDX
 * SBOM per pinned image and platform and one scan summary. The server verifies
 * them with the trust root that judges the bundle signature and records one
 * verdict per type, using the signature's own three states.
 */

import type { BundleSignatureStatus, SignaturePolicySource, TrustSource } from './index';

export type AttestationKind = 'sbom' | 'scan';

export const ATTESTATION_KINDS: readonly AttestationKind[] = ['sbom', 'scan'];

/** in-toto `predicateType` of each attestation kind. */
export const ATTESTATION_PREDICATE_TYPES: Record<AttestationKind, string> = {
  sbom: 'https://spdx.dev/Document',
  scan: 'https://cosign.sigstore.dev/attestation/vuln/v1',
};

/** The `cosign attest|verify-attestation --type` name of each kind. */
export const COSIGN_ATTESTATION_TYPES: Record<AttestationKind, string> = {
  sbom: 'spdxjson',
  scan: 'vuln',
};

export const SCAN_SUMMARY_SCHEMA_ID = 'https://github.com/try-hola/apps/schemas/scan-summary.v1.json';

/** The platforms Hola runs on; the only ones inventoried and scanned. */
export const SUPPLY_CHAIN_PLATFORMS: readonly string[] = ['linux/amd64', 'linux/arm64'];

export type AttestationVerdict = {
  kind: AttestationKind;
  status: BundleSignatureStatus;
  /** Why — always present, plain language (never claims more than `status`). */
  reason: string;
  predicateType: string;
};

export type SupplyChainImage = {
  service: string;
  ref: string;
  digest: string;
  platforms: string[];
  coverage: { sbom: string[]; scan: boolean };
  sbomAvailable: boolean;
};

export type SeverityCounts = { critical: number; high: number; medium: number; low: number; unknown: number };

export type ScanSummaryImage = {
  service: string;
  ref: string;
  platform: string;
  counts: SeverityCounts;
  fixable: { critical: number; high: number };
  fixableIds: { critical: string[]; high: string[] };
  upstreamSignature: 'verified' | 'not-declared' | 'failed';
};

/**
 * Why a waived finding cannot affect the app as packaged: the VEX justification
 * vocabulary (contract amendment A2, spec 024). Reviewed with the waiver.
 */
export type NotAffectedJustification =
  | 'component_not_present'
  | 'vulnerable_code_not_present'
  | 'vulnerable_code_not_in_execute_path'
  | 'vulnerable_code_cannot_be_controlled_by_adversary'
  | 'inline_mitigations_already_exist';

export const NOT_AFFECTED_JUSTIFICATIONS: readonly NotAffectedJustification[] = [
  'component_not_present',
  'vulnerable_code_not_present',
  'vulnerable_code_not_in_execute_path',
  'vulnerable_code_cannot_be_controlled_by_adversary',
  'inline_mitigations_already_exist',
];

/**
 * A waiver the scan applied. `reason` and `issue` are copied from the catalog's
 * reviewed `security/waivers.json` by summaries that carry them (contract
 * amendment A1, scan-summary.md); older summaries have neither. `notAffected`
 * likewise (amendment A2, spec 024).
 */
export type ScanWaiver = {
  id: string;
  repository: string;
  expires: string;
  reason?: string;
  issue?: string;
  notAffected?: NotAffectedJustification;
};

/**
 * Which of the advisory ids the scan considered a pinned snapshot of CISA's Known
 * Exploited Vulnerabilities catalog lists (contract amendment A2, spec 024).
 * Absent means "not recorded", never "not exploited".
 */
export type KevRecord = { catalogVersion: string; dateReleased: string; sha256: string; exploited: string[] };

export type ScanSummaryView = {
  scanner: { name: string; version: string };
  db: { ref: string; updatedAt: string };
  scannedAt: string;
  images: ScanSummaryImage[];
  waivers: ScanWaiver[];
  /** Present only in summaries that carry the record (amendment A2). */
  kev?: KevRecord;
};

export type BundleSupplyChainRecord = {
  sbom: AttestationVerdict;
  scan: AttestationVerdict;
  /** Published before attestations were required (frozen list, official only). */
  grandfathered: boolean;
  /** Attestations were required of this bundle (official, not grandfathered, policy `required`). */
  required: boolean;
  digest?: string;
  trustSource: TrustSource;
  /** Server-internal, never served by the API. */
  trustFingerprint?: string;
  images: SupplyChainImage[];
  /** Present only when `scan.status === 'verified'`. */
  summary?: ScanSummaryView;
  policy: 'none' | 'optional' | 'required';
  policySource?: SignaturePolicySource;
  fromCache: boolean;
  checkedAt: string;
};

export type DeploymentSupplyChain =
  | (Omit<BundleSupplyChainRecord, 'trustFingerprint'> & { trustChanged: boolean; uncoveredImages: string[] })
  | { status: 'not-recorded' };

/** One frozen grandfather-list entry: an official bundle published before attestations. */
export type GrandfatherEntry = { ref: string; version: string; digest: string };

// --- Image identity ---------------------------------------------------------

/**
 * The identity of a digest-pinned image reference: `<registry>/<path>@sha256:…`
 * with Docker Hub short names written out. The tag is not part of it (the digest
 * identifies the content). Undefined when the reference is not pinned by digest.
 */
export function imageKey(ref: string): string | undefined {
  const m = /^([^@\s$]+)@(sha256:[0-9a-f]{64})$/.exec(ref.trim());
  if (!m) return undefined;
  let repo = m[1]!;
  const slash = repo.lastIndexOf('/');
  const colon = repo.lastIndexOf(':');
  if (colon > slash) repo = repo.slice(0, colon);
  const first = repo.split('/')[0]!;
  const hasRegistry = repo.includes('/') && (first.includes('.') || first.includes(':') || first === 'localhost');
  if (!hasRegistry) repo = `docker.io/${repo.includes('/') ? repo : `library/${repo}`}`;
  repo = repo.replace(/^(index\.docker\.io|registry-1\.docker\.io)\//, 'docker.io/');
  if (/^docker\.io\/[^/]+$/.test(repo)) repo = repo.replace('docker.io/', 'docker.io/library/');
  return `${repo}@${m[2]}`;
}

// --- Scan summary coercion ---------------------------------------------------

const DIGEST = /^sha256:[0-9a-f]{64}$/;
/** An advisory identifier (CVE, GHSA, distro ids): one token, never free text. */
const ADVISORY_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;
/** A waiver's reviewed reason: 20–500 characters (the waiver schema's bounds), no control characters. */
// eslint-disable-next-line no-control-regex
const WAIVER_REASON = /^[^\u0000-\u001f\u007f-\u009f]{20,500}$/u;
/** A waiver's tracking issue: a try-hola GitHub URL, printable ASCII, at most 200 characters. */
const WAIVER_ISSUE = /^https:\/\/github\.com\/try-hola\/[!-~]+$/;
const isWaiverIssue = (value: unknown): value is string =>
  typeof value === 'string' && value.length <= 200 && WAIVER_ISSUE.test(value);
const KEV_CATALOG_VERSION = /^[0-9A-Za-z._-]{1,32}$/;
const KEV_DATE = /^\d{4}-\d{2}-\d{2}[0-9A-Za-z:.+-]{0,54}$/;
const SHA256_HEX = /^[0-9a-f]{64}$/;

class Invalid extends Error {}

function obj(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Invalid();
  const r = value as Record<string, unknown>;
  if (Object.keys(r).some((k) => !keys.includes(k))) throw new Invalid();
  return r;
}

function str(value: unknown, max = 512): string {
  if (typeof value !== 'string' || !value || value.length > max) throw new Invalid();
  return value;
}

function count(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) throw new Invalid();
  return value;
}

function list(value: unknown): unknown[] {
  if (!Array.isArray(value) || value.length > 10000) throw new Invalid();
  return value;
}

function advisoryId(value: unknown): string {
  const id = str(value, 64);
  if (!ADVISORY_ID.test(id)) throw new Invalid();
  return id;
}

function appliedWaiver(value: unknown): ScanWaiver {
  const e = obj(value, ['id', 'repository', 'expires', 'reason', 'issue', 'notAffected']);
  const w: ScanWaiver = { id: advisoryId(e.id), repository: str(e.repository), expires: str(e.expires, 32) };
  // Optional, but never half-understood: present and malformed drops the summary like any other field.
  if (e.reason !== undefined) {
    if (typeof e.reason !== 'string' || !WAIVER_REASON.test(e.reason)) throw new Invalid();
    w.reason = e.reason;
  }
  if (e.issue !== undefined) {
    if (!isWaiverIssue(e.issue)) throw new Invalid();
    w.issue = e.issue;
  }
  if (e.notAffected !== undefined) {
    if (!NOT_AFFECTED_JUSTIFICATIONS.includes(e.notAffected as NotAffectedJustification)) throw new Invalid();
    w.notAffected = e.notAffected as NotAffectedJustification;
  }
  return w;
}

function kevRecord(value: unknown): KevRecord {
  const k = obj(value, ['catalogVersion', 'dateReleased', 'sha256', 'exploited']);
  const catalogVersion = str(k.catalogVersion, 32);
  const dateReleased = str(k.dateReleased, 64);
  const sha256 = str(k.sha256, 64);
  if (!KEV_CATALOG_VERSION.test(catalogVersion) || !KEV_DATE.test(dateReleased) || !SHA256_HEX.test(sha256)) {
    throw new Invalid();
  }
  const exploited = list(k.exploited).map(advisoryId);
  if (new Set(exploited).size !== exploited.length) throw new Invalid();
  return { catalogVersion, dateReleased, sha256, exploited };
}

function summaryImage(value: unknown): ScanSummaryImage {
  const r = obj(value, [
    'service',
    'ref',
    'digest',
    'platform',
    'sbomName',
    'counts',
    'fixable',
    'fixableIds',
    'upstreamSignature',
  ]);
  if (!DIGEST.test(str(r.digest))) throw new Invalid();
  str(r.sbomName);
  const c = obj(r.counts, ['critical', 'high', 'medium', 'low', 'unknown']);
  const counts = {
    critical: count(c.critical),
    high: count(c.high),
    medium: count(c.medium),
    low: count(c.low),
    unknown: count(c.unknown),
  };
  const f = obj(r.fixable, ['critical', 'high']);
  const fixable = { critical: count(f.critical), high: count(f.high) };
  const ids = obj(r.fixableIds, ['critical', 'high']);
  const fixableIds = { critical: list(ids.critical).map(advisoryId), high: list(ids.high).map(advisoryId) };
  for (const s of ['critical', 'high'] as const) {
    if (fixable[s] > counts[s]) throw new Invalid();
    if (fixableIds[s].length > 0 !== fixable[s] > 0) throw new Invalid();
  }
  const upstream = r.upstreamSignature;
  if (upstream !== 'verified' && upstream !== 'not-declared' && upstream !== 'failed') throw new Invalid();
  return {
    service: str(r.service),
    ref: str(r.ref),
    platform: str(r.platform, 64),
    counts,
    fixable,
    fixableIds,
    upstreamSignature: upstream,
  };
}

/**
 * Narrow a `scan-summary.v1` object. Any violation drops the WHOLE summary: a
 * partly-understood scan result is not evidence.
 */
export function coerceScanSummary(raw: unknown): ScanSummaryView | undefined {
  try {
    const r = obj(raw, ['schema', 'bundle', 'scanner', 'db', 'scannedAt', 'images', 'waivers', 'gate', 'kev']);
    if (r.schema !== SCAN_SUMMARY_SCHEMA_ID) return undefined;
    const bundle = obj(r.bundle, ['ref', 'version', 'digest']);
    str(bundle.ref);
    str(bundle.version);
    if (!DIGEST.test(str(bundle.digest))) return undefined;
    const scanner = obj(r.scanner, ['name', 'version']);
    const db = obj(r.db, ['ref', 'updatedAt']);
    const gate = obj(r.gate, ['result', 'blocking']);
    // A failing gate publishes nothing, so an attested summary always passed.
    if (gate.result !== 'pass') return undefined;
    list(gate.blocking);
    const view: ScanSummaryView = {
      scanner: { name: str(scanner.name, 64), version: str(scanner.version, 64) },
      db: { ref: str(db.ref), updatedAt: str(db.updatedAt, 64) },
      scannedAt: str(r.scannedAt, 64),
      images: list(r.images).map(summaryImage),
      waivers: list(r.waivers).map(appliedWaiver),
    };
    // Optional (amendment A2), but never half-understood: present and malformed drops the summary.
    if (r.kev !== undefined) view.kev = kevRecord(r.kev);
    return view;
  } catch (error) {
    if (error instanceof Invalid) return undefined;
    throw error;
  }
}

// --- One text vocabulary for the CLI and the dashboard -----------------------

/** Only `verified` ever says verified; `unverifiable` is not a failure. */
export const ATTESTATION_WORD: Record<BundleSignatureStatus, string> = {
  verified: 'verified',
  unsigned: 'not verified',
  unverifiable: 'could not be checked',
};

export const SUPPLY_CHAIN_TEXT = {
  grandfathered: 'Published before supply-chain attestations (grandfathered)',
  notRecorded: 'Not recorded (installed before supply-chain verification)',
  notChecked: 'Not checked: verification is disabled on this server',
  trustChanged: 'Trust configuration changed since this verdict was recorded',
} as const;

export function supplyChainHeadline(record: Pick<BundleSupplyChainRecord, 'sbom' | 'scan' | 'policy'>): string {
  if (record.policy === 'none') return SUPPLY_CHAIN_TEXT.notChecked;
  return `SBOM ${ATTESTATION_WORD[record.sbom.status]}, scan ${ATTESTATION_WORD[record.scan.status]}`;
}

export function scanLine(summary: ScanSummaryView): string {
  return `Scanned ${summary.scannedAt.slice(0, 10)} with ${summary.scanner.name} ${summary.scanner.version}, DB ${summary.db.updatedAt}`;
}

export function severityText(image: Pick<ScanSummaryImage, 'counts' | 'fixable'>): string {
  const { counts, fixable } = image;
  return (
    `CRITICAL ${counts.critical} (${fixable.critical} fixable) · HIGH ${counts.high} (${fixable.high} fixable) · ` +
    `MEDIUM ${counts.medium} · LOW ${counts.low}`
  );
}

export function waiverText(w: ScanWaiver): string {
  return `${w.id} (${w.repository}, until ${w.expires})`;
}

/** The waiver's tracking issue, only when it is a try-hola GitHub URL (what every surface may link to). */
export function waiverIssueUrl(w: Pick<ScanWaiver, 'issue'>): string | undefined {
  return isWaiverIssue(w.issue) ? w.issue : undefined;
}

export function uncoveredText(ref: string): string {
  return `Not covered by the bundle's attestations: ${ref}`;
}

/** The scan results for one image (the same digest), across its platforms. */
export function summaryImagesFor(summary: ScanSummaryView | undefined, ref: string): ScanSummaryImage[] {
  const key = imageKey(ref);
  if (!summary || !key) return [];
  return summary.images.filter((i) => imageKey(i.ref) === key);
}

export type SupplyChainImageRow = {
  service: string;
  ref: string;
  digest: string;
  platforms: string[];
  /** Platforms whose verified SBOM can be downloaded. */
  sbomPlatforms: string[];
  /** Attested counts, platforms with identical counts merged; empty without a verified scan. */
  scan: Array<{ platforms: string[]; counts: string }>;
};

/** What every surface lists per image. Counts come only from `summary`, i.e. a verified scan. */
export function supplyChainImageRows(
  record: Pick<BundleSupplyChainRecord, 'images' | 'summary'>,
): SupplyChainImageRow[] {
  return record.images.map((image) => {
    const byText = new Map<string, string[]>();
    for (const s of summaryImagesFor(record.summary, image.ref)) {
      // One entry per service in the summary; the same image in two services is one row each.
      if (s.service !== image.service) continue;
      const text = severityText(s);
      byText.set(text, [...(byText.get(text) ?? []), s.platform]);
    }
    return {
      service: image.service,
      ref: image.ref,
      digest: image.digest,
      platforms: image.platforms,
      sbomPlatforms: image.sbomAvailable ? image.coverage.sbom : [],
      scan: [...byText].map(([counts, platforms]) => ({ platforms, counts })),
    };
  });
}
