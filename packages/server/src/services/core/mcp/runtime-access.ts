/**
 * Wiring hook for slice 04 (the access service and the upstream credential
 * writer). It builds both from `rt` and `deps` and sets the `access` and
 * `credentials` slots, only when MCP is enabled: a disabled platform keeps
 * both absent and reports `not-built`, so nothing is served for them.
 */

import { resolveMcpProvider } from '../mcp-aggregation';
import { RealMcpAccessService } from './access';
import { RealMcpUpstreamCredentials } from './upstream-credentials';
import type { McpRuntime, McpRuntimeDeps } from './types';

export function wireAccessParts(rt: McpRuntime, deps: McpRuntimeDeps): void {
  const env = deps.env ?? process.env;
  if (!resolveMcpProvider(env.HOLA_MCP_ENABLED).enabled) return;
  rt.access = new RealMcpAccessService({
    files: rt.files,
    paths: rt.paths,
    adapterStore: rt.adapterStore,
    docker: deps.docker,
    env,
    deployments: () => rt.deployments(),
    apply: () => rt.gateway,
  });
  rt.credentials = new RealMcpUpstreamCredentials(rt.files, rt.paths);
}
