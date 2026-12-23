import {
  SUPPLY_CHAIN_TEXT,
  scanLine,
  supplyChainHeadline,
  supplyChainImageRows,
  uncoveredText,
  waiverIssueUrl,
  waiverText,
  type BundleSupplyChainRecord,
  type DeploymentSupplyChain,
} from '@hola/shared';

/**
 * CLI text for a supply-chain record (spec 023), in the words the dashboard
 * uses. Only a `verified` verdict ever says verified, and counts appear only
 * from a verified scan.
 */
export function supplyChainLines(
  record: DeploymentSupplyChain | Omit<BundleSupplyChainRecord, 'trustFingerprint'> | undefined,
): string[] {
  const head = 'Supply chain:';
  if (!record) return [`${head} (not reported by this server)`];
  if ('status' in record) return [`${head} ${SUPPLY_CHAIN_TEXT.notRecorded}`];

  const lines = [`${head} ${supplyChainHeadline(record)}`];
  if (record.grandfathered) lines.push(`  ${SUPPLY_CHAIN_TEXT.grandfathered}`);
  if (record.policy !== 'none') {
    for (const v of [record.sbom, record.scan]) {
      if (v.status !== 'verified' && !record.grandfathered) lines.push(`  ${v.kind}: ${v.reason}`);
    }
  }
  lines.push(`  policy: ${record.policy}${record.fromCache ? ' · reused a persisted verification' : ''}`);
  if (record.summary) {
    lines.push(`  ${scanLine(record.summary)} (counts as of that scan)`);
  }
  for (const row of supplyChainImageRows(record)) {
    lines.push(`  ${row.ref} [${row.platforms.join(', ') || 'platforms unknown'}]`);
    for (const s of row.scan) lines.push(`    ${s.platforms.join(', ')}: ${s.counts}`);
    lines.push(`    SBOM: ${row.sbomPlatforms.length > 0 ? row.sbomPlatforms.join(', ') : 'not available'}`);
  }
  if (record.summary?.waivers.length) {
    lines.push(`  Waivers in effect: ${record.summary.waivers.map(waiverText).join(', ')}`);
    // Summaries that carry the reviewed reason and tracking issue (scan-summary amendment A1).
    for (const w of record.summary.waivers) {
      const issue = waiverIssueUrl(w);
      if (w.reason) lines.push(`    ${w.id}: ${w.reason}`);
      if (issue) lines.push(`    ${w.reason ? '  ' : `${w.id} `}tracking issue: ${issue}`);
    }
  }
  if ('uncoveredImages' in record) {
    for (const ref of record.uncoveredImages) lines.push(`  ${uncoveredText(ref)}`);
  }
  if ('trustChanged' in record && record.trustChanged) {
    lines.push(`  WARNING: ${SUPPLY_CHAIN_TEXT.trustChanged}`);
  }
  return lines;
}
