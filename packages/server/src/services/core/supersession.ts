/**
 * Superseded vulnerable versions (spec 024): the catalog-backed half of the
 * assessment and its enforcement. The rule itself is pure and shared
 * (`@hola/shared` `assessSupersession`); this module only gathers its two
 * inputs — the candidate's verified scan summary and the fixed version's — and
 * turns the verdict into a refusal or an acknowledgement.
 *
 * Only summaries verified against the OFFICIAL trust root count: a summary
 * verified against an operator's root, or none, never feeds the decision, and
 * the catalog index is used only to learn which versions exist.
 */

import {
  STABLE_CHANNEL,
  SUPERSESSION_ERROR_CODES,
  applicableWaivers,
  assessSupersession,
  isNewerVersion,
  newestEligibleVersion,
  requiredAcknowledgement,
  supersessionRefusal,
  type BundleSupplyChainRecord,
  type ScanSummaryView,
  type SupersessionAcknowledgement,
  type SupersessionAssessment,
} from '@hola/shared';
import { ConflictError } from '../../middleware/error-mapping';
import { OFFICIAL_NAMESPACE, OFFICIAL_SOURCE_ID } from '../../config/official-trust';
import type { CatalogService } from './catalog';
import { isOrderedVersion } from './rollback-boundary';

type Logger = {
  warn(message: string, meta?: Record<string, unknown>): void;
  info?(message: string, meta?: Record<string, unknown>): void;
};

/** A summary that may feed the decision: verified, and judged by the official trust root. */
export function officialVerifiedSummary(record: BundleSupplyChainRecord | undefined): ScanSummaryView | undefined {
  if (!record || record.trustSource !== 'official' || record.scan.status !== 'verified') return undefined;
  return record.summary;
}

/** Why a supply-chain record yields no usable summary, in plain language. */
export function whyNoSummary(record: BundleSupplyChainRecord | undefined): string {
  if (!record) return 'no supply-chain record was produced for it';
  if (record.policy === 'none') return 'supply-chain verification is disabled on this server';
  if (record.trustSource !== 'official') return 'it is not judged by the official trust root';
  if (record.grandfathered && record.scan.status !== 'verified')
    return 'it was published before supply-chain attestations';
  if (record.scan.status !== 'verified') return `its scan attestation is ${record.scan.status}: ${record.scan.reason}`;
  return 'its verified scan attestation carries no summary';
}

/** Is this OCI reference in the official catalog's namespace? */
export function isOfficialRef(ociRef: string | undefined): boolean {
  return !!ociRef && ociRef.trim().toLowerCase().startsWith(OFFICIAL_NAMESPACE.toLowerCase());
}

/**
 * The fixed version for a candidate: the newest version eligible on its channel
 * that this Hola can run, when it is newer than the candidate (owner decision 1:
 * a stable candidate's channel admits only stable versions).
 */
export async function fixedVersionFor(
  catalog: Pick<CatalogService, 'getVersions'>,
  appId: string,
  version: string,
  channel: string | undefined,
): Promise<{ version: string; channel: string } | undefined> {
  const { items } = await catalog.getVersions(appId, OFFICIAL_SOURCE_ID);
  const newest = newestEligibleVersion(
    items.filter((v) => v.compatible !== false),
    channel ?? STABLE_CHANNEL,
  );
  if (!newest || !isNewerVersion(newest.version, version)) return undefined;
  return { version: newest.version, channel: newest.channel ?? STABLE_CHANNEL };
}

/**
 * Assess one candidate against the official catalog. Undefined means no rule
 * applies (custom source, no verified official summary, no applicable waiver,
 * no newer eligible version, or nothing fixed). Never throws for a catalog or
 * bundle failure on the FIXED version: that is `unverified`, by design.
 */
