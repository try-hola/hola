/**
 * The operator-facing MCP status (spec 002, slice 05, D05-5, D05-16). Pure composition: every input
 * is read by the caller, and every output field is a state, a count, an id or a closed reason code.
 * No tool name, token name, username or subject hash is ever built here (the status is readable by
 * every signed-in principal), and a part that could not be read reads `unavailable`/`unreadable`,
 * never healthy.
 */
import type {
  DeploymentStatus,
  McpGatewayStatus,
  McpParticipationState,
  McpProviderState,
  McpStatusResponse,
  McpTargetRow,
  McpTargetStatus,
} from '@hola/shared';

import { resolveMcpSettings } from './settings';
import type { McpAccessStatus, McpProviderSwitch, McpToolSummary } from './types';

/** One declared endpoint of one deployment, as the deployment service reads it. */
export interface McpEndpointRow {
  deploymentId: string;
  deploymentName?: string;
  app: string;
  appState: DeploymentStatus;
  endpointId: string;
  /** Once consented. */
  targetId?: string;
  participation: McpParticipationState;
}

/** What the observations store reports for the status and the targets table (slice 05, D05-7). */
export type { McpToolSummary };
export const EMPTY_TOOL_SUMMARY: McpToolSummary = { observed: 'not-observed', longNames: 0, reviewsPending: 0, perTarget: {} };

export interface McpStatusInputs {
  env: NodeJS.ProcessEnv;
  now: Date;
  providerSwitch: Pick<McpProviderSwitch, 'hostGate' | 'operator' | 'effective' | 'exposure'>;
  /** The aggregation service's provider state (the rollup's), which already reflects the switch. */
  provider: McpProviderState;
  /** Absent while the host gate is off. */
  gateway?: McpGatewayStatus;
  access?: McpAccessStatus;
  /** The OAuth resource, when provisioned. */
  oauth?: { issuer: string; clientId: string };
  /** Counts the access service reported; `undefined` means it could not be read. */
  accessCounts?: { profiles: number; activeTokens: number; bindings: number };
  rows: McpEndpointRow[];
  tools: McpToolSummary;
}

const clean = (raw: string | undefined): string | undefined => {
  const v = raw?.trim();
  return v ? v : undefined;
};

export function composeMcpStatus(i: McpStatusInputs): McpStatusResponse {
  const host = i.providerSwitch.hostGate();
  const effective = i.providerSwitch.effective();
  const settings = resolveMcpSettings(i.env);
  const exposure = i.providerSwitch.exposure();
  const authMode = clean(i.env.HOLA_AUTH_MODE) ?? 'none';

  // The rollup says `available` without a reason while the host gate is off; this view names it.
  const provider: McpProviderState = !host.enabled && i.provider.state === 'available' ? { state: 'available', reason: 'not-installed' } : i.provider;

  const targets = { active: 0, pending: 0, degraded: 0, withdrawn: 0 };
  for (const t of i.gateway?.targets ?? []) targets[t.state] += 1;

  const accessState = i.access ? { state: i.access.state, ...(i.access.reason ? { reason: i.access.reason } : {}) } : undefined;
  const accessReady = i.access?.state === 'ready';
  const oauth: McpStatusResponse['auth']['oauth'] =
    authMode === 'none' ? { state: 'not-offered' } : i.oauth ? { state: 'ready', issuer: i.oauth.issuer, clientId: i.oauth.clientId } : { state: 'unavailable' };

  const domain = settings.domain;
  const gatewayRoute = i.gateway?.route ?? 'withheld';
  const routeReason = i.gateway?.routeReason ?? (host.enabled ? undefined : 'provider-disabled');

  return {
    hostGate: host,
    operatorSwitch: i.providerSwitch.operator(),
    effective: effective.on ? 'on' : 'off',
    provider,
    exposure,
    endpoint: {
      ...(domain ? { url: `https://${domain}/mcp` } : {}),
      route: effective.on ? gatewayRoute : 'withheld',
      ...(effective.on ? (routeReason ? { routeReason } : {}) : { routeReason: 'provider-disabled' }),
    },
    settingsProblems: [...new Set(settings.problems.map((p) => p.setting))],
    auth: { holaTokens: effective.on && accessReady, oauth: effective.on ? oauth : { state: authMode === 'none' ? 'not-offered' : 'unavailable' } },
    ...(i.gateway ? { gateway: i.gateway } : {}),
    ...(accessState ? { access: accessState } : {}),
    counts: {
      targets,
      pendingConsent: i.rows.filter((r) => r.participation.state === 'pending-consent').length,
      profiles: i.accessCounts?.profiles ?? 0,
      activeTokens: i.accessCounts?.activeTokens ?? 0,
      bindings: i.accessCounts?.bindings ?? 0,
    },
    tools: {
      observed: i.tools.observed,
      ...(i.tools.lastListingAt ? { lastListingAt: i.tools.lastListingAt } : {}),
      longNames: i.tools.longNames,
      reviewsPending: i.tools.reviewsPending,
    },
    checkedAt: i.now.toISOString(),
  };
}

/** The targets table: the app's own state and the gateway's target state side by side, never merged. */
export function composeMcpTargets(rows: McpEndpointRow[], gateway: McpGatewayStatus | undefined, tools: McpToolSummary, grantedProfiles: (targetId: string) => number): McpTargetRow[] {
  const byTarget = new Map<string, McpTargetStatus>();
  for (const t of gateway?.targets ?? []) byTarget.set(`${t.deploymentId}/${t.endpointId}`, t);
  return rows
    .map((r): McpTargetRow => {
      const served = byTarget.get(`${r.deploymentId}/${r.endpointId}`);
      const observed = r.targetId ? tools.perTarget[r.targetId] : undefined;
      return {
        deploymentId: r.deploymentId,
        ...(r.deploymentName ? { deploymentName: r.deploymentName } : {}),
        app: r.app,
        endpointId: r.endpointId,
        ...(r.targetId ? { targetId: r.targetId } : {}),
        participation: r.participation,
        ...(served ? { target: served } : {}),
        appState: r.appState,
        ...(observed ? { tools: observed } : {}),
        grantedProfiles: r.targetId ? grantedProfiles(r.targetId) : 0,
      };
    })
    .sort((a, b) => a.deploymentId.localeCompare(b.deploymentId) || a.endpointId.localeCompare(b.endpointId));
}
