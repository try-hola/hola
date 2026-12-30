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
  /**
   * The published pre-release (`cli-v<version>-rc.N`) whose build is frozen as this candidate.
   * When present, the frozen commit and artifacts are that pre-release's, its tag is what
   * `candidate verify` resolves (it must point at `platform.commit`), and a qualification report
   * names it. Without it the record can only freeze an already-created `tagToBe`, which the
   * release order forbids creating before the release decision is GO.
   */
  buildTag?: string;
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
  /** The digest a `digest` ref must resolve to, when the record pins one for it. */
  expect?: string;
}

/** The version a pre-release build tag names (`cli-v0.11.0-rc.24` -> `0.11.0-rc.24`). */
export function buildVersion(record: Pick<CandidateFreeze, 'buildTag'>): string | null {
  return record.buildTag ? record.buildTag.replace(/^cli-v/, '') : null;
}

/** Every reference the record names, de-duplicated and sorted by ref. */
export function recordRefs(record: CandidateFreeze): RecordRef[] {
  const refs = new Map<string, RecordRef>();
  const add = (ref: string, kind: RefKind, expect?: string) =>
    refs.set(ref, { ref, kind, ...(expect ? { expect } : {}) });
  add(`try-hola/hola@${record.platform.commit}`, 'commit');
  // A record frozen on a pre-release names that tag; the tag to be created does not exist yet.
  const tag = record.buildTag ?? record.tagToBe;
  if (tag) add(`try-hola/hola:${tag}`, 'tag');
  add(`try-hola/apps@${record.catalog.commit}`, 'commit');
  for (const b of record.catalog.bundles) add(b.oci, 'digest');
  const pre = buildVersion(record);
  for (const a of record.artifacts) {
    const image = IMAGE_REPOS[a.id];
    if (image && a.state === 'built') {
      add(`${image}@${a.checksum}`, 'digest');
      // The pre-release's own image tag must name the frozen digest: the artifacts are its build.
      if (pre) add(`${image}:${pre}`, 'digest', a.checksum);
    }
  }
  return [...refs.values()].sort((a, b) => (a.ref < b.ref ? -1 : a.ref > b.ref ? 1 : 0));
}
