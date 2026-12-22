/**
 * SBOM downloads (spec 023). The only source is the store of verified documents:
 * a document is served only when the record's SBOM verdict is `verified` and it
 * covers the requested image on the requested platform. Nothing is scanned or
 * fetched here.
 */

import { imageKey, type BundleSupplyChainRecord } from '@hola/shared';
import type { VerifiedDocumentStore } from './supply-chain-store';

export type SbomDownload = { body: string; filename: string };

export function readSbom(
  store: VerifiedDocumentStore | undefined,
  record: BundleSupplyChainRecord | undefined,
  params: URLSearchParams,
): SbomDownload | { unavailable: string } {
  const ref = params.get('image') ?? '';
  const platform = params.get('platform') ?? '';
  if (!ref || !platform) return { unavailable: 'both `image` and `platform` are required' };
  if (!record) return { unavailable: 'no supply-chain record: this release predates supply-chain verification' };
  if (record.sbom.status !== 'verified') {
    return { unavailable: `the SBOM attestation is ${record.sbom.status}: ${record.sbom.reason}` };
  }
  const key = imageKey(ref);
  const image = record.images.find((i) => key && imageKey(i.ref) === key && i.coverage.sbom.includes(platform));
  if (!image) return { unavailable: `no verified SBOM covers ${ref} on ${platform}` };
  const body =
    record.digest && record.trustFingerprint
      ? store?.readSbom({ digest: record.digest, trustFingerprint: record.trustFingerprint }, image.ref, platform)
      : undefined;
  if (body === undefined)
    return { unavailable: 'the verified SBOM is no longer stored; re-install or upgrade the app' };
  const name = `${image.service}-${platform}`.replace(/[^a-zA-Z0-9._-]/g, '_');
  return { body, filename: `${name}.spdx.json` };
}
