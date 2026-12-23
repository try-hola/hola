/**
 * Supply-chain attestation verification (spec 023): the decision logic, kept
 * pure. `RealBundleService` runs cosign and applies the policy; this module
 * builds the command, reads what cosign printed, and decides whether the
 * verified statements cover what the bundle actually runs.
 *
 * The verdict vocabulary is the signature's (`bundle-signature.ts`):
 * `verified`, `unsigned` (a determinate negative: missing, another identity, or
 * not covering an image), `unverifiable` (we could not find out). Only
 * `verified` statements are ever turned into evidence.
 */

import { parse as parseYaml } from 'yaml';
import {
  ATTESTATION_PREDICATE_TYPES,
  COSIGN_ATTESTATION_TYPES,
  SUPPLY_CHAIN_PLATFORMS,
  coerceScanSummary,
  imageKey,
  type AttestationKind,
  type AttestationVerdict,
  type BundleSignatureStatus,
  type ScanSummaryView,
  type SupplyChainImage,
} from '@hola/shared';
import type { SignatureTrust } from '../../config/catalog';
import { classifyCosignFailure, shellEscape } from './bundle-signature';

/** Same trust flags and credential handling as `buildCosignVerifyCommand`; output goes to a file. */
export function buildCosignVerifyAttestationCommand(
  pinnedRef: string,
  trust: SignatureTrust,
  kind: AttestationKind,
  outFile: string,
  opts: { dockerConfigDir?: string } = {},
): string {
  const args = ['cosign', 'verify-attestation', '--type', COSIGN_ATTESTATION_TYPES[kind]];
  if (trust.keyPath) {
    args.push('--key', shellEscape(trust.keyPath));
  } else {
    if (trust.identityRegexp) args.push('--certificate-identity-regexp', shellEscape(trust.identityRegexp));
    else args.push('--certificate-identity', shellEscape(trust.identity!));
    args.push('--certificate-oidc-issuer', shellEscape(trust.issuer!));
  }
  args.push(shellEscape(pinnedRef), '>', shellEscape(outFile));
  const prefix = opts.dockerConfigDir ? `DOCKER_CONFIG=${shellEscape(opts.dockerConfigDir)} ` : '';
  return prefix + args.join(' ');
}

const NO_ATTESTATION =
  /no matching attestations|no attestations (were )?found|none of the attestations matched the predicate type/i;

/**
 * A `cosign verify-attestation` failure as a verdict: its "nothing matched"
 * messages are determinate (`unsigned`); everything else is classified exactly
 * as a signature failure is. The signature's own classifier is left unchanged.
 */
export function classifyAttestationFailure(message: string): {
  status: Exclude<BundleSignatureStatus, 'verified'>;
  reason: string;
} {
  const base = classifyCosignFailure(message);
  const excerpt = (message || '').trim().slice(0, 300) || 'no output';
  if (NO_ATTESTATION.test(message) && !/not installed/.test(base.reason)) {
    return {
      status: 'unsigned',
      reason: `the registry holds no attestation of this type over this digest that the configured trust root accepts: ${excerpt}`,
    };
  }
  return { status: base.status, reason: base.reason.replace(/signature/g, 'attestation') };
}

export type Statement = { predicateType: string; predicate: unknown };

/**
 * The statements in cosign's output (one DSSE envelope per line) that are about
 * THIS bundle digest and THIS predicate type. `parsed` counts the lines that
 * were envelopes at all, to tell "nothing about this digest" from noise.
 */
export function parseAttestationEnvelopes(
  text: string,
  digest: string,
  predicateType: string,
): { statements: Statement[]; parsed: number } {
  const hex = digest.replace(/^sha256:/, '');
  const statements: Statement[] = [];
  let parsed = 0;
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      const envelope = JSON.parse(line) as { payload?: unknown };
      if (typeof envelope?.payload !== 'string') continue;
      const s = JSON.parse(Buffer.from(envelope.payload, 'base64').toString('utf8')) as {
        _type?: unknown;
        predicateType?: unknown;
        predicate?: unknown;
        subject?: unknown;
      };
      parsed++;
      if (typeof s._type !== 'string' || !s._type.startsWith('https://in-toto.io/Statement/')) continue;
      if (s.predicateType !== predicateType) continue;
      const subjects = Array.isArray(s.subject) ? (s.subject as Array<{ digest?: { sha256?: unknown } }>) : [];
      if (!subjects.some((x) => x?.digest?.sha256 === hex)) continue;
      statements.push({ predicateType, predicate: s.predicate });
    } catch {
      /* not an envelope */
    }
  }
  return { statements, parsed };
}

export type ComposeImage = { service: string; ref?: string; key?: string; built: boolean };

