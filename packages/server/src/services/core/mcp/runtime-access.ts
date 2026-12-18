/**
 * Slice 04's part of the runtime (the access service and the upstream credential writer). It builds
 * both from `rt` and `deps` and sets the `access` and `credentials` slots. Both are always built; a
 * disabled platform never starts them (the runtime's boot stops before them).
 */

import { RealMcpAccessService } from './access';
import { RealMcpUpstreamCredentials } from './upstream-credentials';
import type { McpRuntime, McpRuntimeDeps } from './types';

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
  });
  rt.credentials = new RealMcpUpstreamCredentials(rt.files, rt.paths);
}
