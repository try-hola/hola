/**
 * The MCP gateway through the deployment lifecycle (spec 002, slice 03, T144, FR-012, FR-013, FR-037):
 * a withdrawal comes first (before the detach, before `compose down`), is bounded and never fails
 * the job; an attachment is followed by a request for a gateway pass; the runtime starts after the
 * first chained pass. Docker and the gateway are Mocks: the real withdrawal is proven by `mcp-gateway.it.ts`.
 */
import { describe, test, expect, afterEach } from 'bun:test';
import { parse as parseYAML } from 'yaml';

import { MockMcpGatewayService } from '../../services/core/mcp/gateway';
import { createMockMcpRuntime } from '../../services/core/mcp/runtime';
import type { McpRuntime } from '../../services/core/mcp/types';
import { projectNetworkName } from '../../services/core/compose-network';
import { MCP_GATEWAY_HOLA_IP, makeMcpSystem, waitForJob, type McpSystem } from './mcp-fixture';

let sys: McpSystem;
afterEach(async () => {
  sys?.deployments.stopPlatformAttachments();
  await sys?.cleanup();
});

class OrderedGateway extends MockMcpGatewayService {
  constructor(private readonly log: string[]) {
    super();
  }
  override async withdrawDeployment(deploymentId: string): Promise<void> {
    this.log.push('withdraw');
    await super.withdrawDeployment(deploymentId);
    this.log.push('withdrawn');
  }
}

async function setup() {
  const log: string[] = [];
  const runtime: McpRuntime = createMockMcpRuntime();
  const gateway = new OrderedGateway(log);
  runtime.gateway = gateway;
  sys = await makeMcpSystem({ provider: true, runtime });
  sys.platformUp();
  const docker = sys.docker;
  const disconnect = docker.disconnectNetwork.bind(docker);
  docker.disconnectNetwork = async (network, container) => {
    log.push(`detach:${container}`);
    return disconnect(network, container);
  };
  const down = docker.composeDown.bind(docker);
  docker.composeDown = async (...args) => {
    log.push('compose-down');
    return down(...args);
  };
  const { deploymentId } = await sys.install('mcp-app', { mcpConsents: ['notes'] });
  sys.serviceRunning(deploymentId);
  await sys.deployments.revokeGrant(deploymentId, 'mcp:notes');
  await sys.deployments.addGrants(deploymentId, { mcpConsents: ['notes'] });
  await sys.deployments.settleMcpReconciles();
  log.length = 0;
  gateway.calls.length = 0;
  return { log, gateway, runtime, id: deploymentId };
}

