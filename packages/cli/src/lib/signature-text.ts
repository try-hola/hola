import type { DeploymentSignature } from '@hola/shared';

/**
 * CLI vocabulary for a deployment's bundle signature verdict (spec 013,
 * contracts/api-deployment-signature.md). Only `verified` ever says verified;
 * `unverifiable` reads "not checked", never as a failure.
 */
export const SIGNATURE_WORD: Record<DeploymentSignature['status'], string> = {
  verified: 'verified',
  unsigned: 'unsigned',
  unverifiable: 'unchecked',
  'not-recorded': '—',
};

/** Short cell for `hola deployments`; `*` marks a trust change since recorded. */
export function signatureCell(sig: DeploymentSignature | undefined): string {
  if (!sig) return '—';
  const changed = sig.status !== 'not-recorded' && sig.trustChanged;
  return `${SIGNATURE_WORD[sig.status]}${changed ? '*' : ''}`;
}

const LONG: Record<DeploymentSignature['status'], string> = {
  verified: 'Signature verified',
  unsigned: 'Not signed by a trusted identity',
  unverifiable: 'Signature not checked',
  'not-recorded': 'Signature not recorded (release predates verdict recording)',
};

const TRUST: Record<'official' | 'operator' | 'none', string> = {
  official: 'official catalog trust root',
  operator: 'operator-configured trust root',
  none: 'no trust root',
};

/** Where the effective policy came from; records written before it was recorded omit it. */
const POLICY_ORIGIN: Record<'default' | 'operator' | 'unknown', string> = {
  default: ' (server default: HOLA_SIGNATURE_POLICY unset)',
  operator: ' (set by HOLA_SIGNATURE_POLICY)',
  unknown: '',
};

/** Multi-line description for `hola show`. */
export function signatureLines(sig: DeploymentSignature | undefined): string[] {
  if (!sig) return ['Signature:   (not reported by this server)'];
  if (sig.status === 'not-recorded') return [`Signature:   ${LONG['not-recorded']}`];
  const lines = [
    `Signature:   ${LONG[sig.status]}`,
    `  reason:    ${sig.reason}`,
    `  trust:     ${TRUST[sig.trustSource]}${sig.trustDescription ? ` (${sig.trustDescription})` : ''}`,
    `  policy:    ${sig.policy}${POLICY_ORIGIN[sig.policySource ?? 'unknown']}${sig.fromCache ? ' · reused a persisted verification (same digest + trust root)' : ''}`,
    `  checked:   ${sig.checkedAt}`,
  ];
  if (sig.digest) lines.push(`  digest:    ${sig.digest}`);
  if (sig.trustChanged) lines.push('  WARNING:   trust configuration changed since this verdict was recorded');
  return lines;
}
