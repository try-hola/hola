import type { DeploymentSignature } from '@hola/shared';

/**
 * Bundle signature verdict of the ACTIVE release (spec 013,
 * contracts/api-deployment-signature.md). Vocabulary is fixed and deliberately
 * conservative:
 *   - only `verified` ever says "verified";
 *   - `unverifiable` is "not checked" and NEUTRAL — it is not a failure;
 *   - `unsigned` is a warning, not an error: under `optional` it was allowed.
 */
export const SIGNATURE_LABEL: Record<DeploymentSignature['status'], string> = {
  verified: 'Signature verified',
  unsigned: 'Not signed by a trusted identity',
  unverifiable: 'Signature not checked',
  'not-recorded': 'Signature not recorded',
};

export const SIGNATURE_TONE: Record<DeploymentSignature['status'], string> = {
  verified: 'text-success bg-success/10',
  unsigned: 'text-warning bg-warning/10',
  unverifiable: 'text-text-muted bg-surface-2',
  'not-recorded': 'text-text-muted bg-surface-2',
};

const TRUST_LABEL = {
  official: 'official catalog trust root',
  operator: 'operator-configured trust root',
  none: 'no trust root',
} as const;

/**
 * Where the effective policy came from (spec 013 clarification): the server's
 * default (HOLA_SIGNATURE_POLICY unset — required for the official catalog,
 * optional elsewhere) or the operator's explicit value. Older records omit it.
 */
export function policyOrigin(source: 'default' | 'operator' | undefined): string {
  if (source === 'default') return ' (server default: HOLA_SIGNATURE_POLICY is unset)';
  if (source === 'operator') return ' (set by the operator in HOLA_SIGNATURE_POLICY)';
  return '';
}

export function signatureDetail(sig: DeploymentSignature): string {
  if (sig.status === 'not-recorded') return 'This release was created before signature verdicts were recorded.';
  const parts = [sig.reason];
  parts.push(`Judged by: ${TRUST_LABEL[sig.trustSource]}${sig.trustDescription ? ` (${sig.trustDescription})` : ''}.`);
  if (sig.fromCache) parts.push('Reused a persisted verification for the same digest and trust root.');
  parts.push(`Policy: ${sig.policy}${policyOrigin(sig.policySource)}. Checked ${sig.checkedAt}.`);
  if (sig.digest) parts.push(`Digest: ${sig.digest}.`);
  return parts.join(' ');
}
