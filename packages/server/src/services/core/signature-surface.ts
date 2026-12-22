/**
 * Spec 013 — how a recorded bundle-signature verdict is served.
 *
 * The verdict belongs to the RELEASE it was recorded on (install/promote); the
 * deployment surfaces show the active release's. Serving adds one computed
 * fact, `trustChanged`: the trust root that would judge this bundle today is
 * not the one that judged it then (rotated operator identity, operator trust
 * added or removed, a new official root). The fingerprint itself is never
 * served.
 */

import {
  imageKey,
  type BundleSignatureRecord,
  type BundleSupplyChainRecord,
  type CatalogSourceSignatureTrust,
  type DeploymentSignature,
  type DeploymentSupplyChain,
} from '@hola/shared';
import { composeImages } from './bundle-supply-chain';
import {
  catalogConfig,
  type SignaturePolicy,
  type SignaturePolicySource,
  type SignatureTrust,
} from '../../config/catalog';
import { OFFICIAL_SOURCE_ID, OFFICIAL_TRUST, type OfficialTrust } from '../../config/official-trust';
import {
  describeTrust,
  isTrustConfigured,
  resolveEffectiveSignaturePolicy,
  trustFingerprint,
} from './bundle-signature';

/** The trust configuration in force now. Injectable for tests. */
export interface CurrentTrust {
  envTrust: SignatureTrust;
  official?: OfficialTrust;
  /** The configured HOLA_SIGNATURE_POLICY reading; absent leaves the policy unreported. */
  policy?: SignaturePolicy;
  policySource?: SignaturePolicySource;
}

export function currentTrust(): CurrentTrust {
  return {
    envTrust: catalogConfig.signatureTrust,
    official: OFFICIAL_TRUST,
    policy: catalogConfig.signaturePolicy,
    policySource: catalogConfig.signaturePolicySource,
  };
}

/**
 * The effective policy for a source's bundles, as the catalog-source surface
 * reports it. For the official source this is the policy for refs in the
 * official namespace — the only ones the official root (and so the official
 * default) applies to.
 */
function sourcePolicy(
  official: boolean,
  now: CurrentTrust,
): Pick<CatalogSourceSignatureTrust, 'policy' | 'policySource'> {
  if (!now.policy) return {};
  const eff = resolveEffectiveSignaturePolicy({ policy: now.policy, source: now.policySource ?? 'operator', official });
  return { policy: eff.policy, policySource: eff.source };
}

function policySentence(p: Pick<CatalogSourceSignatureTrust, 'policy' | 'policySource'>): string {
  if (!p.policy) return '';
  const origin =
    p.policySource === 'default'
      ? 'the server default, HOLA_SIGNATURE_POLICY is unset'
      : 'set by the operator in HOLA_SIGNATURE_POLICY';
  return ` Signature policy: ${p.policy} (${origin}).`;
}

function officialFingerprints(official: OfficialTrust): Set<string> {
  return new Set([
    trustFingerprint({ identity: official.stableIdentity, issuer: official.issuer }),
    trustFingerprint({ identityRegexp: official.prereleaseIdentityRegexp, issuer: official.issuer }),
  ]);
}

/** Would the trust root that judged `record` judge it the same way today? */
export function trustChangedSince(
  record: Pick<BundleSignatureRecord, 'trustSource' | 'trustFingerprint' | 'policy'>,
  now: CurrentTrust,
): boolean {
  switch (record.trustSource) {
    case 'official':
      return (
        !now.official || !record.trustFingerprint || !officialFingerprints(now.official).has(record.trustFingerprint)
      );
    case 'operator':
      return !isTrustConfigured(now.envTrust) || trustFingerprint(now.envTrust) !== record.trustFingerprint;
    case 'none':
      // Nothing judged it; trust has changed if the operator has since configured some.
      return record.policy !== 'none' && isTrustConfigured(now.envTrust);
  }
}

/** A recorded verdict as any API response carries it: without the internal fingerprint. */
export function servedBundleSignature(record: BundleSignatureRecord): Omit<BundleSignatureRecord, 'trustFingerprint'> {
  const { trustFingerprint: _fp, ...served } = record;
  void _fp;
  return served;
}

/**
 * A response that carries a `bundleSignature` (the catalog version detail, a
 * draft, a finalized manifest), with that verdict served. The fingerprint is
 * server-internal everywhere (contracts/api-deployment-signature.md), not only
 * on the deployment API; the stored records keep it, which is what
 * `trustChanged` compares against (hola#665).
 */