/**
 * Every service of the bundle's compose with the image it runs, profile-gated
 * services included. Undefined when the file cannot be read as a compose
 * document. `include:` pulls in services this file does not show, so it is
 * reported as an uncoverable entry rather than ignored.
 */
export function composeImages(yamlText: string): ComposeImage[] | undefined {
  let doc: unknown;
  try {
    doc = parseYaml(yamlText, { merge: true });
  } catch {
    return undefined;
  }
  if (!doc || typeof doc !== 'object') return undefined;
  const { services, include } = doc as { services?: unknown; include?: unknown };
  if (services !== undefined && (services === null || typeof services !== 'object')) return undefined;
  const map = (services ?? {}) as Record<string, unknown>;
  const out: ComposeImage[] = [];
  const imageOf = (name: string, seen: Set<string>): { ref?: string; built: boolean } => {
    const svc = (map[name] ?? {}) as { image?: unknown; build?: unknown; extends?: unknown };
    const built = svc.build !== undefined;
    if (typeof svc.image === 'string') return { ref: svc.image, built };
    // A same-file `extends` inherits the image; one naming a file is not followed.
    const ext = svc.extends;
    const parent =
      typeof ext === 'string'
        ? ext
        : ext && typeof ext === 'object' && !('file' in ext)
          ? (ext as { service?: unknown }).service
          : undefined;
    if (typeof parent !== 'string' || seen.has(parent)) return { built };
    seen.add(parent);
    const inherited = imageOf(parent, seen);
    return { ref: inherited.ref, built: built || inherited.built };
  };
  for (const service of Object.keys(map)) {
    const { ref, built } = imageOf(service, new Set([service]));
    // A locally built image is not the one that was inventoried, whatever it is tagged.
    out.push({ service, ref, built, key: ref && !built ? imageKey(ref) : undefined });
  }
  if (include !== undefined) out.push({ service: '(include)', built: false });
  return out;
}

/** What one `verify-attestation` run established. */
export type AttestationOutcome =
  | { ok: true; statements: Statement[] }
  | { ok: false; status: Exclude<BundleSignatureStatus, 'verified'>; reason: string };

export type SbomDocument = { key: string; platform: string; json: string };

/** The platform an SPDX image document describes, from its CONTAINER package's purl. */
function sbomIdentity(predicate: unknown): { key: string; platform: string } | undefined {
  const doc = predicate as { name?: unknown; packages?: unknown } | null;
  if (!doc || typeof doc.name !== 'string' || !Array.isArray(doc.packages)) return undefined;
  const key = imageKey(doc.name);
  if (!key) return undefined;
  for (const pkg of doc.packages as Array<{ primaryPackagePurpose?: unknown; externalRefs?: unknown }>) {
    if (pkg?.primaryPackagePurpose !== 'CONTAINER' || !Array.isArray(pkg.externalRefs)) continue;
    for (const ref of pkg.externalRefs as Array<{ referenceType?: unknown; referenceLocator?: unknown }>) {
      if (ref?.referenceType !== 'purl' || typeof ref.referenceLocator !== 'string') continue;
      const arch = /[?&]arch=([a-z0-9]+)/.exec(ref.referenceLocator)?.[1];
      const platform = arch ? `linux/${arch}` : undefined;
      if (platform && SUPPLY_CHAIN_PLATFORMS.includes(platform)) return { key, platform };
    }
  }
  return undefined;
}

/** The newest attested scan summary that is about this bundle. */
function selectSummary(statements: Statement[], digest: string): { summary?: ScanSummaryView; problem?: string } {
  let summary: ScanSummaryView | undefined;
  let problem = 'the scan attestation carries a malformed scan summary';
  for (const s of statements) {
    const result = (s.predicate as { scanner?: { result?: unknown } } | null)?.scanner?.result;
    const view = coerceScanSummary(result);
    if (!view) continue;
    if ((result as { bundle?: { digest?: unknown } }).bundle?.digest !== digest) {
      problem = 'the attested scan summary names another bundle digest';
      continue;
    }
    if (!summary || view.scannedAt > summary.scannedAt) summary = view;
  }
  return summary ? { summary } : { problem };
}

export type SupplyChainEvaluation = {
  sbom: AttestationVerdict;
  scan: AttestationVerdict;
  images: SupplyChainImage[];
  /** Present only when the scan verdict is `verified`. */
  summary?: ScanSummaryView;
  /** One verified document per covered image and platform; empty unless the SBOM verdict is `verified`. */
  sbomDocuments: SbomDocument[];
};

export function verdict(kind: AttestationKind, status: BundleSignatureStatus, reason: string): AttestationVerdict {
  return { kind, status, reason, predicateType: ATTESTATION_PREDICATE_TYPES[kind] };
}

