/**
 * Wiring hook for slice 04 (the access service and the upstream credential
 * writer). Empty in the shared foundation: it leaves `rt.access` and
 * `rt.credentials` absent, so the runtime reports `not-built` for them and
 * serves nothing. Slice 04 owns this file from here on: it constructs the
 * access service and the credential writer from `rt` and `deps` and sets the
 * `access` and `credentials` slots.
 */

import type { McpRuntime, McpRuntimeDeps } from './types';

export function wireAccessParts(rt: McpRuntime, deps: McpRuntimeDeps): void {
  void rt;
  void deps;
}
