/**
 * MCP aggregation service (spec 002, slice 02; D02-9, D02-10).
 *
 * Slice 02 owns the provider switch, the provider state and each endpoint's
 * participation state. There is no gateway yet: nothing here starts a listener
 * or sends a request. Real and Mock implement one interface (constitution IV).
 *
 * Nothing in this file holds or returns a secret value: an endpoint is
 * described by names, numbers and ids.
 */

import type {
  AppMcpEndpoint,
  McpDeniedReason,
  McpEndpointConsent,
  McpEndpointResolution,
  McpParticipationState,
  McpProviderState,
} from '@hola/shared';

import { getLogger } from '../../lib/logger';
import { mcpSnapshot, sameMcpSnapshot } from './manifest-mcp';
import type { McpAddressFailure } from './mcp-identity';
import { resolveIsolationMode, type IsolationMode } from './platform-attachments';

/**
 * Resolve `HOLA_MCP_ENABLED`, the provider switch. Unset, empty or `false`
 * → off; `true` (any case) → on; anything else → off with a warning: fail
 * closed, like `resolveIsolationMode` — a typo must never switch a data-plane
 * capability on.
 */
export function resolveMcpProvider(raw: string | undefined = process.env.HOLA_MCP_ENABLED): { enabled: boolean; warning?: string } {
  const v = raw?.trim().toLowerCase();
  if (!v || v === 'false') return { enabled: false };
  if (v === 'true') return { enabled: true };
  return { enabled: false, warning: `HOLA_MCP_ENABLED='${raw}' is not 'true' or 'false'; MCP aggregation stays off.` };
}

/** The gateway container's Docker name (`HOLA_MCP_GATEWAY_CONTAINER`, default `hola-mcp-gateway`). */
export function resolveMcpGatewayContainer(raw: string | undefined = process.env.HOLA_MCP_GATEWAY_CONTAINER): string {
  return raw?.trim() || 'hola-mcp-gateway';
}

/** What the reconciler last saw for one deployment's `mcp` channel. */
export interface McpAttachmentObservation {
  /** The gateway container exists on this host (`undefined`: not observed). */
  gatewayPresent?: boolean;
  /** The reconciler refused to attach anything to this deployment's network (the reason, never a secret). */
  refused?: string;
  /** Per consented service: the address reader's verdict (`ok` when exactly one running container with an IPv4 address). */
  services: Record<string, 'ok' | McpAddressFailure>;
}

export interface McpParticipationInput {
  deploymentId: string;
  /** Endpoints the active release declares, read through `mcpEndpoints()`. */
  endpoints: readonly AppMcpEndpoint[];
  /** The active release's finalized resolution, per endpoint id. */
  resolution: Readonly<Record<string, McpEndpointResolution>> | undefined;
  /** `mcpEnabled` on the deployment record. */
  mcpEnabled: boolean;
  /** `mcpConsents` on the deployment record. */
  consents: readonly McpEndpointConsent[];
}

export interface McpAggregationService {
  /** The rollup's provider state for `mcp@1`. */
  providerStatus(): McpProviderState;
  /** Per-endpoint participation, computed from records and observations, never stored. */
  participation(input: McpParticipationInput): McpParticipationState[];
  /** Replace what the reconciler last saw for a deployment. */
  observe(deploymentId: string, observation: McpAttachmentObservation): void;
  /** Forget a deployment's observation (uninstalled). */
  forget(deploymentId: string): void;
}

interface Conditions {
  provider: boolean;
  isolation: IsolationMode;
  gatewayContainer: string;
}

export function computeProviderState(c: Pick<Conditions, 'provider' | 'isolation'>): McpProviderState {
  if (c.isolation === 'legacy') return { state: 'denied', reason: 'legacy-isolation' };
  return { state: c.provider ? 'enabled' : 'available' };
}

