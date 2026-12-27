/**
 * Slice 03's part of the runtime: constructs the gateway service and sets the `gateway` slot, and,
 * with the provider on, the target-id ledger. Slice 03 owns this file.
 *
 * With the MCP provider off (`HOLA_MCP_ENABLED` not `true`) the gateway is still built (the slot is
 * always present) but the runtime never starts it, and no ledger is built: no file is written and
 * no barrier is raised.
 */

import { DEFAULT_AGENTGATEWAY_IMAGE } from '../platform-images';
import { resolveMcpProvider } from '../mcp-aggregation';
import { McpGatewayAdminClient } from './admin-client';
import { RealMcpGatewayService } from './gateway';
import { resolveMcpSettings } from './settings';
import { McpTargetLedger } from './target-ledger';
import {
  MCP_PLATFORM_NETWORK,
  MCP_VOLUMES,
  resolveMcpAuthContainer,
  type McpRuntime,
  type McpRuntimeDeps,
} from './types';

/** The adapter's Compose service name (`mcp-auth`, slice 04). */
const ADAPTER_SERVICE = 'mcp-auth';

export function buildGatewayParts(rt: McpRuntime, deps: McpRuntimeDeps): void {
  const env = deps.env ?? process.env;
  const settings = resolveMcpSettings(env);
  if (resolveMcpProvider(env.HOLA_MCP_ENABLED).enabled)
    rt.targetLedger = McpTargetLedger.unloaded(rt.files, rt.paths.targetLedger);
  rt.gateway = new RealMcpGatewayService(rt, new McpGatewayAdminClient(rt.paths.adminSocket), {
    image: env.HOLA_MCP_GATEWAY_IMAGE?.trim() || DEFAULT_AGENTGATEWAY_IMAGE,
    volumes: { gateway: MCP_VOLUMES.gateway, secrets: MCP_VOLUMES.secrets },
    container: env.HOLA_MCP_GATEWAY_CONTAINER?.trim() || 'hola-mcp-gateway',
    network: MCP_PLATFORM_NETWORK,
    adapter: { container: resolveMcpAuthContainer(env.HOLA_MCP_AUTH_CONTAINER), service: ADAPTER_SERVICE },
    prm: () => rt.access.protectedResourceMetadata(),
    limits: {
      rateLimitPerMinute: settings.rateLimitPerMinute,
      responseIdleTimeoutSeconds: settings.responseIdleTimeoutSeconds,
      maxInFlightRequests: settings.maxInFlightRequests,
    },
    onChange: () => {
      // A target id the ledger no longer holds takes its tool observations with it. Only a ledger that was
      // read says what is held: an unread or unreadable one holds nothing, and would retire every observation
      // and every all-tools review baseline.
      if (rt.targetLedger?.available)
        void rt.observations?.retire(new Set(rt.targetLedger.held().map((t) => t.targetId))).catch(() => undefined);
      rt.notifyChange();
    },
  });
}