describe('withdrawal comes first', () => {
  test('stop: withdraw, then detach, then compose down', async () => {
    const { log, gateway, id } = await setup();
    const { jobId } = await sys.deployments.executeAction(id, { action: 'stop' });
    expect((await waitForJob(sys.jobs, jobId))?.status).toBe('completed');
    expect(gateway.calls).toContain(`withdraw:${id}`);
    const withdrawn = log.indexOf('withdrawn');
    expect(withdrawn).toBeGreaterThanOrEqual(0);
    const firstDetach = log.findIndex((e) => e.startsWith('detach:'));
    const down = log.indexOf('compose-down');
    expect(firstDetach).toBeGreaterThan(withdrawn);
    expect(down).toBeGreaterThan(firstDetach);
  });

  test('delete: the withdrawal precedes the detach and the teardown', async () => {
    const { log, gateway, id } = await setup();
    await sys.deployments.deleteDeployment(id, { force: true });
    expect(gateway.calls).toContain(`withdraw:${id}`);
    const withdrawn = log.indexOf('withdrawn');
    const firstDetach = log.findIndex((e) => e.startsWith('detach:'));
    expect(withdrawn).toBeGreaterThanOrEqual(0);
    expect(firstDetach).toBeGreaterThan(withdrawn);
  });

  test('rollback: the withdrawal comes before the detach', async () => {
    const { log, gateway, id } = await setup();
    await sys.promote(id, 'mcp-app', '4.0.0').then((r) => waitForJob(sys.jobs, (r as { jobId?: string }).jobId));
    sys.serviceRunning(id);
    log.length = 0;
    gateway.calls.length = 0;
    // A rollback that restores data takes the containers down first (the detach site at that step).
    const res = await sys.deployments.rollback(id, { restoreData: true } as never);
    await waitForJob(sys.jobs, res.jobId);
    expect(gateway.calls.some((c) => c.startsWith('withdraw:'))).toBe(true);
    const withdrawn = log.indexOf('withdrawn');
    const firstDetach = log.findIndex((e) => e.startsWith('detach:'));
    expect(withdrawn).toBeGreaterThanOrEqual(0);
    if (firstDetach >= 0) expect(firstDetach).toBeGreaterThan(withdrawn);
  });

  test('compose down failing afterwards does not undo or skip the withdrawal', async () => {
    const { log, gateway, id } = await setup();
    sys.docker.composeDown = async () => {
      log.push('compose-down');
      return { success: false, output: 'boom' };
    };
    const { jobId } = await sys.deployments.executeAction(id, { action: 'stop' });
    await waitForJob(sys.jobs, jobId);
    expect(gateway.calls).toContain(`withdraw:${id}`);
    expect(log.indexOf('withdrawn')).toBeLessThan(log.indexOf('compose-down'));
  });

  test('a withdrawal that is not confirmed in the bound neither blocks nor fails the job', async () => {
    const { gateway, id } = await setup();
    gateway.withdrawDelayMs = 60_000;
    sys.deployments.mcpWithdrawBoundMs = 50;
    const started = Date.now();
    const { jobId } = await sys.deployments.executeAction(id, { action: 'stop' });
    expect((await waitForJob(sys.jobs, jobId))?.status).toBe('completed');
    expect(Date.now() - started).toBeLessThan(5000);
  });

  test('a withdrawal that throws neither blocks nor fails the job', async () => {
    const { gateway, id } = await setup();
    gateway.withdrawDeployment = async () => {
      throw new Error('gateway exploded');
    };
    const { jobId } = await sys.deployments.executeAction(id, { action: 'stop' });
    expect((await waitForJob(sys.jobs, jobId))?.status).toBe('completed');
  });
});

