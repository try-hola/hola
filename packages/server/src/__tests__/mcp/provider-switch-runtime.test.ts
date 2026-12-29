/**
 * Disable and enable at run time (spec 002, slice 05, D05-2): the order of the steps is the
 * contract. Off is fail closed: every credential is barred BEFORE the route is withheld; on runs the
 * boot order again and the bars lower only after a confirmed apply.
 */
import { describe, expect, test } from 'bun:test';

import type { DeploymentService } from '../../services/core/deployment';
import { RealMcpAggregationService } from '../../services/core/mcp-aggregation';
import { MockMcpAdapterStoreWriter } from '../../services/core/mcp/adapter-store-writer';
import { MockMcpAccessService } from '../../services/core/mcp/access';
import { MockMcpGatewayService } from '../../services/core/mcp/gateway';
import { MockMcpFileStore } from '../../services/core/mcp/files';
import {
  MockMcpProviderSwitch,
  RealMcpProviderSwitch,
  type McpSwitchFile,
} from '../../services/core/mcp/provider-switch';
import { createMockMcpRuntime } from '../../services/core/mcp/runtime';
import { mcpPaths, type McpRuntime } from '../../services/core/mcp/types';
import { T1, target, World } from './gateway-world';

const OFF_FILE: McpSwitchFile = { version: 1, enabled: false, changedAt: '2026-12-01T00:00:00Z', reason: 'operator' };

function build(opts: { hostGate?: boolean; file?: McpSwitchFile; isolation?: 'enforce' | 'legacy' } = {}) {
  const log: string[] = [];
  const sw = new MockMcpProviderSwitch({ hostGate: opts.hostGate ?? true, ...(opts.file ? { file: opts.file } : {}) });
  const set = sw.set.bind(sw);
  sw.set = async (update, by) => {
    log.push(`switch:${update.enabled ? 'on' : 'off'}`);
    return set(update, by);
  };
  const recordOnIfAbsent = sw.recordOnIfAbsent.bind(sw);
  sw.recordOnIfAbsent = async (by) => {
    log.push('switch:on');
    return recordOnIfAbsent(by);
  };
  const store = new MockMcpAdapterStoreWriter();
  for (const m of ['barAll', 'lowerBarrier', 'raiseBarrier'] as const) {
    const original = store[m].bind(store) as (...a: never[]) => Promise<void>;
    (store as unknown as Record<string, unknown>)[m] = async (...args: unknown[]) => {
      log.push(m);
      return (original as (...a: unknown[]) => Promise<void>)(...args);
    };
  }
  const rt: McpRuntime = createMockMcpRuntime({
    enabled: opts.hostGate ?? true,
    providerSwitch: sw,
    adapterStore: store,
  });
  const gateway = new MockMcpGatewayService();
  for (const m of ['beginBoot', 'start', 'stop', 'setRoute'] as const) {
    const original = (gateway[m] as (...a: unknown[]) => unknown).bind(gateway);
    (gateway as unknown as Record<string, unknown>)[m] = async (...args: unknown[]) => {
      log.push(
        m === 'setRoute'
          ? `route:${(args[0] as { state: string; reason?: string }).reason ?? (args[0] as { state: string }).state}`
          : m,
      );
      return original(...args);
    };
  }
  rt.gateway = gateway;
  const access = new MockMcpAccessService() as unknown as { start: (l: unknown) => Promise<void> };
  const accessStart = access.start.bind(access);
  access.start = async (l) => {
    log.push('access.start');
    return accessStart(l);
  };
  rt.access = access as never;
  rt.bindDeployments({
    requestMcpReconcile: async () => {
      log.push('reconcile');
    },
    networkIsolationMode: () => opts.isolation ?? 'enforce',
  } as unknown as DeploymentService);
  return { rt, sw, log, gateway };
}

