/**
 * The gateway's attachment through the deployment lifecycle (spec 002, slice 02,
 * D02-9; T045): attached only while a consented service runs and MCP is on,
 * detached on stop, uninstall, revoke, provider-off and an unclaimed network, and
 * healed by the start-up pass. The Mock Docker stands in for Docker, so the
 * isolation of the real network is proven by the Docker integration test, not here.
 */
import { describe, test, expect, afterEach } from 'bun:test';

import { projectNetworkName } from '../../services/core/compose-network';
import { makeMcpSystem, waitForJob, type McpSystem } from './mcp-fixture';

const GATEWAY = 'hola-mcp-gateway';
let sys: McpSystem;
afterEach(async () => {
  sys?.deployments.stopPlatformAttachments();
  await sys?.cleanup();
});

const onNetwork = (id: string) => sys.docker.containerAttachments.get(GATEWAY)?.has(projectNetworkName(id, 'default')) ?? false;

/** An installed, consented app whose service runs and whose gateway has been attached. */
async function attached(): Promise<string> {
  sys = await makeMcpSystem({ provider: true });
  sys.platformUp();
  const { deploymentId } = await sys.install('mcp-app', { mcpConsents: ['notes'] });
  sys.serviceRunning(deploymentId);
  // The install-time pass ran before the service existed; consent again to trigger one.
  await sys.deployments.revokeGrant(deploymentId, 'mcp:notes');
  await sys.deployments.addGrants(deploymentId, { mcpConsents: ['notes'] });
  await sys.deployments.settleMcpReconciles();
  expect(onNetwork(deploymentId)).toBe(true);
  return deploymentId;
}

describe('the gateway attachment follows the lifecycle', () => {
  test('attached once a consented service runs', async () => {
    const id = await attached();
    expect(sys.docker.networkAttachCalls.filter((c) => c.op === 'connect' && c.container === GATEWAY)).toHaveLength(1);
    expect(onNetwork(id)).toBe(true);
  });

  test('not attached without a consent, even with the service running', async () => {
    sys = await makeMcpSystem({ provider: true });
    sys.platformUp();
    const { deploymentId } = await sys.install('mcp-app');
    sys.serviceRunning(deploymentId);
    await sys.restart();
    expect(onNetwork(deploymentId)).toBe(false);
  });

  test('not attached before the service exists', async () => {
    sys = await makeMcpSystem({ provider: true });
    sys.platformUp();
    const { deploymentId } = await sys.install('mcp-app', { mcpConsents: ['notes'] });
    expect(onNetwork(deploymentId)).toBe(false);
  });

  test('revoking the last consent detaches the gateway', async () => {
    const id = await attached();
    await sys.deployments.revokeGrant(id, 'mcp:notes');
    await sys.deployments.settleMcpReconciles();
    expect(onNetwork(id)).toBe(false);
  });

  test('disabling MCP detaches the gateway', async () => {
    const id = await attached();
    await sys.deployments.revokeGrant(id, 'mcp:*');
    await sys.deployments.settleMcpReconciles();
    expect(onNetwork(id)).toBe(false);
  });

  test('stop detaches the gateway', async () => {
    const id = await attached();
    const { jobId } = await sys.deployments.executeAction(id, { action: 'stop' });
    expect((await waitForJob(sys.jobs, jobId))?.status).toBe('completed');
    expect(onNetwork(id)).toBe(false);
  });

  test('uninstall detaches the gateway', async () => {
    const id = await attached();
    await sys.deployments.deleteDeployment(id, { force: true });
    await sys.deployments.settleMcpReconciles();
    expect(onNetwork(id)).toBe(false);
  });

  test('a provider that is switched off detaches on the next pass', async () => {
    const id = await attached();
    sys.mcp.provider = false;
    const next = await sys.restart();
    next.stopPlatformAttachments();
    expect(onNetwork(id)).toBe(false);
  });

  test('the start-up pass heals a recreated gateway (it lost every attachment)', async () => {
    const id = await attached();
    sys.docker.containerAttachments.set(GATEWAY, new Set(['hola']));
    const next = await sys.restart();
    next.stopPlatformAttachments();
    expect(onNetwork(id)).toBe(true);
  });

  // A withdrawal must not be lost to a pass that read the record before it (spec § Lifecycle:
  // "Disable or revoke … confirmed within 10 s"; the periodic pass is 60 s, or off).
  test.each(['mcp:*', 'mcp:notes'])('a %s revoke that lands while a scheduled pass is in flight still detaches', async (grant) => {
    sys = await makeMcpSystem({ provider: true });
    sys.platformUp();
    const { deploymentId: id } = await sys.install('mcp-two', { mcpConsents: ['notes'] });
    sys.serviceRunning(id);
    // Hold the next pass after it has read the record (both consents held), before Docker answers.
    const docker = sys.docker as unknown as { networkEndpoints: (network: string) => Promise<unknown> };
    const original = docker.networkEndpoints.bind(sys.docker);
    let entered!: () => void;
    let release!: () => void;
    const inFlight = new Promise<void>((r) => (entered = r));
    const gate = new Promise<void>((r) => (release = r));
    let held = false;
    docker.networkEndpoints = async (network) => {
      if (!held) {
        held = true;
        entered();
        await gate;
      }
      return original(network);
    };
    await sys.deployments.addGrants(id, { mcpConsents: ['tools'] });
    await inFlight;
    await sys.deployments.revokeGrant(id, grant);
    if (grant === 'mcp:notes') await sys.deployments.revokeGrant(id, 'mcp:tools');
    release();
    await sys.deployments.settleMcpReconciles();
    expect(onNetwork(id)).toBe(false);
  });

  test('an unclaimed app network loses the gateway on the next full pass', async () => {
    await attached();
    sys.docker.containerAttachments.get(GATEWAY)!.add('app-ghost-1a2b3c4d');
    const next = await sys.restart();
    next.stopPlatformAttachments();
    expect(sys.docker.containerAttachments.get(GATEWAY)!.has('app-ghost-1a2b3c4d')).toBe(false);
  });
});