const describeImage = (i: ComposeImage) =>
  i.key
    ? `${i.ref} (service ${i.service})`
    : i.service === '(include)'
      ? 'the services added by `include:`'
      : `service ${i.service} (${i.built ? 'built locally' : i.ref ? `${i.ref} is not pinned by digest` : 'no image'})`;

/**
 * Turn the two cosign outcomes into verdicts, against the images the compose
 * runs. The platforms an image must be covered on are those either verified
 * attestation lists for it (at least one).
 */
export function evaluateSupplyChain(args: {
  digest: string;
  images: ComposeImage[];
  sbom: AttestationOutcome;
  scan: AttestationOutcome;
  trustDescription: string;
}): SupplyChainEvaluation {
  const { digest, images, sbom, scan, trustDescription } = args;

  const documents = new Map<string, SbomDocument>();
  if (sbom.ok) {
    for (const s of sbom.statements) {
      const id = sbomIdentity(s.predicate);
      const at = id && `${id.key}#${id.platform}`;
      if (id && at && !documents.has(at)) documents.set(at, { ...id, json: JSON.stringify(s.predicate) });
    }
  }
  const selected = scan.ok ? selectSummary(scan.statements, digest) : {};
  const summary = selected.summary;

  const sbomGaps: string[] = [];
  const scanGaps: string[] = [];
  const covered: SupplyChainImage[] = [];
  for (const image of images) {
    if (!image.key || !image.ref) {
      sbomGaps.push(describeImage(image));
      scanGaps.push(describeImage(image));
      continue;
    }
    const sbomPlatforms = SUPPLY_CHAIN_PLATFORMS.filter((p) => documents.has(`${image.key}#${p}`));
    const scanPlatforms = SUPPLY_CHAIN_PLATFORMS.filter((p) =>
      summary?.images.some((i) => i.platform === p && imageKey(i.ref) === image.key),
    );
    const required = SUPPLY_CHAIN_PLATFORMS.filter((p) => sbomPlatforms.includes(p) || scanPlatforms.includes(p));
    const missing = (have: string[]) =>
      required.length === 0
        ? describeImage(image)
        : required
            .filter((p) => !have.includes(p))
            .map((p) => `${describeImage(image)} on ${p}`)
            .join(', ');
    const sbomGap = missing(sbomPlatforms);
    const scanGap = missing(scanPlatforms);
    if (sbomGap) sbomGaps.push(sbomGap);
    if (scanGap) scanGaps.push(scanGap);
    covered.push({
      service: image.service,
      ref: image.ref,
      digest: image.key.slice(image.key.lastIndexOf('@') + 1),
      platforms: required,
      coverage: { sbom: sbomPlatforms, scan: scanPlatforms.length > 0 && !scanGap },
      sbomAvailable: false,
    });
  }
  if (images.length === 0) {
    sbomGaps.push('the compose file names no image');
    scanGaps.push('the compose file names no image');
  }

  const judge = (kind: AttestationKind, outcome: AttestationOutcome, gaps: string[], problem?: string) => {
    if (!outcome.ok) return verdict(kind, outcome.status, outcome.reason);
    if (outcome.statements.length === 0) {
      return verdict(kind, 'unsigned', 'no attestation of this type is about this bundle digest');
    }
    if (problem) return verdict(kind, 'unsigned', problem);
    if (gaps.length > 0) return verdict(kind, 'unsigned', `not covered by the attestations: ${gaps.join('; ')}`);
    return verdict(kind, 'verified', `attestation verified against ${trustDescription}`);
  };
  const sbomVerdict = judge('sbom', sbom, sbomGaps);
  const scanVerdict = judge('scan', scan, scanGaps, selected.problem);
  const sbomVerified = sbomVerdict.status === 'verified';

  return {
    sbom: sbomVerdict,
    scan: scanVerdict,
    images: covered.map((i) => ({ ...i, sbomAvailable: sbomVerified && i.coverage.sbom.length > 0 })),
    ...(scanVerdict.status === 'verified' && summary ? { summary } : {}),
    sbomDocuments: sbomVerified ? [...documents.values()] : [],
  };
}

export function describeSupplyChainRefusal(
  ociRef: string,
  sbom: AttestationVerdict,
  scan: AttestationVerdict,
  origin: string,
): string {
  const one = (v: AttestationVerdict) => `${v.kind} is ${v.status} (${v.reason.replace(/\.$/, '')})`;
  return (
    `SUPPLY_CHAIN_VERIFICATION_FAILED: ${ociRef} is missing verified supply-chain attestations: ` +
    `${one(sbom)}; ${one(scan)}. Refused under ${origin}.`
  );
}