describe('after the attachment', () => {
  test('a deployment that is up is included and the gateway is asked for a pass', async () => {
    const { gateway, id } = await setup();
    await sys.deployments.revokeGrant(id, 'mcp:notes');
    await sys.deployments.addGrants(id, { mcpConsents: ['notes'] });
    await sys.deployments.settleMcpReconciles();
    expect(gateway.calls).toContain(`include:${id}`);
    expect(gateway.calls).toContain('requestApply:attachment');
  });

  test('a grant change reaches requestApply through the chained pass', async () => {
    const { gateway, id } = await setup();
    await sys.deployments.revokeGrant(id, 'mcp:*');
    await sys.deployments.settleMcpReconciles();
    expect(gateway.calls).toContain('requestApply:attachment');
  });

  test('a stopped deployment is not re-included by a later pass', async () => {
    const { gateway, id } = await setup();
    const { jobId } = await sys.deployments.executeAction(id, { action: 'stop' });
    await waitForJob(sys.jobs, jobId);
    await sys.deployments.settleMcpReconciles();
    gateway.calls.length = 0;
    await sys.deployments.revokeGrant(id, 'mcp:notes');
    await sys.deployments.settleMcpReconciles();
    expect(gateway.calls.some((c) => c.startsWith('include:'))).toBe(false);
  });

  test('a background pass that runs while a stop is taking the app down does not undo the withdrawal', async () => {
    const { gateway, id } = await setup();
    const background = sys.deployments as unknown as {
      reconcilePlatformAttachments(deploymentId: string): Promise<void>;
    };
    const down = sys.docker.composeDown.bind(sys.docker);
    let includedDuringStop = false;
    sys.docker.composeDown = async (...args) => {
      // A periodic or grant-change pass lands between the withdrawal and the teardown.
      await background.reconcilePlatformAttachments(id);
      includedDuringStop = gateway.calls.includes(`include:${id}`);
      return down(...args);
    };
    const { jobId } = await sys.deployments.executeAction(id, { action: 'stop' });
    expect((await waitForJob(sys.jobs, jobId))?.status).toBe('completed');
    expect(gateway.calls).toContain(`withdraw:${id}`);
    expect(includedDuringStop).toBe(false);
  });

  test('a background pass that runs while a data-restoring rollback has the app down does not undo the withdrawal', async () => {
    const { gateway, id } = await setup();
    await sys.promote(id, 'mcp-app', '4.0.0').then((r) => waitForJob(sys.jobs, (r as { jobId?: string }).jobId));
    sys.serviceRunning(id);
    gateway.calls.length = 0;
    const background = sys.deployments as unknown as {
      reconcilePlatformAttachments(deploymentId: string): Promise<void>;
    };
    const down = sys.docker.composeDown.bind(sys.docker);
    let includedWhileDown: boolean | undefined;
    sys.docker.composeDown = async (...args) => {
      // A periodic or grant-change pass lands between the withdrawal and the teardown.
      await background.reconcilePlatformAttachments(id);
      includedWhileDown ??= gateway.calls.includes(`include:${id}`);
      return down(...args);
    };
    const res = await sys.deployments.rollback(id, { restoreData: true } as never);
    await waitForJob(sys.jobs, res.jobId);
    expect(gateway.calls.some((c) => c.startsWith('withdraw:'))).toBe(true);
    expect(includedWhileDown).toBe(false);
  });

  test('a background pass on an idle, running deployment still includes it', async () => {
    const { gateway, id } = await setup();
    const background = sys.deployments as unknown as {
      reconcilePlatformAttachments(deploymentId: string): Promise<void>;
    };
    await background.reconcilePlatformAttachments(id);
    expect(gateway.calls).toContain(`include:${id}`);
  });

  test('with the default (Mock) gateway slot a stop fails nothing', async () => {
    sys = await makeMcpSystem({ provider: true, runtime: createMockMcpRuntime() });
    sys.platformUp();
    const { deploymentId } = await sys.install('mcp-app', { mcpConsents: ['notes'] });
    sys.serviceRunning(deploymentId);
    const { jobId } = await sys.deployments.executeAction(deploymentId, { action: 'stop' });
    expect((await waitForJob(sys.jobs, jobId))?.status).toBe('completed');
  });
});

