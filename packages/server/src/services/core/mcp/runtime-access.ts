/**
 * Slice 04's part of the runtime (the access service and the upstream credential writer). It builds
 * both from `rt` and `deps` and sets the `access` and `credentials` slots. Both are always built; a
 * disabled platform never starts them (the runtime's boot stops before them).
 */

import { createHash } from 'node:crypto';

import { RealMcpAccessService, type McpAccessAuditEvent } from './access';
import { RealMcpUpstreamCredentials } from './upstream-credentials';
import type { McpRuntime, McpRuntimeDeps } from './types';

/**
 * A binding's target is the user's Authentik UUID (the OAuth `sub`); the audit log never holds a clear
 * subject, so it records `oauth:<12 hex of sha256(sub)>` (contracts/mcp-control-api.md § Types).
 */
export function auditTargetOf(event: McpAccessAuditEvent): string {
  if (event.action === 'binding.create' || event.action === 'binding.delete') return `oauth:${createHash('sha256').update(event.target).digest('hex').slice(0, 12)}`;
  return event.target;
}

export function buildAccessParts(rt: McpRuntime, deps: McpRuntimeDeps): void {
  const env = deps.env ?? process.env;
  rt.access = new RealMcpAccessService({
    files: rt.files,
    paths: rt.paths,
    adapterStore: rt.adapterStore,
    docker: deps.docker,
    env,
    deployments: () => rt.deployments(),
    apply: () => rt.gateway,
    // One closed audit line per access mutation (D05-11); the log never throws into the mutation.
    audit: (event) => {
      void rt.audit.append({ action: event.action, ...(event.by ? { by: event.by } : {}), target: auditTargetOf(event), outcome: 'ok' });
    },
    onQuarantine: () => rt.providerSwitch.quarantine(),
  });
  rt.credentials = new RealMcpUpstreamCredentials(rt.files, rt.paths);
}