export async function assessCandidate(
  catalog: Pick<CatalogService, 'getVersions' | 'getVersionDetail'>,
  input: {
    appId: string;
    version: string | undefined;
    channel?: string;
    supplyChain: BundleSupplyChainRecord | undefined;
    /** Summaries this caller already holds, by version (e.g. a deployment's own releases). */
    known?: Map<string, ScanSummaryView>;
    /** When false, never resolve a version detail (no pull): unknown fixed summaries yield no assessment. */
    allowPull?: boolean;
    now?: Date;
  },
): Promise<SupersessionAssessment | undefined> {
  const summary = officialVerifiedSummary(input.supplyChain);
  // A version with no numeric order (`latest`, e.g. a digest-pinned by-ref install
  // whose ref carries no tag) cannot be judged older than anything: compared as
  // 0.0.0 it would read as superseded by every catalog version, newer bundles included.
  if (!isOrderedVersion(input.version) || !summary || applicableWaivers(summary).length === 0) return undefined;
  let fixed: { version: string; channel: string } | undefined;
  try {
    fixed = await fixedVersionFor(catalog, input.appId, input.version, input.channel);
  } catch {
    // The app is not in the official catalog (or the index cannot be read at all):
    // there is no fixed version in the catalog to compare with.
    return undefined;
  }
  if (!fixed) return undefined;

  const known = input.known?.get(fixed.version);
  if (known) {
    return assessSupersession({ version: input.version, summary, fixed: { ...fixed, summary: known }, now: input.now });
  }
  if (input.allowPull === false) return undefined;

  let fixedSummary: ScanSummaryView | undefined;
  let unavailable = '';
  try {
    const detail = await catalog.getVersionDetail(input.appId, fixed.version, OFFICIAL_SOURCE_ID);
    fixedSummary = officialVerifiedSummary(detail.bundleSupplyChain);
    if (!fixedSummary) unavailable = whyNoSummary(detail.bundleSupplyChain);
  } catch (error) {
    unavailable = `it could not be retrieved (${error instanceof Error ? error.message : String(error)})`;
  }
  return assessSupersession({
    version: input.version,
    summary,
    fixed: fixedSummary ? { ...fixed, summary: fixedSummary } : { ...fixed, unavailable: unavailable.slice(0, 500) },
    now: input.now,
  });
}

/**
 * A refusal with its own stable code (409), the assessment in the details. A
 * factory rather than a subclass: this module is reachable from the error
 * mapping's own import graph, so nothing here may extend its classes at load time.
 */
export function supersessionRefusedError(assessment: SupersessionAssessment): ConflictError {
  const code =
    requiredAcknowledgement(assessment) === 'override'
      ? SUPERSESSION_ERROR_CODES.exploited
      : SUPERSESSION_ERROR_CODES.superseded;
  const error = new ConflictError(supersessionRefusal(assessment), { code, supersession: assessment });
  error.code = code;
  return error;
}

/**
 * Apply the rules to an install (or explicit-version promote) of an assessed
 * version. Returns what the release must record, or throws. The override's
 * capability is checked at the route (it never depends on catalog data); here an
 * `allowExploited` is taken as already authorized.
 */
export function enforceSupersession(
  assessment: SupersessionAssessment | undefined,
  ack: { allowSuperseded?: boolean; allowExploited?: boolean; actor?: string },
  context: { appId: string; logger: Logger; now?: Date },
): SupersessionAcknowledgement | undefined {
  const need = requiredAcknowledgement(assessment);
  if (need === 'none' || !assessment) return undefined;
  const at = (context.now ?? new Date()).toISOString();
  const facts = {
    appId: context.appId,
    version: assessment.version,
    fixedVersion: assessment.fixedVersion,
    status: assessment.status,
    advisoryIds: assessment.findings.map((f) => f.id),
    actor: ack.actor,
  };
  if (need === 'override') {
    if (ack.allowExploited !== true) throw supersessionRefusedError(assessment);
    context.logger.warn('Known-exploited superseded version installed by operator override', facts);
    return { kind: 'exploited-override', ...(ack.actor ? { by: ack.actor } : {}), at, assessment };
  }
  if (ack.allowSuperseded !== true && ack.allowExploited !== true) throw supersessionRefusedError(assessment);
  context.logger.warn('Superseded version installed with confirmation', facts);
  return { kind: 'confirmed', ...(ack.actor ? { by: ack.actor } : {}), at, assessment };
}
