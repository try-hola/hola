/**
 * Publishes `mcp_update` on the global event stream (spec 002, slice 05, D05-5) and records the apply outcomes
 * in the control audit log. It follows the runtime's own change signal, so a request never publishes by itself,
 * and an unchanged signature publishes nothing. The event carries states and generations only.
 */
import type { McpAuditEvent, McpGatewayStatus, SSEMcpUpdateEvent } from '@hola/shared';

import type { EventBus } from '../event-bus';
import type { McpRuntime } from './types';

type ApplyOutcome = NonNullable<McpAuditEvent['outcome']> & ('confirmed' | 'validate-failed' | 'apply-unconfirmed' | 'stopped-fail-closed');
const APPLY_REASONS = new Set<string>(['validate-failed', 'apply-unconfirmed', 'stopped-fail-closed']);

interface Snapshot {
  effective: 'on' | 'off';
  gatewayState: McpGatewayStatus['state'];
  reason?: string;
  applied: number;
}

const signature = (s: Snapshot): string => JSON.stringify([s.effective, s.gatewayState, s.reason ?? null, s.applied]);

export function publishMcpEvents(rt: McpRuntime, bus: EventBus, options: { now?: () => Date } = {}): () => void {
  const now = options.now ?? (() => new Date());
  const read = (): { snapshot: Snapshot; desired: number } => {
    const g = rt.gateway.status();
    return {
      snapshot: { effective: rt.providerSwitch.effective().on ? 'on' : 'off', gatewayState: g.state, ...(g.reason ? { reason: g.reason } : {}), applied: g.appliedGeneration },
      desired: g.desiredGeneration,
    };
  };

  let last = read().snapshot;
  const unsubscribe = rt.onChange(() => {
    const { snapshot, desired } = read();
    if (signature(snapshot) === signature(last)) return;
    const previous = last;
    last = snapshot;

    const data: SSEMcpUpdateEvent['data'] = {
      effective: snapshot.effective,
      gatewayState: snapshot.gatewayState,
      ...(snapshot.reason ? { reason: snapshot.reason } : {}),
      desiredGeneration: desired,
      appliedGeneration: snapshot.applied,
      at: now().toISOString(),
    };
    bus.emit({ type: 'mcp_update', data });

    let outcome: ApplyOutcome | undefined;
    if (snapshot.gatewayState === 'degraded' && snapshot.reason && APPLY_REASONS.has(snapshot.reason)) outcome = snapshot.reason as ApplyOutcome;
    else if (snapshot.gatewayState === 'healthy' && (snapshot.applied !== previous.applied || (previous.reason !== undefined && APPLY_REASONS.has(previous.reason)))) outcome = 'confirmed';
    if (outcome) {
      void rt.audit.append({
        action: 'gateway.apply',
        outcome,
        generation: outcome === 'confirmed' ? snapshot.applied : desired,
        ...(outcome === 'confirmed' ? {} : { reason: outcome }),
      });
    }
  });
  return unsubscribe;
}
