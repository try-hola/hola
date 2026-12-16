import { canonicalFingerprint } from '../../candidate/fingerprint';
import { ARTIFACT_IDS, recordRefs } from '../../candidate/types';
import type { Bundle, CandidateFreeze } from '../../candidate/types';

const SHA_A = 'a'.repeat(40);
const SHA_B = 'b'.repeat(40);
const digestOf = (n: number): string => `sha256:${n.toString(16).padStart(64, '0')}`;

export function withFingerprint(record: CandidateFreeze): CandidateFreeze {
  return { ...record, fingerprint: canonicalFingerprint(record) };
}

/** A fully frozen candidate: tag chosen, every artifact built, digests resolved, every ref present. */
export function frozenCandidate(): CandidateFreeze {
  const bundles: Bundle[] = [
    { app: 'alpha', version: '1.0.0', channel: 'stable', oci: 'ghcr.io/example-org/alpha:1.0.0', digest: digestOf(1), qualification: { level: 'community', assessedBy: 'registry-api', assessedAt: null } },
    { app: 'beta', version: '2.0.0', channel: 'beta', oci: 'ghcr.io/example-org/beta:2.0.0', digest: digestOf(2), qualification: null },
  ];
  const draft: CandidateFreeze = {
    $schema: './candidate.schema.json',
    schemaVersion: 1,
    frozenOn: '2026-12-15',
    version: '0.11.0',
    tagToBe: 'cli-v0.11.0',
    platform: { repo: 'try-hola/hola', commit: SHA_A },
    artifacts: ARTIFACT_IDS.map((id) => ({ id, state: 'built' as const, checksum: digestOf(100 + id.length) })),
    catalog: { repo: 'try-hola/apps', commit: SHA_B, bundles },
    fingerprint: '0'.repeat(64),
    verification: null,
  };
  const record = withFingerprint(draft);
  record.verification = {
    checkedOn: '2026-12-15',
    command: 'bun run --cwd packages/release candidate verify',
    refs: recordRefs(record).map((x) => ({ ref: x.ref, kind: x.kind, result: 'present' as const })),
  };
  return record;
}

/** A draft candidate: no version, artifacts not built, digests unresolved, nothing verified. */
export function draftCandidate(): CandidateFreeze {
  const frozen = frozenCandidate();
  return withFingerprint({
    ...frozen,
    version: null,
    tagToBe: null,
    tagReason: 'candidate version not chosen by the owner',
    artifacts: ARTIFACT_IDS.map((id) => ({ id, state: 'notBuilt' as const, reason: 'no release built from this commit' })),
    catalog: {
      ...frozen.catalog,
      bundles: frozen.catalog.bundles.map((b) => ({ ...b, digest: null, digestReason: 'not resolved: run candidate verify' })),
    },
    verification: null,
  });
}
