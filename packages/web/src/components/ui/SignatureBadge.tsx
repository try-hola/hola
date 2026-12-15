import React from 'react';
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

const TONE: Record<DeploymentSignature['status'], string> = {
  verified: 'text-success bg-success/10',
  unsigned: 'text-warning bg-warning/10',
  unverifiable: 'text-text-muted bg-surface-2',
  'not-recorded': 'text-text-muted bg-surface-2',
};

const TRUST_LABEL = { official: 'official catalog trust root', operator: 'operator-configured trust root', none: 'no trust root' } as const;

export function signatureDetail(sig: DeploymentSignature): string {
  if (sig.status === 'not-recorded') return 'This release was created before signature verdicts were recorded.';
  const parts = [sig.reason];
  parts.push(`Judged by: ${TRUST_LABEL[sig.trustSource]}${sig.trustDescription ? ` (${sig.trustDescription})` : ''}.`);
  if (sig.fromCache) parts.push('Reused a persisted verification for the same digest and trust root.');
  parts.push(`Policy: ${sig.policy}. Checked ${sig.checkedAt}.`);
  if (sig.digest) parts.push(`Digest: ${sig.digest}.`);
  return parts.join(' ');
}

export const SignatureBadge: React.FC<{ signature?: DeploymentSignature }> = ({ signature }) => {
  if (!signature) return null;
  const changed = signature.status !== 'not-recorded' && signature.trustChanged;
  return (
    <span className="inline-flex items-center gap-1.5 flex-wrap" data-testid="signature-badge">
      <span
        title={signatureDetail(signature)}
        data-status={signature.status}
        className={`inline-flex items-center px-1.5 py-0.5 rounded-full text-[10.5px] font-semibold whitespace-nowrap ${TONE[signature.status]}`}
      >
        {SIGNATURE_LABEL[signature.status]}
      </span>
      {changed && (
        <span
          className="inline-flex items-center px-1.5 py-0.5 rounded-full text-[10.5px] font-semibold whitespace-nowrap text-warning bg-warning/10"
          title="The trust configuration has changed since this verdict was recorded; it will be re-evaluated on the next install or promote."
        >
          Trust changed since recorded
        </span>
      )}
    </span>
  );
};
