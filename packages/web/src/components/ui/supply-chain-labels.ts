import { ATTESTATION_WORD, type AttestationKind, type AttestationVerdict } from '@hola/shared';

/**
 * Attestation verdict pills (spec 023). Same conservative vocabulary and tones
 * as the signature badge: only `verified` says "verified"; "could not be
 * checked" is neutral; "not verified" is a warning, not a failure.
 */
const KIND_LABEL: Record<AttestationKind, string> = { sbom: 'SBOM', scan: 'Scan' };

export const attestationLabel = (kind: AttestationKind, status: AttestationVerdict['status']): string =>
  `${KIND_LABEL[kind]} ${ATTESTATION_WORD[status]}`;

export const ATTESTATION_TONE: Record<AttestationVerdict['status'], string> = {
  verified: 'text-success bg-success/10',
  unsigned: 'text-warning bg-warning/10',
  unverifiable: 'text-text-muted bg-surface-2',
};