describe('when a lifecycle job finishes', () => {
  const GATEWAY = 'hola-mcp-gateway';
  type Background = { reconcilePlatformAttachments(deploymentId: string): Promise<void> };
  const network = (id: string) => projectNetworkName(id, 'default');
  const attached = (id: string) => sys.docker.containerAttachments.get(GATEWAY)?.has(network(id)) ?? false;

  /**
   * The step after the job's own attachment pass cycles the app's containers (#457's explicit restart),
   * and a background pass (periodic, grant change) lands while they are down: it finds no running MCP
   * service and takes the gateway off the app's network. The container comes back at a new address.
   */
  function cycleDuringRestart(id: string, gateway: { calls: string[] }, service = 'api') {
    const marks = { afterCycle: -1 };
    const restart = sys.docker.composeRestart.bind(sys.docker);
    sys.docker.composeRestart = async (...args) => {
      const held = sys.docker.existingNetworks.get(network(id)) ?? [];
      sys.docker.existingNetworks.set(
        network(id),
        held.filter((c) => c.service !== service),
      );
      await (sys.deployments as unknown as Background).reconcilePlatformAttachments(id);
      sys.serviceRunning(id, service, { ipv4Address: '172.30.0.11' });
      const r = await restart(...args);
      marks.afterCycle = gateway.calls.length;
      return r;
    };
    return marks;
  }

  test('a restart that cycled the MCP service mid-job ends with the gateway attached again and an apply requested', async () => {
    const { gateway, id } = await setup();
    expect(attached(id)).toBe(true);
    const marks = cycleDuringRestart(id, gateway);
    const { jobId } = await sys.deployments.executeAction(id, { action: 'restart' });
    expect((await waitForJob(sys.jobs, jobId))?.status).toBe('completed');
    await sys.deployments.settleMcpReconciles();
    // The cycle really happened mid-job and really took the gateway off (the scenario is not vacuous).
    expect(marks.afterCycle).toBeGreaterThanOrEqual(0);
    expect(sys.docker.networkAttachCalls).toContainEqual({
      op: 'disconnect',
      network: network(id),
      container: GATEWAY,
    });
    expect(attached(id)).toBe(true);
    expect(gateway.calls.slice(marks.afterCycle)).toContain('requestApply:attachment');
    // The pass after the job reads the address the container came back with.
    const desired = await sys.deployments.mcpDesiredTargets();
    expect(desired.targets.map((t) => t.ip)).toEqual(['172.30.0.11']);
  });

  test("a start of a stopped app whose container cycles after the job's own pass also ends attached and applied", async () => {
    const { gateway, id } = await setup();
    const stop = await sys.deployments.executeAction(id, { action: 'stop' });
    await waitForJob(sys.jobs, stop.jobId);
    sys.serviceRunning(id);
    // The step after the start's own attachment pass (auth wiring and the private-ingress hook can recreate a
    // container there); the same background pass lands while the MCP service is down.
    const steps = sys.deployments as unknown as { tsSyncRoute(d: unknown): Promise<void> };
    const sync = steps.tsSyncRoute.bind(sys.deployments);
    let afterCycle = -1;
    steps.tsSyncRoute = async (d) => {
      const held = sys.docker.existingNetworks.get(network(id)) ?? [];
      sys.docker.existingNetworks.set(
        network(id),
        held.filter((c) => c.service !== 'api'),
      );
      await (sys.deployments as unknown as Background).reconcilePlatformAttachments(id);
      expect(attached(id)).toBe(false);
      sys.serviceRunning(id, 'api', { ipv4Address: '172.30.0.12' });
      afterCycle = gateway.calls.length;
      return sync(d);
    };
    const { jobId } = await sys.deployments.executeAction(id, { action: 'start' });
    expect((await waitForJob(sys.jobs, jobId))?.status).toBe('completed');
    await sys.deployments.settleMcpReconciles();
    expect(afterCycle).toBeGreaterThanOrEqual(0);
    expect(attached(id)).toBe(true);
    expect(gateway.calls.slice(afterCycle)).toContain('requestApply:attachment');
    expect((await sys.deployments.mcpDesiredTargets()).targets.map((t) => t.ip)).toEqual(['172.30.0.12']);
  });

  test('an app without MCP targets gets no extra pass when its restart finishes', async () => {
    const { gateway } = await setup();
    const { deploymentId: plain } = await sys.install('plain-app');
    sys.serviceRunning(plain, 'web');
    await sys.deployments.settleMcpReconciles();
    const marks = cycleDuringRestart(plain, gateway, 'web');
    gateway.calls.length = 0;
    const { jobId } = await sys.deployments.executeAction(plain, { action: 'restart' });
    expect((await waitForJob(sys.jobs, jobId))?.status).toBe('completed');
    await sys.deployments.settleMcpReconciles();
    expect(marks.afterCycle).toBeGreaterThanOrEqual(0);
    expect(gateway.calls.slice(marks.afterCycle)).not.toContain('requestApply:attachment');
  });

  test('an MCP app whose consent was revoked gets no extra pass either', async () => {
    const { gateway, id } = await setup();
    await sys.deployments.revokeGrant(id, 'mcp:notes');
    await sys.deployments.settleMcpReconciles();
    const marks = cycleDuringRestart(id, gateway);
    gateway.calls.length = 0;
    const { jobId } = await sys.deployments.executeAction(id, { action: 'restart' });
    expect((await waitForJob(sys.jobs, jobId))?.status).toBe('completed');
    await sys.deployments.settleMcpReconciles();
    expect(marks.afterCycle).toBeGreaterThanOrEqual(0);
    expect(gateway.calls.slice(marks.afterCycle)).not.toContain('requestApply:attachment');
    expect(attached(id)).toBe(false);
  });
});

