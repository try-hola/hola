import { probeAt } from './git';
import type { FeatureProbe, FeatureRow, RefRow } from './types';

const spec = (n: string, dir: string, title: string): FeatureProbe => ({
  id: `spec-${n}`,
  title,
  probe: { kind: 'tree', path: `specs/${n}-${dir}` },
});

const sym = (id: string, title: string, path: string, grep: string): FeatureProbe => ({
  id,
  title,
  probe: { kind: 'symbol', path, grep },
});

/**
 * Curated presence table (research R4): specs 001-010 by tree probe, and the CLAUDE.md-named
 * fixes by symbol probe. A symbol probe says "the symbol the fix introduced is present", not
 * "the fix is verified". F14 is not named in CLAUDE.md, so it has no row.
 */
export const FEATURES: readonly FeatureProbe[] = Object.freeze([
  spec('001', 'web-state-freshness', 'Web state freshness'),
  spec('002', 'mcp-aggregation', 'MCP aggregation'),
  spec('003', 'release-channels', 'Release channels'),
  spec('004', 'contract-cardinality', 'Contract cardinality'),
  spec('005', 'beta-channel-ux', 'Beta channel UX'),
  spec('006', 'install-identity', 'Install identity'),
  spec('007', 'restore-on-install', 'Restore on install'),
  spec('008', 'restore-provider', 'Restore provider'),
  spec('009', 'trusted-test-tls', 'Trusted test TLS'),
  spec('010', 'tailscale-ingress', 'Tailscale ingress'),
  sym('F02', 'Compose policy enforced twice', 'packages/shared/src/compose-validate.ts', 'volumes_from'),
  sym('F03', 'Secret-read authorization', 'packages/server/src/middleware/auth.ts', 'authorizeRequest'),
  sym('F04', 'Cookie mutations prove same-origin intent', 'packages/server/src/middleware/origin-guard.ts', 'judgeMutation'),
  sym('F05', 'Bundles not claimed verified unless they were', 'packages/server/src/services/core/bundle-signature.ts', 'verifySignature'),
  sym('F06', 'Legacy apps-data grant is not self-service', 'packages/server/src/services/core/deployment.ts', 'legacyGrantedPrivileges'),
  sym('F07', 'Traefik dashboard never published unauthenticated', 'packages/server/src/services/core/routing.ts', 'traefikDashboardStatus'),
  sym('F08', 'Docker proxy redacts list and event responses', 'packages/server/src/lib/docker-proxy.ts', 'redactInspect'),
  sym('F09', 'Destructive steps need proof (restore is staged)', 'packages/server/src/services/core/snapshot-fs.ts', 'superseded'),
  sym('F10', 'Per-deployment job serialization', 'packages/server/src/services/core/jobs.ts', 'DeploymentLocks'),
  sym('F11', 'Startup recovery reconciles before it resumes', 'packages/server/src/services/core/jobs.ts', 'markCompleted'),
  { id: 'F12', title: 'Backup API is reads only', probe: { kind: 'tree', path: 'packages/server/src/__tests__/system/backup-mutation-routes.test.ts' } },
  sym('F13', 'Web typecheck checks files', 'packages/web/package.json', 'tsconfig.app.json'),
  sym('F15', 'Capture proves it produced an archive', 'packages/server/src/services/core/snapshot-fs.ts', 'assertArchiveUsable'),
  sym('F16', 'Dependency advisories cleared (react-router-dom floor)', 'packages/web/package.json', '^7.18.4'),
  sym('#496', 'Grants record the privilege, not just the ref', 'packages/server/src/services/core/deployment.ts', 'grantedPrivileges'),
  sym('#524', 'A snapshot never taken is a refusal', 'packages/server/src/services/core/deployment.ts', 'writeSnapshotMeta'),
  sym('#584', 'Rollback says how it treats the data', 'packages/cli/src/commands/deployments/actions.ts', 'restoreData'),
  sym('#596', 'Tailscale-only exposure removes the Traefik route', 'packages/shared/src/tailscale-ingress.ts', 'hasTraefikRoute'),
  sym('#622', 'Per-app network names (no cross-app DNS alias collision)', 'packages/server/src/services/core/compose-network.ts', 'isolateProjectNetworks'),
]);

export class DeadProbeError extends Error {
  readonly exitCode = 1;
  constructor(readonly ids: string[]) {
    super(`probe(s) absent on main (a dead probe is a table bug, not a feature absence): ${ids.join(', ')}`);
    this.name = 'DeadProbeError';
  }
}

/** Compute presence of every feature at every ref. `strictMain` fails when a probe is dead on main. */
export async function computeFeatures(
  cwd: string,
  table: readonly FeatureProbe[],
  refs: { row: RefRow; rev: string }[],
  strictMain = true,
): Promise<FeatureRow[]> {
  const rows: FeatureRow[] = [];
  const dead: string[] = [];
  for (const f of table) {
    const presence: FeatureRow['presence'] = {};
    for (const r of refs) presence[r.row.name] = await probeAt(cwd, r.rev, f.probe);
    if (strictMain && presence.main && !presence.main.present) dead.push(f.id);
    rows.push({ id: f.id, title: f.title, presence });
  }
  if (dead.length > 0) throw new DeadProbeError(dead);
  return rows;
}