describe('disable', () => {
  test('writes the switch → bars every profile → withholds the route → stops the loop → requests a reconcile', async () => {
    const { rt, log, sw } = build();
    await rt.start();
    log.length = 0;
    await rt.setEnabled(false, 'Administrator');
    expect(log).toEqual(['switch:off', 'barAll', 'route:provider-disabled', 'stop', 'reconcile']);
    expect(sw.effective()).toEqual({ on: false, reason: 'operator-disabled' });
    expect(sw.operator()).toMatchObject({ state: 'off', changedBy: 'Administrator' });
  });

  test('a failed switch write stops everything: nothing is barred, withheld or stopped, and the error is the 503', async () => {
    const { rt, log, sw } = build();
    await rt.start();
    sw.failWrites = true;
    log.length = 0;
    await expect(rt.setEnabled(false)).rejects.toMatchObject({ code: 'MCP_OPERATOR_SWITCH_UNAVAILABLE' });
    expect(log).toEqual(['switch:off']);
  });

  test('participation reads denied: provider-disabled once the switch is off (O6)', async () => {
    const { rt, sw } = build();
    const aggregation = new RealMcpAggregationService({ HOLA_MCP_ENABLED: 'true' });
    aggregation.setOperatorSource(() => sw);
    const snapshot = { service: 'api', port: 3000, path: '/mcp/', authMode: 'none' as const };
    const input = {
      deploymentId: 'd',
      endpoints: [
        {
          id: 'a',
          transport: 'streamable-http' as const,
          service: 'api',
          port: 3000,
          path: '/mcp/',
          auth: { mode: 'none' as const },
        },
      ],
      resolution: { a: { status: 'ok' as const, path: '/mcp/' } },
      mcpEnabled: true,
      consents: [
        { endpointId: 'a', releaseId: 'r', targetId: 'abcdefghij', snapshot, consentedAt: '2026-12-17T00:00:00Z' },
      ],
    };
    expect(aggregation.participation(input)[0]).toMatchObject({ state: 'consented' });
    await rt.start();
    await rt.setEnabled(false);
    expect(aggregation.participation(input)[0]).toMatchObject({ state: 'denied', reason: 'provider-disabled' });
    expect(aggregation.providerStatus()).toEqual({ state: 'available', reason: 'operator-disabled' });
    await rt.setEnabled(true);
    expect(aggregation.participation(input)[0]).toMatchObject({ state: 'consented' });
  });
});

describe('enable', () => {
  test('writes the switch, then the boot order; the bars lower only inside the confirmed apply', async () => {
    const { rt, log } = build({ file: OFF_FILE });
    await rt.start();
    // Started with the switch off: access is up, the gateway loop is stopped (a periodic or access
    // request runs no pass), and every profile stays barred.
    expect(log).toEqual(['beginBoot', 'access.start', 'stop']);
    log.length = 0;
    await rt.setEnabled(true, 'Administrator');
    expect(log).toEqual(['switch:on', 'beginBoot', 'start', 'reconcile']);
    expect(log).not.toContain('lowerBarrier'); // the gateway's own apply lowers them, after confirmation
  });

  test('a runtime whose boot never started access starts it on enable, in the boot order', async () => {
    const { rt, log } = build({ file: OFF_FILE });
    // The boot has not run (e.g. a failed first attempt); enable runs the whole order.
    await rt.setEnabled(true);
    expect(log).toEqual(['switch:on', 'beginBoot', 'access.start', 'start', 'reconcile']);
  });

  test('with the host gate off → MCP_NOT_INSTALLED, the host step in action, nothing started', async () => {
    const { rt, log } = build({ hostGate: false });
    const err = await rt.setEnabled(true).catch((e) => e);
    expect(err).toMatchObject({ code: 'MCP_NOT_INSTALLED', status: 409 });
    expect(err.action).toContain('HOLA_MCP_ENABLED=true');
    expect(log).toEqual(['switch:on']);
  });

  test('under legacy isolation → MCP_LEGACY_ISOLATION and the switch is not written', async () => {
    const { rt, log, sw } = build({ file: OFF_FILE, isolation: 'legacy' });
    await expect(rt.setEnabled(true)).rejects.toMatchObject({ code: 'MCP_LEGACY_ISOLATION', status: 409 });
    expect(log).toEqual([]);
    expect(sw.effective().on).toBe(false);
  });

  test('a change is announced to subscribers on both transitions', async () => {
    const { rt } = build();
    let n = 0;
    const off = rt.onChange(() => (n += 1));
    await rt.start();
    const afterBoot = n;
    await rt.setEnabled(false);
    expect(n).toBeGreaterThan(afterBoot);
    off();
    const frozen = n;
    await rt.setEnabled(true);
    expect(n).toBe(frozen);
  });
});