describe('start-up', () => {
  test('the runtime starts after the first chained pass, once per service start', async () => {
    const { runtime, id } = await setup();
    const order: string[] = [];
    const inspect = sys.docker.containerNetworks.bind(sys.docker);
    sys.docker.containerNetworks = async (c) => {
      order.push('inspect');
      return inspect(c);
    };
    const start = runtime.start.bind(runtime);
    runtime.start = async () => {
      order.push('runtime.start');
      return start();
    };
    const next = await sys.restart();
    next.stopPlatformAttachments();
    expect(order.indexOf('inspect')).toBeGreaterThanOrEqual(0);
    expect(order.indexOf('runtime.start')).toBeGreaterThan(order.indexOf('inspect'));
    expect(order.filter((o) => o === 'runtime.start')).toHaveLength(1);
    void id;
  });

  test('a runtime that fails to start does not fail the start-up pass', async () => {
    const { runtime } = await setup();
    runtime.start = async () => {
      throw new Error('boot failed');
    };
    const next = await sys.restart();
    next.stopPlatformAttachments();
    await next.networkIsolationStarted();
  });
});

describe('the MCP core route follows the preconditions (D03-9)', () => {
  const ROUTE_FILE = 'runtime/traefik/mcp.yml';
  const saved: Record<string, string | undefined> = {};
  const setEnv = (e: Record<string, string>) => {
    for (const [k, v] of Object.entries(e)) {
      saved[k] ??= process.env[k];
      process.env[k] = v;
    }
  };
  afterEach(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  async function started(opts: { adapter: boolean }) {
    const runtime = createMockMcpRuntime();
    const gateway = new MockMcpGatewayService();
    runtime.gateway = gateway;
    sys = await makeMcpSystem({ provider: true, runtime });
    sys.platformUp();
    if (opts.adapter) sys.docker.containerAttachments.set('hola-mcp-auth', new Set(['hola']));
    const next = await sys.restart();
    next.stopPlatformAttachments();
    return { gateway, next };
  }

  const routeUrl = async (): Promise<string> => {
    const doc = parseYAML(await sys.storage.readFileAsString(ROUTE_FILE)) as {
      http: { services: Record<string, { loadBalancer: { servers: Array<{ url: string }> } }> };
    };
    return doc.http.services['hola-mcp']!.loadBalancer.servers.map((s) => s.url).join(',');
  };
  /** Waits (bounded) for a background reconcile: the change itself is what is under test, not a direct call. */
  const until = async (done: () => Promise<boolean>): Promise<void> => {
    for (let i = 0; i < 100 && !(await done()); i++) await new Promise((r) => setTimeout(r, 20));
  };
  const holaGateway = () => sys.docker.existingNetworks.get('hola')!.find((c) => c.name === 'hola-mcp-gateway')!;

  test('everything in place: the route file is written and the gateway is told it is emitted', async () => {
    setEnv({ HOLA_MCP_DOMAIN: 'mcp.example.com', HOLA_AUTH_MODE: 'authentik' });
    const { gateway } = await started({ adapter: true });
    expect(await sys.storage.fileExists(ROUTE_FILE)).toBe(true);
    expect(gateway.calls).toContain('route:emitted');
  });

  test('the route reaches the gateway by its own address on hola, never by its name (#779)', async () => {
    setEnv({ HOLA_MCP_DOMAIN: 'mcp.example.com', HOLA_AUTH_MODE: 'authentik' });
    // Attached to an app network too, as under enforce, with an address there that the front rule refuses.
    sys.docker.existingNetworks.set('app-notes', [{ ...holaGateway(), ipv4Address: '172.21.0.4' }]);
    await started({ adapter: true });
    expect(await routeUrl()).toBe(`http://${MCP_GATEWAY_HOLA_IP}:3000`);
  });

  test('a new address on hola (the gateway was recreated) is followed by the next pass', async () => {
    setEnv({ HOLA_MCP_DOMAIN: 'mcp.example.com', HOLA_AUTH_MODE: 'authentik' });
    const { next } = await started({ adapter: true });
    holaGateway().ipv4Address = '172.18.0.77';
    await next.requestMcpReconcile();
    expect(await routeUrl()).toBe('http://172.18.0.77:3000');
  });

  test('a gateway that stops loses the route at the next runtime change, and gets it back at its new address (#779)', async () => {
    setEnv({ HOLA_MCP_DOMAIN: 'mcp.example.com', HOLA_AUTH_MODE: 'authentik' });
    const { gateway, next } = await started({ adapter: true });
    const runtime = (next as unknown as { mcpRuntime: McpRuntime }).mcpRuntime;
    expect(await routeUrl()).toBe(`http://${MCP_GATEWAY_HOLA_IP}:3000`);
    // Stopped (a fail-closed stop inside a gateway pass): Docker has released the address, which another
    // container may be given. No periodic pass runs here (stopPlatformAttachments): the change alone acts.
    holaGateway().state = 'exited';
    gateway.calls.length = 0;
    runtime.notifyChange();
    await until(async () => !(await sys.storage.fileExists(ROUTE_FILE)));
    expect(await sys.storage.fileExists(ROUTE_FILE)).toBe(false);
    expect(gateway.calls).toContain('route:withheld');
    // Started again, on another address.
    Object.assign(holaGateway(), { state: 'running', ipv4Address: '172.18.0.91' });
    runtime.notifyChange();
    await until(async () => (await sys.storage.fileExists(ROUTE_FILE)) && (await routeUrl()).includes('172.18.0.91'));
    expect(await routeUrl()).toBe('http://172.18.0.91:3000');
  });

  test.each([
    ['not on hola at all', () => sys.docker.existingNetworks.set('hola', [])],
    ['stopped', () => void (holaGateway().state = 'exited')],
    ["not the stack's mcp-gateway service", () => void (holaGateway().service = 'web')],
  ])('withheld, no file, when the gateway has no address on hola: %s', async (_name, breakIt) => {
    setEnv({ HOLA_MCP_DOMAIN: 'mcp.example.com', HOLA_AUTH_MODE: 'authentik' });
    sys = await makeMcpSystem({
      provider: true,
      runtime: Object.assign(createMockMcpRuntime(), { gateway: new MockMcpGatewayService() }),
    });
    sys.platformUp();
    sys.docker.containerAttachments.set('hola-mcp-auth', new Set(['hola']));
    breakIt();
    const next = await sys.restart();
    next.stopPlatformAttachments();
    expect(await sys.storage.fileExists(ROUTE_FILE)).toBe(false);
  });

  test.each([
    ['the adapter container is absent', { adapter: false }, { HOLA_MCP_DOMAIN: 'mcp.example.com' }],
    ['no domain is set', { adapter: true }, { HOLA_MCP_DOMAIN: '' }],
  ])('withheld, no file: %s', async (_name, opts, env) => {
    setEnv(env);
    const { gateway } = await started(opts);
    expect(await sys.storage.fileExists(ROUTE_FILE)).toBe(false);
    expect(gateway.calls).toContain('route:withheld');
  });
});
