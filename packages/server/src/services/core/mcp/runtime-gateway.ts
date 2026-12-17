/**
 * Wiring hook for slice 03 (the gateway). Empty in the shared foundation:
 * it leaves `rt.gateway` absent, so the runtime reports `not-built` for it and
 * serves nothing. Slice 03 owns this file from here on: it constructs the
 * gateway service from `rt` and `deps` and sets the `gateway` slot.
 */

import type { McpRuntime, McpRuntimeDeps } from './types';

export function wireGatewayParts(rt: McpRuntime, deps: McpRuntimeDeps): void {
  void rt;
  void deps;
}