/** Pure participation rules (data-model.md §7). `active`/`degraded` are slice 03's and are never produced here. */
export function computeParticipation(
  input: McpParticipationInput,
  c: Conditions,
  observation: McpAttachmentObservation | undefined,
): McpParticipationState[] {
  return input.endpoints.map((endpoint): McpParticipationState => {
    const endpointId = endpoint.id;
    const resolution = input.resolution?.[endpointId];
    if (resolution?.status === 'invalid') return { endpointId, state: 'invalid', reason: resolution.reason };
    if (resolution?.status !== 'ok') return { endpointId, state: 'invalid' };
    if (!input.mcpEnabled) return { endpointId, state: 'declared' };

    const snapshot = mcpSnapshot(endpoint, resolution);
    const consent = input.consents.find((x) => x.endpointId === endpointId);
    if (!consent || !sameMcpSnapshot(consent.snapshot, snapshot)) return { endpointId, state: 'pending-consent' };

    const denied = (reason: McpDeniedReason, detail?: string): McpParticipationState => ({
      endpointId,
      state: 'denied',
      reason,
      ...(detail ? { detail } : {}),
    });
    if (c.isolation === 'legacy') return denied('legacy-isolation');
    if (!c.provider) return denied('provider-disabled');
    if (observation?.gatewayPresent === false) {
      return denied('attachment-refused', `the gateway container '${c.gatewayContainer}' does not exist on this host`);
    }
    if (observation?.refused) return denied('attachment-refused', observation.refused);
    const seen = observation?.services[endpoint.service];
    if (seen === 'not-running') return denied('not-running');
    if (seen === 'multi-replica') return denied('multi-replica');
    if (seen === 'unreadable') return denied('attachment-refused', `the address of service '${endpoint.service}' could not be read`);
    return { endpointId, state: 'consented' };
  });
}

/** Reads the provider switch and isolation mode from the environment on every call. */
export class RealMcpAggregationService implements McpAggregationService {
  private readonly observations = new Map<string, McpAttachmentObservation>();

  constructor(private readonly env: Record<string, string | undefined> = process.env) {}

  private conditions(): Conditions {
    return {
      provider: resolveMcpProvider(this.env.HOLA_MCP_ENABLED).enabled,
      isolation: resolveIsolationMode(this.env.HOLA_APP_NETWORK_ISOLATION).mode,
      gatewayContainer: resolveMcpGatewayContainer(this.env.HOLA_MCP_GATEWAY_CONTAINER),
    };
  }

  providerStatus(): McpProviderState {
    return computeProviderState(this.conditions());
  }

  participation(input: McpParticipationInput): McpParticipationState[] {
    return computeParticipation(input, this.conditions(), this.observations.get(input.deploymentId));
  }

  observe(deploymentId: string, observation: McpAttachmentObservation): void {
    this.observations.set(deploymentId, observation);
  }

  forget(deploymentId: string): void {
    this.observations.delete(deploymentId);
  }

  /** Log the provider state once at startup (T049), naming the switch and never an endpoint secret. */
  logStartup(): void {
    const switchState = resolveMcpProvider(this.env.HOLA_MCP_ENABLED);
    const logger = getLogger().child({ service: 'McpAggregationService' });
    if (switchState.warning) logger.warn(switchState.warning);
    const status = this.providerStatus();
    logger.info('MCP aggregation provider state', { state: status.state, ...(status.reason ? { reason: status.reason } : {}) });
  }
}

/** Settable conditions for tests; the same rules as Real over what the test sets. */
export class MockMcpAggregationService implements McpAggregationService {
  provider = false;
  isolation: IsolationMode = 'enforce';
  gatewayContainer = 'hola-mcp-gateway';
  readonly observations = new Map<string, McpAttachmentObservation>();

  providerStatus(): McpProviderState {
    return computeProviderState(this);
  }

  participation(input: McpParticipationInput): McpParticipationState[] {
    return computeParticipation(input, this, this.observations.get(input.deploymentId));
  }

  observe(deploymentId: string, observation: McpAttachmentObservation): void {
    this.observations.set(deploymentId, observation);
  }

  forget(deploymentId: string): void {
    this.observations.delete(deploymentId);
  }

  logStartup(): void {}
}
