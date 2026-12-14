/** Baseline document shapes (spec 011 data-model.md section 2). */

export interface Unverified {
  status: 'unverified';
  error: string;
  at: string;
}

export interface RefRow {
  name: string;
  kind: 'branch' | 'stable-tag' | 'prerelease-tag';
  sha: string;
  version: string;
  date: string;
  aheadOfMain: number;
  behindMain: number;
}

export interface RepoBaseline {
  repo: string;
  defaultBranch: string;
  refs: RefRow[];
}

export type ProbeMethod = 'tree' | 'ancestry' | 'symbol';

export interface Presence {
  present: boolean;
  method: ProbeMethod;
  detail: string;
}

export interface FeatureRow {
  id: string;
  title: string;
  presence: Record<string, Presence>;
}

export interface CatalogBaseline {
  repo: string;
  sha: string;
  entries: number;
  stableChannelEntries: number;
  fetchedAt: string;
}

export interface ArchRow {
  artifact: 'cli' | 'server-image' | 'web-image';
  target: string;
  built: true;
  tested: boolean;
  evidence?: string;
}

export interface IssueRow {
  anchor: string;
  state: string;
  title: string;
  readAt: string;
}

export interface AuditSummary {
  exitCode: number;
  summary: string;
  ranAt: string;
}

export interface Dependencies {
  bun: { pinned: string; packageManager: string };
  node?: string;
  docker: { documented: string; source: string };
  compose: { documented: string; source: string };
  workspace: { name: string; version: string; private: boolean }[];
  audit: AuditSummary | Unverified;
}

export interface KnownGap {
  id: string;
  description: string;
  source: string;
  trackedBy?: string;
}

export interface Discrepancy {
  claim: string;
  source: string;
  measured: string;
  note: string;
}

export interface Candidate {
  proposedLine: string;
  ref: string;
  inScope: string[];
  outOfScope: string[];
  status: 'proposal — awaiting owner decision';
}

export interface Baseline {
  schemaVersion: 1;
  generatedAt: string;
  generator: { command: string; bunVersion: string; gitVersion: string };
  platform: RepoBaseline;
  catalog: CatalogBaseline | Unverified;
  features: FeatureRow[];
  architectures: ArchRow[];
  dependencies: Dependencies;
  issues: IssueRow[] | Unverified;
  candidate: Candidate;
  knownGaps: KnownGap[];
  discrepancies: Discrepancy[];
}

/** One curated probe per feature; presence is evaluated per ref (research R4). */
export type Probe =
  | { kind: 'tree'; path: string }
  | { kind: 'commit'; sha: string }
  | { kind: 'symbol'; path: string; grep: string };

export interface FeatureProbe {
  id: string;
  title: string;
  probe: Probe;
}

/** A claim made by the plan of record that the generator compares with what it measured. */
export interface PlanClaim {
  id: 'main-baseline' | 'stable-channel-entries' | 'release-listing-rc18';
  claim: string;
  source: string;
  expected: string | number;
}

export class BaselineRefError extends Error {
  readonly exitCode = 3;
  constructor(message: string) {
    super(message);
    this.name = 'BaselineRefError';
  }
}