export function withServedBundleSignature<T extends { bundleSignature?: BundleSignatureRecord }>(holder: T): T {
  if (!holder.bundleSignature) return holder;
  return { ...holder, bundleSignature: servedBundleSignature(holder.bundleSignature) };
}

/** The API shape for a release's recorded verdict (or `not-recorded`). */
export function toDeploymentSignature(
  record: BundleSignatureRecord | undefined,
  now: CurrentTrust = currentTrust(),
): DeploymentSignature {
  if (!record) return { status: 'not-recorded' };
  return { ...servedBundleSignature(record), trustChanged: trustChangedSince(record, now) };
}

/**
 * A supply-chain record (spec 023) as any response carries it: no trust
 * fingerprint, and no counts or SBOM availability unless the matching verdict is
 * `verified`, whatever the stored record says.
 */
export function servedBundleSupplyChain(
  record: BundleSupplyChainRecord,
): Omit<BundleSupplyChainRecord, 'trustFingerprint'> {
  const { trustFingerprint: _fp, summary, ...served } = record;
  void _fp;
  return {
    ...served,
    images: served.images.map((i) => ({ ...i, sbomAvailable: i.sbomAvailable && served.sbom.status === 'verified' })),
    ...(summary && served.scan.status === 'verified' ? { summary } : {}),
  };
}

export function withServedBundleSupplyChain<T extends { bundleSupplyChain?: BundleSupplyChainRecord }>(holder: T): T {
  if (!holder.bundleSupplyChain) return holder;
  return { ...holder, bundleSupplyChain: servedBundleSupplyChain(holder.bundleSupplyChain) };
}

/** Both bundle verdicts in their served form. */
export function withServedBundleVerdicts<
  T extends { bundleSignature?: BundleSignatureRecord; bundleSupplyChain?: BundleSupplyChainRecord },
>(holder: T): T {
  return withServedBundleSupplyChain(withServedBundleSignature(holder));
}

/**
 * Images the deployed compose runs that the release's verified attestations say
 * nothing about (an operator's own edit is marked, never refused). Empty when
 * nothing was verified: then no image is covered and the verdicts already say so.
 */
function uncoveredImages(record: BundleSupplyChainRecord, deployedCompose: string | undefined): string[] {
  if (record.sbom.status !== 'verified' && record.scan.status !== 'verified') return [];
  const images = deployedCompose === undefined ? undefined : composeImages(deployedCompose);
  if (!images) return [];
  const covered = new Set(
    record.images.filter((i) => i.coverage.sbom.length > 0 || i.coverage.scan).map((i) => imageKey(i.ref)),
  );
  const out = images.filter((i) => i.ref && (!i.key || !covered.has(i.key))).map((i) => i.ref!);
  return [...new Set(out)];
}

/** The API shape for a release's supply-chain record (or `not-recorded`). */
export function toDeploymentSupplyChain(
  record: BundleSupplyChainRecord | undefined,
  now: CurrentTrust = currentTrust(),
  deployedCompose?: string,
): DeploymentSupplyChain {
  if (!record) return { status: 'not-recorded' };
  return {
    ...servedBundleSupplyChain(record),
    trustChanged: trustChangedSince(record, now),
    uncoveredImages: uncoveredImages(record, deployedCompose),
  };
}

/** Which trust root applies to a catalog source's bundles (catalog-source surface). */
export function sourceSignatureTrust(
  sourceId: string,
  now: CurrentTrust = currentTrust(),
): CatalogSourceSignatureTrust {
  if (sourceId === OFFICIAL_SOURCE_ID && now.official) {
    const p = sourcePolicy(true, now);
    return {
      source: 'official',
      description:
        `Official catalog: bundles under ${now.official.namespace} must be signed by ${now.official.stableIdentity} ` +
        `(pre-releases: identity matching ${now.official.prereleaseIdentityRegexp}), issued by ${now.official.issuer}.` +
        policySentence(p),
      ...p,
    };
  }
  const p = sourcePolicy(false, now);
  if (isTrustConfigured(now.envTrust)) {
    return {
      source: 'operator',
      description: `Operator-configured trust root: ${describeTrust(now.envTrust)}.${policySentence(p)}`,
      ...p,
    };
  }
  return {
    source: 'none',
    description:
      'No trust root applies to this source, so its bundles cannot be verified (set HOLA_SIGNATURE_TRUST_*).' +
      policySentence(p),
    ...p,
  };
}