describe('with the host gate on and no switch recorded (#820)', () => {
  test('enable records the switch on and runs nothing else: no boot order, no restart, no reconcile', async () => {
    const { rt, log, sw } = build();
    await rt.start();
    expect(sw.operator()).toEqual({ state: 'absent' });
    expect(sw.effective()).toEqual({ on: true });
    log.length = 0;
    expect(await rt.setEnabled(true, 'Administrator')).toEqual({ changed: false, recorded: true });
    expect(log).toEqual(['switch:on']);
    expect(sw.writes).toHaveLength(1);
    expect(sw.writes[0]).toMatchObject({ version: 1, enabled: true, reason: 'operator', changedBy: 'Administrator' });
    expect(sw.writes[0]!.exposure).toBeUndefined(); // the environment seed still decides the exposure
    expect(sw.operator()).toMatchObject({ state: 'on', reason: 'operator', changedBy: 'Administrator' });
    expect(sw.effective()).toEqual({ on: true });
  });

  test('a second enable, with the switch now on, writes nothing and reports no change', async () => {
    const { rt, log, sw } = build();
    await rt.start();
    await rt.setEnabled(true);
    log.length = 0;
    expect(await rt.setEnabled(true)).toEqual({ changed: false, recorded: false });
    expect(log).toEqual([]);
    expect(sw.writes).toHaveLength(1);
  });

  test('subscribers are told of the write (the `mcp_update` publisher drops it: its signature is unchanged)', async () => {
    const { rt } = build();
    await rt.start();
    let n = 0;
    rt.onChange(() => (n += 1));
    await rt.setEnabled(true);
    expect(n).toBeGreaterThan(0);
  });

  test('a failed write is the 503 and leaves the switch unrecorded', async () => {
    const { rt, log, sw } = build();
    await rt.start();
    sw.failWrites = true;
    log.length = 0;
    await expect(rt.setEnabled(true)).rejects.toMatchObject({ code: 'MCP_OPERATOR_SWITCH_UNAVAILABLE' });
    expect(log).toEqual(['switch:on']);
    expect(sw.operator()).toEqual({ state: 'absent' });
  });

  test('disable writes the switch off and runs the whole disable sequence', async () => {
    const { rt, log, sw } = build();
    await rt.start();
    log.length = 0;
    expect(await rt.setEnabled(false, 'Administrator')).toEqual({ changed: true, recorded: true });
    expect(log).toEqual(['switch:off', 'barAll', 'route:provider-disabled', 'stop', 'reconcile']);
    expect(sw.writes).toEqual([
      expect.objectContaining({ enabled: false, reason: 'operator', changedBy: 'Administrator' }),
    ]);
    expect(sw.operator()).toMatchObject({ state: 'off', reason: 'operator' });
  });

  test('disabling what is already off writes nothing and reports no change', async () => {
    const { rt, log, sw } = build({ file: OFF_FILE });
    await rt.start();
    log.length = 0;
    expect(await rt.setEnabled(false)).toEqual({ changed: false, recorded: false });
    expect(log).toEqual([]);
    expect(sw.writes).toEqual([]);
  });

  test('an enable that turns MCP on reports a change', async () => {
    const { rt } = build({ file: OFF_FILE });
    await rt.start();
    expect(await rt.setEnabled(true)).toEqual({ changed: true, recorded: true });
  });

  test('recordOnly never runs the enable sequence: with MCP off it writes and starts nothing', async () => {
    const { rt, log, sw } = build({ file: OFF_FILE });
    await rt.start();
    log.length = 0;
    expect(await rt.setEnabled(true, 'Administrator', { recordOnly: true })).toEqual({
      changed: false,
      recorded: false,
    });
    expect(log).toEqual([]);
    expect(sw.writes).toEqual([]);
    expect(sw.effective().on).toBe(false);
  });

  test('under legacy isolation, recording is refused like any enable: MCP_LEGACY_ISOLATION, nothing written', async () => {
    const { rt, log, sw } = build({ isolation: 'legacy' });
    await rt.start();
    log.length = 0;
    await expect(rt.setEnabled(true)).rejects.toMatchObject({ code: 'MCP_LEGACY_ISOLATION', status: 409 });
    expect(log).toEqual([]);
    expect(sw.writes).toEqual([]);
    expect(sw.operator()).toEqual({ state: 'absent' });
  });

  test('with the host gate off, enable is still MCP_NOT_INSTALLED and nothing is recorded', async () => {
    const { rt, sw } = build({ hostGate: false });
    await rt.start();
    await expect(rt.setEnabled(true)).rejects.toMatchObject({ code: 'MCP_NOT_INSTALLED', status: 409 });
    expect(sw.writes).toEqual([]);
    expect(sw.operator()).toEqual({ state: 'absent' });
  });

  test('over the real switch and file store: provider.json is written 0600 and reads back on (operator)', async () => {
    const files = new MockMcpFileStore();
    const paths = mcpPaths('/data');
    const sw = new RealMcpProviderSwitch(files, paths, {
      env: { HOLA_MCP_ENABLED: 'true' },
      now: () => new Date('2026-12-29T10:00:00Z'),
    });
    const rt = createMockMcpRuntime({ enabled: true, files, providerSwitch: sw });
    const gateway = rt.gateway as MockMcpGatewayService;
    await rt.start();
    expect(files.files.has(paths.providerSwitch)).toBe(false);
    const bootCalls = [...gateway.calls];
    expect(await rt.setEnabled(true, 'Administrator')).toEqual({ changed: false, recorded: true });
    expect(gateway.calls).toEqual(bootCalls); // no beginBoot, start or stop: the gateway is not restarted
    const file = files.files.get(paths.providerSwitch)!;
    expect(file.mode).toBe(0o600);
    expect(JSON.parse(file.content)).toEqual({
      version: 1,
      enabled: true,
      changedAt: '2026-12-29T10:00:00Z',
      changedBy: 'Administrator',
      reason: 'operator',
    });
    const again = new RealMcpProviderSwitch(files, paths, { env: { HOLA_MCP_ENABLED: 'true' } });
    await again.load();
    expect(again.operator()).toEqual({
      state: 'on',
      reason: 'operator',
      changedAt: '2026-12-29T10:00:00Z',
      changedBy: 'Administrator',
    });
  });
});

