/** Release candidate freeze record (spec 022, data-model.md section 2). */

export const ARTIFACT_IDS = [
  'cli-darwin-arm64',
  'cli-darwin-x64',
  'cli-linux-arm64',
  'cli-linux-x64',
  'compose-bundle',
  'image-server',
  'image-web',
] as const;
export type ArtifactId = (typeof ARTIFACT_IDS)[number];

export type Artifact =
  { id: string; state: 'built'; checksum: string } | { id: string; state: 'notBuilt'; reason: string };

export interface BundleQualification {
  level: string;
  assessedBy: string;
  assessedAt: string | null;
}

export interface Bundle {
  app: string;
  version: string;
  channel: 'stable' | 'beta';
  oci: string;
  digest: string | null;
  digestReason?: string;
  qualification: BundleQualification | null;
}

export type RefKind = 'commit' | 'tag' | 'digest';
export type RefResult = 'present' | 'missing' | 'unverified';

export interface VerifiedRef {
  ref: string;
  kind: RefKind;
  result: RefResult;
  detail?: string;
}

export interface Verification {
  checkedOn: string;
  command: string;
  refs: VerifiedRef[];
}

export interface CandidateFreeze {
  $schema?: string;
  schemaVersion: 1;
  frozenOn: string;
  version: string | null;
  tagToBe: string | null;
  tagReason?: string;
  platform: { repo: 'try-hola/hola'; commit: string };
  artifacts: Artifact[];
  catalog: { repo: 'try-hola/apps'; commit: string; bundles: Bundle[] };
  fingerprint: string;
  verification: Verification | null;
}

/** Container image artifacts and the GHCR repository whose manifest digest `checksum` names. */
export const IMAGE_REPOS: Readonly<Record<string, string>> = Object.freeze({
  'image-server': 'ghcr.io/try-hola/server',
  'image-web': 'ghcr.io/try-hola/web',
});

/** A reference the record names and `candidate verify` must resolve. */
export interface RecordRef {
  ref: string;
  kind: RefKind;
}

/** Every reference the record names, de-duplicated and sorted by ref. */
export function recordRefs(record: CandidateFreeze): RecordRef[] {
  const refs = new Map<string, RecordRef>();
  const add = (ref: string, kind: RefKind) => refs.set(ref, { ref, kind });
  add(`try-hola/hola@${record.platform.commit}`, 'commit');
  if (record.tagToBe) add(`try-hola/hola:${record.tagToBe}`, 'tag');
  add(`try-hola/apps@${record.catalog.commit}`, 'commit');
  for (const b of record.catalog.bundles) add(b.oci, 'digest');
  for (const a of record.artifacts) {
    const image = IMAGE_REPOS[a.id];
    if (image && a.state === 'built') add(`${image}@${a.checksum}`, 'digest');
  }
  return [...refs.values()].sort((a, b) => (a.ref < b.ref ? -1 : a.ref > b.ref ? 1 : 0));
}
