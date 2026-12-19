/**
 * MCP checks for `GET /api/system/diagnostics` (slice 05, T552).
 *
 * Pure: it renders a status snapshot (and what the adapter probe saw) into
 * checks. A part that was not read is `unknown`, never `pass`. A degraded
 * target is reported here and never touches the app's own health check.
 */
import type { DiagnosticCheck, McpStatusResponse } from '@hola/shared';

export type McpAdapterRead = 'read' | 'absent' | 'unreadable';

export interface McpDiagnosticsInput {
  /** Absent when the status could not be composed. */
  status?: McpStatusResponse;
  statusError?: string;
  adapter?: McpAdapterRead;
}

const mk = (c: Omit<DiagnosticCheck, 'area'>): DiagnosticCheck => ({ area: 'mcp', ...c });

export function mcpChecks(input: McpDiagnosticsInput): DiagnosticCheck[] {
  const s = input.status;
  if (!s) {
    return [mk({
      id: 'mcp-provider', status: 'unknown', summary: 'MCP status could not be read',
      evidence: input.statusError, action: 'Check the server log: docker compose logs hola-server',
    })];
  }
  if (!s.hostGate.enabled) {
    return [mk({ id: 'mcp-provider', status: 'pass', summary: 'MCP is not installed on this host', evidence: 'host gate off' })];
  }
  if (s.operatorSwitch.state === 'unreadable') {
    return [mk({
      id: 'mcp-provider', status: 'warn', summary: 'The MCP operator switch could not be read; the gateway is held off',
      evidence: 'operator switch unreadable', action: 'Check config/mcp/provider.json is readable by the server, then retry',
    })];
  }
  if (s.effective === 'off') {
    const restored = s.operatorSwitch.state === 'off' && s.operatorSwitch.reason === 'restore';
    return [restored
      ? mk({
        id: 'mcp-provider', status: 'warn', summary: 'MCP was switched off by a restore',
        evidence: 'operator switch off (restore)', action: 'Enable MCP from the MCP page or `hola mcp enable` once the restore is verified',
      })
      : mk({ id: 'mcp-provider', status: 'pass', summary: 'MCP is switched off by the operator', evidence: 'operator switch off' })];
  }

  const checks: DiagnosticCheck[] = [];
  const g = s.gateway;
  const p = s.provider;
  const failClosed = p.reason === 'stopped-fail-closed' || g?.reason === 'stopped-fail-closed';
  if (p.state === 'healthy') {
    checks.push(mk({ id: 'mcp-provider', status: 'pass', summary: 'MCP provider is healthy', evidence: `provider ${p.state}` }));
  } else if (p.state === 'degraded' || p.state === 'denied') {
    checks.push(mk({
      id: 'mcp-provider', status: failClosed ? 'fail' : 'warn',
      summary: failClosed ? 'The MCP gateway stopped fail-closed' : `MCP provider is ${p.state}`,
      evidence: `provider ${p.state}${p.reason ? ` (${p.reason})` : ''}`,
      action: 'Open the MCP page for the reason, fix it, then run `hola mcp reconcile`',
    }));
  } else {
    checks.push(mk({
      id: 'mcp-provider', status: 'warn', summary: `MCP provider is ${p.state}, not yet healthy`,
      evidence: `provider ${p.state}${p.reason ? ` (${p.reason})` : ''}`, action: 'Wait for the gateway to confirm, or run `hola mcp reconcile`',
    }));
  }

  checks.push(s.settingsProblems.length === 0
    ? mk({ id: 'mcp-settings', status: 'pass', summary: 'MCP settings are valid' })
    : mk({
      id: 'mcp-settings', status: 'warn', summary: 'Some MCP settings are invalid',
      evidence: s.settingsProblems.join(', '), action: 'Correct the named settings in the server environment and restart',
    }));

  if (!g) {
    checks.push(mk({ id: 'mcp-gateway', status: 'unknown', summary: 'Gateway state was not read', action: 'Retry; check the server log' }));
  } else if (g.state === 'healthy') {
    checks.push(mk({ id: 'mcp-gateway', status: 'pass', summary: 'The MCP gateway confirmed its configuration', evidence: `generation ${g.appliedGeneration}` }));
  } else {
    checks.push(mk({
      id: 'mcp-gateway', status: g.state === 'degraded' && failClosed ? 'fail' : 'warn',
      summary: `The MCP gateway is ${g.state}`,
      evidence: `desired ${g.desiredGeneration}, applied ${g.appliedGeneration}${g.reason ? `, ${g.reason}` : ''}`,
      action: 'Run `hola mcp reconcile`; if it persists, check the gateway container log',
    }));
  }

  switch (input.adapter) {
    case 'read':
      checks.push(mk({ id: 'mcp-adapter', status: 'pass', summary: 'The auth adapter container is readable' }));
      break;
    case 'absent':
      checks.push(mk({
        id: 'mcp-adapter', status: 'fail', summary: 'The auth adapter container is absent',
        action: 'Run `hola mcp reconcile` to recreate it',
      }));
      break;
    default:
      checks.push(mk({
        id: 'mcp-adapter', status: 'unknown', summary: 'The auth adapter was not read',
        action: 'Check the Docker daemon is reachable, then retry',
      }));
  }

  const route = s.endpoint.route;
  checks.push(route === 'emitted'
    ? mk({ id: 'mcp-route', status: 'pass', summary: 'The MCP route is published', evidence: s.endpoint.url ? 'url present' : undefined })
    : mk({
      id: 'mcp-route', status: 'warn', summary: 'The MCP route is withheld',
      evidence: s.endpoint.routeReason, action: 'Resolve the gateway state above; the route returns once it is confirmed',
    }));

  if (!s.auth.holaTokens && s.auth.oauth.state === 'not-offered') {
    checks.push(mk({ id: 'mcp-oauth', status: 'pass', summary: 'Sign-in with an account is not offered', evidence: 'tokens only' }));
  } else if (s.auth.oauth.state === 'ready') {
    checks.push(mk({ id: 'mcp-oauth', status: 'pass', summary: 'Sign-in with an account is ready' }));
  } else if (s.auth.oauth.state === 'unavailable') {
    checks.push(mk({
      id: 'mcp-oauth', status: 'warn', summary: 'Sign-in with an account is unavailable',
      action: 'Check the identity provider is reachable; tokens still work',
    }));
  } else {
    checks.push(mk({ id: 'mcp-oauth', status: 'pass', summary: 'Sign-in with an account is not offered' }));
  }

  const t = s.counts.targets;
  if (!g) {
    checks.push(mk({ id: 'mcp-targets', status: 'unknown', summary: 'Targets were not read', action: 'Retry; check the server log' }));
  } else if (t.degraded > 0) {
    checks.push(mk({
      id: 'mcp-targets', status: 'warn', summary: `${t.degraded} MCP target(s) degraded`,
      evidence: `active ${t.active}, pending ${t.pending}, degraded ${t.degraded}, withdrawn ${t.withdrawn}`,
      action: 'Open the MCP targets list for each reason; the apps themselves are unaffected',
    }));
  } else {
    checks.push(mk({
      id: 'mcp-targets', status: 'pass', summary: `${t.active} MCP target(s) active`,
      evidence: `active ${t.active}, pending ${t.pending}, degraded 0, withdrawn ${t.withdrawn}`,
    }));
  }

  if (s.tools.observed === 'not-observed' && t.active > 0) {
    checks.push(mk({
      id: 'mcp-tools', status: 'unknown', summary: 'Tool names have not been observed for the active targets',
      action: 'Run a tool listing from the MCP page or `hola mcp tools list`',
    }));
  } else if (s.tools.longNames > 0 || s.tools.reviewsPending > 0) {
    checks.push(mk({
      id: 'mcp-tools', status: 'warn', summary: 'Some tools need attention',
      evidence: `long names ${s.tools.longNames}, reviews pending ${s.tools.reviewsPending}`,
      action: 'Review the flagged tools on the MCP page',
    }));
  } else {
    checks.push(mk({ id: 'mcp-tools', status: 'pass', summary: `Tool coverage: ${s.tools.observed}` }));
  }
  return checks;
}