describe('the real gateway resumes after stop()', () => {
  test('start() after stop() runs the loop again, and a request while stopped is ignored', async () => {
    const world = new World();
    const gateway = world.build();
    await gateway.start();
    expect(world.config?.content).toContain('hola-mcp-g1');
    await gateway.stop();
    world.targets = [target(T1), target('cccccccccc')];
    gateway.requestApply('operator');
    await gateway.whenSettled();
    expect(world.config?.content).toContain('hola-mcp-g1'); // nothing applied while stopped
    await gateway.start();
    expect(world.config?.content).toContain('hola-mcp-g2');
    expect(gateway.status().appliedGeneration).toBe(2);
    expect(gateway.status().state).toBe('healthy');
  });
});

describe('the real gateway re-enabled in one process (D05-2)', () => {
  test('an enable whose configuration is unchanged still lowers the bars it raised, only after a confirmation', async () => {
    const world = new World();
    const gateway = world.build();
    await gateway.beginBoot();
    await gateway.start();
    await gateway.stop();
    world.log.length = 0;
    // The enable path: the boot order again, over the same desired content.
    await gateway.beginBoot();
    await gateway.start();
    const bar = world.log.findIndex((entry) => entry.startsWith('barAll('));
    const lowered = world.log.findIndex((entry) => entry.startsWith('lowerBarrier('));
    expect(bar).toBeGreaterThanOrEqual(0);
    expect(lowered).toBeGreaterThan(bar);
    expect(gateway.status().state).toBe('healthy');
  });

  test('and with no confirmation the bars stay up', async () => {
    const world = new World();
    const gateway = world.build();
    await gateway.beginBoot();
    await gateway.start();
    await gateway.stop();
    world.confirm = false;
    world.onSleep = () => void gateway.stop();
    await gateway.beginBoot();
    await gateway.start();
    expect(world.log.filter((entry) => entry.startsWith('lowerBarrier(')).length).toBe(1);
  });
});
