import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { loadCatalog } from './catalog';
import type { CatalogSource } from './catalog';
import { computeFeatures, FEATURES } from './features';
import { discoverRefs, git, gitVersion, measureRef } from './git';
import { loadIssues } from './issues';
import type { IssueSource } from './issues';
import { parseArchitectures, readDependencies, runAudit } from './inventory';
import type {
  Baseline,
  Candidate,
  Discrepancy,
  FeatureProbe,
  KnownGap,
  PlanClaim,
  RefRow,
  Unverified,
} from './types';

export interface GenerateOptions {
  /** Git working directory to measure (the repository under baseline). */
  repoDir: string;
  /** Where `.bun-version`, `docs/` and `.github/` are read from. Defaults to repoDir. */
  filesRoot?: string;
  now: string;
  bunVersion: string;
  command: string;
  catalogSource: CatalogSource;
  issueSource: IssueSource;
  /** Issue anchors to read (normally every anchor in the ledger). */
  anchors: string[];
  claims: PlanClaim[];
  features?: readonly FeatureProbe[];
  knownGaps?: KnownGap[];
  /** When false, a probe absent on main is recorded rather than failing (tests only). */
  strictMain?: boolean;
  /** Skip reading cli-release.yml / dependencies (fixture repos have none). */
  inventory?: boolean;
  auditFn?: typeof runAudit;
}

function isUnverified(x: unknown): x is Unverified {
  return typeof x === 'object' && x !== null && (x as { status?: string }).status === 'unverified';
}

export function evaluateClaims(claims: PlanClaim[], refs: RefRow[], tags: string[], catalogStable: number | 'unverified'): Discrepancy[] {
  const out: Discrepancy[] = [];
  const main = refs.find((r) => r.name === 'main');
  const stable = refs.find((r) => r.kind === 'stable-tag');
  for (const c of claims) {
    if (c.id === 'main-baseline' && main) {
      if (main.version !== c.expected) {
        out.push({
          claim: c.claim,
          source: c.source,
          measured: `main ${main.sha.slice(0, 7)} is packages/cli ${main.version}${stable ? `, ${stable.behindMain} commits ahead of ${stable.name} (${stable.version})` : ''}`,
          note: `The plan of record treats main as the ${String(c.expected)} baseline, but main already carries the ${main.version} line.`,
        });
      }
    } else if (c.id === 'stable-channel-entries') {
      if (catalogStable === 'unverified') {
        out.push({ claim: c.claim, source: c.source, measured: 'unverified', note: 'The catalog could not be read; the claim is unchecked, not confirmed.' });
      } else if (catalogStable !== c.expected) {
        out.push({ claim: c.claim, source: c.source, measured: `${catalogStable} stable-channel entries`, note: 'Catalog count differs from the plan of record.' });
      }
    } else if (c.id === 'release-listing-rc18') {
      if (!tags.includes(String(c.expected))) {
        out.push({ claim: c.claim, source: c.source, measured: `tag ${String(c.expected)} not present locally`, note: 'Measured by tag presence, not by the GitHub release listing.' });
      }
    }
  }
  return out;
}

export function proposeCandidate(refs: RefRow[]): Candidate {
  const pre = refs.find((r) => r.kind === 'prerelease-tag');
  const main = refs.find((r) => r.name === 'main');
  const line = (pre?.version ?? main?.version ?? 'unknown').split('.').slice(0, 2).join('.');
  return {
    proposedLine: line,
    ref: pre?.name ?? 'main',
    inScope: ['specs 003-010 (release channels through Tailscale ingress), as present on main', 'F02-F16 hardening', 'single-host, single-operator public beta'],
    outOfScope: ['Tailscale ingress is experimental: excluded from supported claims until real-tailnet validation (task 14)', 'multi-host, HA and multi-tenant'],
    status: 'proposal — awaiting owner decision',
  };
}

/** Build the baseline from real git data. Throws BaselineRefError (exit 3) on shallow or missing refs. */
export async function generateBaseline(o: GenerateOptions): Promise<Baseline> {
  const { defaultBranch, refs: specs } = await discoverRefs(o.repoDir);
  const mainRev = specs[0]!.rev;
  const measured: { row: RefRow; rev: string }[] = [];
  for (const s of specs) measured.push({ row: await measureRef(o.repoDir, s, mainRev), rev: s.rev });
  const rows = measured.map((m) => m.row);

  const features = await computeFeatures(o.repoDir, o.features ?? FEATURES, measured, o.strictMain ?? true);
  const catalog = await loadCatalog(o.catalogSource, o.now);
  const issues = await loadIssues(o.anchors, o.issueSource, o.now);

  const root = o.filesRoot ?? o.repoDir;
  const withInventory = o.inventory ?? true;
  const architectures = withInventory ? parseArchitectures(readFileSync(join(root, '.github/workflows/cli-release.yml'), 'utf8')) : [];
  const dependencies = withInventory
    ? await readDependencies(root, o.bunVersion, o.now, o.auditFn)
    : {
        bun: { pinned: 'n/a', packageManager: 'n/a' },
        docker: { documented: 'n/a', source: 'n/a' },
        compose: { documented: 'n/a', source: 'n/a' },
        workspace: [],
        audit: { status: 'unverified' as const, error: 'inventory disabled', at: o.now },
      };

  const tagList = rows.filter((r) => r.kind !== 'branch').map((r) => r.name);
  const catalogStable = isUnverified(catalog) ? 'unverified' : catalog.stableChannelEntries;
  const allTags = await allCliTags(o.repoDir, tagList);

  return {
    schemaVersion: 1,
    generatedAt: o.now,
    generator: { command: o.command, bunVersion: o.bunVersion, gitVersion: await gitVersion(o.repoDir) },
    platform: { repo: 'try-hola/hola', defaultBranch, refs: rows },
    catalog,
    features,
    architectures,
    dependencies,
    issues,
    candidate: proposeCandidate(rows),
    knownGaps: o.knownGaps ?? [],
    discrepancies: evaluateClaims(o.claims, rows, allTags, catalogStable),
  };
}

async function allCliTags(cwd: string, fallback: string[]): Promise<string[]> {
  const r = await git(cwd, ['tag', '--list', 'cli-v*']);
  return r.code === 0 ? r.stdout.split('\n').filter(Boolean) : fallback;
}
