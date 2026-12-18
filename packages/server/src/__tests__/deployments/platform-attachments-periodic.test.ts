/**
 * The periodic and start-up reconcile (spec 002, slice 03, T145, #737 item 4): each deployment's
 * target is computed when ITS chained pass starts, so a revoke landing mid-pass ends detached; the
 * unclaimed-network sweep reads claims after those passes; whole passes stay serialized.
 */
import { describe, test, expect, afterEach } from 'bun:test';

import { projectNetworkName } from '../../services/core/compose-network';
import { MockDockerService } from '../../services/core/docker';
import { PlatformAttachmentReconciler, platformContainers } from '../../services/core/platform-attachments';
import { makeMcpSystem, type McpSystem } from './mcp-fixture';

const GATEWAY = 'hola-mcp-gateway';
let sys: McpSystem;
afterEach(async () => {
  sys?.deployments.stopPlatformAttachments();
  await sys?.cleanup();
});
const onNetwork = (id: string) => sys.docker.containerAttachments.get(GATEWAY)?.has(projectNetworkName(id, 'default')) ?? false;

describe('the periodic pass is chained per deployment', () => {
  test('a revoke that lands while the pass is reading Docker still ends detached (#737 item 4)', async () => {
    sys = await makeMcpSystem({ provider: true });
    sys.platformUp();
    const { deploymentId: id } = await sys.install('mcp-two', { mcpConsents: ['notes'] });
    sys.serviceRunning(id);
    await sys.deployments.revokeGrant(id, 'mcp:notes');
    await sys.deployments.addGrants(id, { mcpConsents: ['notes'] });
    await sys.deployments.settleMcpReconciles();
    expect(onNetwork(id)).toBe(true);

    // Hold the periodic pass after it has started, before Docker answers.
    const docker = sys.docker as unknown as { networkEndpoints: (n: string) => Promise<unknown> };
    const original = docker.networkEndpoints.bind(sys.docker);
    let entered!: () => void;
    let release!: () => void;
    const inFlight = new Promise<void>((r) => (entered = r));
    const gate = new Promise<void>((r) => (release = r));
    let held = false;
    docker.networkEndpoints = async (n) => {
      if (!held) {
        held = true;
        entered();
        await gate;
      }
      return original(n);
    };
    const pass = (sys.deployments as unknown as { reconcileEveryDeployment(): Promise<void> }).reconcileEveryDeployment();
    await inFlight;
    await sys.deployments.revokeGrant(id, 'mcp:*');
    release();
    await pass;
    await sys.deployments.settleMcpReconciles();
    expect(onNetwork(id)).toBe(false);
  });

  test('every deployment is reconciled and an unclaimed app network loses the gateway', async () => {
    sys = await makeMcpSystem({ provider: true });
    sys.platformUp();
    const { deploymentId: a } = await sys.install('mcp-app', { mcpConsents: ['notes'] });
    const { deploymentId: b } = await sys.install('mcp-two', { mcpConsents: ['notes'] });
    sys.serviceRunning(a);
    sys.serviceRunning(b);
    sys.docker.containerAttachments.get(GATEWAY)!.add('app-ghost-1a2b3c4d');
    await (sys.deployments as unknown as { reconcileEveryDeployment(): Promise<void> }).reconcileEveryDeployment();
    expect(onNetwork(a)).toBe(true);
    expect(onNetwork(b)).toBe(true);
    expect(sys.docker.containerAttachments.get(GATEWAY)!.has('app-ghost-1a2b3c4d')).toBe(false);
  });

  test('two whole passes never overlap', async () => {
    sys = await makeMcpSystem({ provider: true });
    sys.platformUp();
    const { deploymentId: id } = await sys.install('mcp-app', { mcpConsents: ['notes'] });
    sys.serviceRunning(id);
    let concurrent = 0;
    let peak = 0;
    const inspect = sys.docker.containerNetworks.bind(sys.docker);
    sys.docker.containerNetworks = async (c) => {
      concurrent += 1;
      peak = Math.max(peak, concurrent);
      await new Promise((r) => setTimeout(r, 5));
      concurrent -= 1;
      return inspect(c);
    };
    const run = () => (sys.deployments as unknown as { reconcileEveryDeployment(): Promise<void> }).reconcileEveryDeployment();
    await Promise.all([run(), run(), run()]);
    // Within one pass the managed containers are inspected one at a time; passes do not interleave.
    expect(peak).toBe(1);
  });

  test('an interval pass that is still running is not doubled', async () => {
    const reconciler = new PlatformAttachmentReconciler(new MockDockerService(), platformContainers());
    let runs = 0;
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    reconciler.start(5, async () => {
      runs += 1;
      await gate;
    });
    await new Promise((r) => setTimeout(r, 60));
    expect(runs).toBe(1);
    release();
    await new Promise((r) => setTimeout(r, 30));
    reconciler.stop();
    expect(runs).toBeGreaterThan(1);
  });
});

describe('detachUnclaimed', () => {
  test('detaches app networks no claim names, never hola, and keeps claimed ones', async () => {
    const docker = new MockDockerService();
    const containers = platformContainers();
    docker.containerAttachments.set(containers.traefik, new Set(['hola', 'app-kept-11111111', 'app-gone-22222222']));
    const reconciler = new PlatformAttachmentReconciler(docker, containers);
    await reconciler.detachUnclaimed(new Set(['app-kept-11111111']));
    const left = docker.containerAttachments.get(containers.traefik)!;
    expect(left.has('hola')).toBe(true);
    expect(left.has('app-kept-11111111')).toBe(true);
    expect(left.has('app-gone-22222222')).toBe(false);
  });
});
