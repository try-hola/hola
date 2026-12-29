import type { McpStatusResponse } from '@hola/shared';

import { emit, type McpContext } from './shared';

export function describeStatus(s: McpStatusResponse): string[] {
  const op = s.operatorSwitch;
  const operator =
    op.state === 'absent'
      ? s.hostGate.enabled
        ? 'not set (on by the host gate; `hola mcp enable` records it)'
        : 'not set'
      : op.state === 'unreadable'
        ? 'unreadable'
        : `${op.state} (${op.reason}, changed ${op.changedAt}${op.changedBy ? ` by ${op.changedBy}` : ''})`;
  const lines = [
    `MCP aggregation:  ${s.effective}`,
    `Host gate:        ${s.hostGate.enabled ? 'enabled' : 'not enabled'}${s.hostGate.warning ? ` — ${s.hostGate.warning}` : ''}`,
    `Operator switch:  ${operator}`,
    `Exposure:         ${s.exposure.mode} (${s.exposure.source})`,
    `Endpoint:         ${s.endpoint.url ?? 'no domain set'} — route ${s.endpoint.route}${s.endpoint.routeReason ? ` (${s.endpoint.routeReason})` : ''}`,
  ];
  if (s.gateway) {
    const g = s.gateway;
    lines.push(
      `Gateway:          ${g.state}${g.reason ? ` (${g.reason})` : ''} — generation ${g.appliedGeneration} applied of ${g.desiredGeneration} wanted`,
    );
    const cap =
      g.concurrencyBound === 'ingress'
        ? `${g.limits.maxInFlightRequests} in flight at the ingress`
        : 'no in-flight cap';
    lines.push(
      `Limits:           ${g.limits.rateLimitPerMinute} requests a minute, ${g.limits.responseIdleTimeoutSeconds} s idle timeout, ${cap}`,
    );
    if (g.lastError) lines.push(`Last error:       ${g.lastError}`);
  } else {
    lines.push('Gateway:          not running on this host');
  }
  if (s.access) lines.push(`Access store:     ${s.access.state}${s.access.reason ? ` (${s.access.reason})` : ''}`);
  lines.push(
    `Sign-in:          ${s.auth.holaTokens ? 'Hola tokens' : 'no Hola tokens'}; OAuth ${s.auth.oauth.state}`,
    `Targets:          ${s.counts.targets.active} active, ${s.counts.targets.pending} pending, ${s.counts.targets.degraded} degraded, ${s.counts.targets.withdrawn} withdrawn; ${s.counts.pendingConsent} awaiting consent`,
    `Access:           ${s.counts.profiles} profiles, ${s.counts.activeTokens} active tokens, ${s.counts.bindings} bindings`,
    `Tool names:       ${s.tools.observed}${s.tools.lastListingAt ? ` (last listing ${s.tools.lastListingAt})` : ''}; ${s.tools.longNames} long; ${s.tools.reviewsPending} reviews pending`,
  );
  if (s.settingsProblems.length) lines.push(`Settings problems: ${s.settingsProblems.join(', ')}`);
  lines.push(`Last checked:     ${s.checkedAt}`);
  return lines;
}

export async function runStatus(ctx: McpContext): Promise<void> {
  const status = await ctx.sdk.mcp.status();
  emit(ctx, status, () => describeStatus(status));
}
