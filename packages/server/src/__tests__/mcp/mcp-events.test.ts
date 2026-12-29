/**
 * `mcp_update` events (spec 002, slice 05, D05-5): published on a change of the effective state, the gateway
 * state, its reason or the applied generation, from the runtime's own change signal, never per request.
 */
import { describe, expect, test } from 'bun:test';

import type { McpAuditEvent, McpGatewayStatus, SSEEvent } from '@hola/shared';

import { InProcessEventBus } from '../../services/core/event-bus';
import { MockMcpGatewayService } from '../../services/core/mcp/gateway';
import { publishMcpEvents } from '../../services/core/mcp/events';
import { createMockMcpRuntime } from '../../services/core/mcp/runtime';

const status = (over: Partial<McpGatewayStatus> = {}): McpGatewayStatus => ({
  state: 'healthy',
  desiredGeneration: 1,
  appliedGeneration: 1,
  barrier: { profiles: 0 },
  route: 'emitted',
  limits: { rateLimitPerMinute: 600, responseIdleTimeoutSeconds: 120, maxInFlightRequests: 64 },
  concurrencyBound: 'ingress',
  toolNames: 'not-observed',
  targets: [],
  ...over,
});

function world() {
  const rt = createMockMcpRuntime({ enabled: true });
  const gateway = new MockMcpGatewayService();
  rt.gateway = gateway;
  const bus = new InProcessEventBus();
  const seen: SSEEvent[] = [];
  bus.subscribe((e) => void seen.push(e));
  const stop = publishMcpEvents(rt, bus, { now: () => new Date('2026-12-19T10:00:00Z') });
  const audit = () => (rt.audit as unknown as { events: McpAuditEvent[] }).events;
  return { rt, gateway, seen, stop, audit };
}

describe('mcp_update', () => {
  test('a change of gateway state publishes exactly the contract fields; an identical notification does not', () => {
    const w = world();
    w.gateway.setStatus(
      status({ state: 'degraded', reason: 'validate-failed', desiredGeneration: 3, appliedGeneration: 2 }),
    );
    w.rt.notifyChange();
    w.rt.notifyChange();
    expect(w.seen).toEqual([
      {
        type: 'mcp_update',
        data: {
          effective: 'on',
          gatewayState: 'degraded',
          reason: 'validate-failed',
          desiredGeneration: 3,
          appliedGeneration: 2,
          at: '2026-12-19T10:00:00.000Z',
        },
      },
    ]);
  });

  test('a change of desired generation alone is not an event; a change of applied generation is', () => {
    const w = world();
    w.gateway.setStatus(status({ desiredGeneration: 2 }));
    w.rt.notifyChange();
    expect(w.seen).toHaveLength(0);
    w.gateway.setStatus(status({ desiredGeneration: 2, appliedGeneration: 2 }));
    w.rt.notifyChange();
    expect(w.seen).toHaveLength(1);
  });

  test('the effective state is part of the signature', async () => {
    const w = world();
    await w.rt.providerSwitch.set({ enabled: false });
    w.rt.notifyChange();
    expect(w.seen).toHaveLength(1);
    expect((w.seen[0] as { data: { effective: string } }).data.effective).toBe('off');
  });

  test('after stop() nothing is published', () => {
    const w = world();
    w.stop();
    w.gateway.setStatus(status({ state: 'degraded', reason: 'gateway-absent' }));
    w.rt.notifyChange();
    expect(w.seen).toHaveLength(0);
  });

  test('the event carries no target, profile, token or address', () => {
    const w = world();
    w.gateway.setStatus(
      status({
        state: 'degraded',
        reason: 'apply-unconfirmed',
        lastError: 'upstream 172.30.0.10 hola_mcp_x',
        targets: [{ targetId: 'abcdefghij', deploymentId: 'd', endpointId: 'e', state: 'active' }],
      }),
    );
    w.rt.notifyChange();
    const blob = JSON.stringify(w.seen);
    for (const forbidden of ['abcdefghij', '172.30.0.10', 'hola_mcp_', 'lastError', 'targets'])
      expect(blob).not.toContain(forbidden);
  });
});

describe('gateway.apply audit', () => {
  test('one event per apply-state transition, with the closed outcome', () => {
    const w = world();
    w.gateway.setStatus(status({ state: 'degraded', reason: 'validate-failed', desiredGeneration: 2 }));
    w.rt.notifyChange();
    w.rt.notifyChange();
    w.gateway.setStatus(status({ state: 'degraded', reason: 'apply-unconfirmed', desiredGeneration: 2 }));
    w.rt.notifyChange();
    w.gateway.setStatus(status({ state: 'degraded', reason: 'stopped-fail-closed', desiredGeneration: 2 }));
    w.rt.notifyChange();
    w.gateway.setStatus(status({ desiredGeneration: 2, appliedGeneration: 2 }));
    w.rt.notifyChange();
    expect(w.audit().map((e) => `${e.action}:${e.outcome}:${e.reason ?? ''}`)).toEqual([
      'gateway.apply:validate-failed:validate-failed',
      'gateway.apply:apply-unconfirmed:apply-unconfirmed',
      'gateway.apply:stopped-fail-closed:stopped-fail-closed',
      'gateway.apply:confirmed:',
    ]);
    expect(w.audit().at(-1)?.generation).toBe(2);
  });

  test('degraded reasons that are not an apply outcome are events but not audited', () => {
    const w = world();
    w.gateway.setStatus(status({ state: 'degraded', reason: 'gateway-absent' }));
    w.rt.notifyChange();
    expect(w.seen).toHaveLength(1);
    expect(w.audit()).toEqual([]);
  });

  test('an enable that only records the switch (#820) publishes nothing and audits no apply', async () => {
    const w = world();
    w.gateway.setStatus(status());
    w.rt.notifyChange();
    w.seen.length = 0;
    expect(w.rt.providerSwitch.operator()).toEqual({ state: 'absent' });
    expect(await w.rt.setEnabled(true, 'Administrator')).toEqual({ changed: false, recorded: true });
    expect(w.rt.providerSwitch.operator()).toMatchObject({ state: 'on', reason: 'operator' });
    expect(w.seen).toEqual([]);
    expect(w.audit()).toEqual([]);
    expect(w.gateway.calls).toEqual([]);
  });
});
