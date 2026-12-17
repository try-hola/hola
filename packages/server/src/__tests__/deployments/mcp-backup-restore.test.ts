/**
 * MCP consents through platform backup and restore (spec 002, slice 02, D02-15; T052).
 * A platform backup is the deployments directory; restoring puts it back on another
 * host. The consent is a record of names and numbers; the gateway attaches only after the
 * reconciler has re-read the service's address on the restored host.
 */
import { describe, test, expect, afterEach } from 'bun:test';
import { cp, readFile } from 'fs/promises';
import { join } from 'path';

import { projectNetworkName } from '../../services/core/compose-network';
import { makeMcpSystem, MCP_SECRET_VALUE, type McpSystem } from './mcp-fixture';

const GATEWAY = 'hola-mcp-gateway';
const systems: McpSystem[] = [];
afterEach(async () => {
  for (const s of systems.splice(0)) {
    s.deployments.stopPlatformAttachments();
    await s.cleanup();
  }
});

describe('consents survive backup and restore', () => {
  test('restored consents equal the originals, hold no secret value, and attach only after the address is re-read', async () => {
    const source = await makeMcpSystem({ provider: true });
    systems.push(source);
    source.platformUp();
    const { deploymentId } = await source.install('mcp-app', { mcpConsents: ['notes'] });
    const before = await source.deployments.getDeployment(deploymentId);
    expect(before.mcpConsents).toHaveLength(1);

    // The record on disk: names and numbers only.
    const record = await readFile(join(source.dataRoot, 'deployments', deploymentId, 'metadata.json'), 'utf8');
    expect(record).toContain('"mcpConsents"');
    expect(record).not.toContain(MCP_SECRET_VALUE);
    const consent = JSON.parse(record).mcpConsents[0] as Record<string, unknown>;
    expect(Object.keys(consent).sort()).toEqual(['consentedAt', 'endpointId', 'releaseId', 'snapshot', 'targetId']);
    expect(Object.keys(consent.snapshot as object).sort()).toEqual(['authMode', 'path', 'port', 'secretEnv', 'service']);
    expect(typeof (consent.snapshot as { secretEnv: unknown }).secretEnv).toBe('string');

    // Restore onto another host: same files, no containers, no observations.
    const target = await makeMcpSystem({ provider: true });
    systems.push(target);
    target.platformUp();
    await cp(join(source.dataRoot, 'deployments'), join(target.dataRoot, 'deployments'), { recursive: true });
    const after = await target.deployments.getDeployment(deploymentId);
    expect(after.mcpEnabled).toBe(true);
    expect(after.mcpConsents).toEqual(before.mcpConsents);

    // Nothing attaches while the service has no address on this host.
    const net = projectNetworkName(deploymentId, 'default');
    const restarted = await target.restart();
    restarted.stopPlatformAttachments();
    expect(target.docker.containerAttachments.get(GATEWAY)?.has(net)).toBe(false);
    expect((await restarted.getDeployment(deploymentId)).contracts?.mcp?.participation).toEqual([
      { endpointId: 'notes', state: 'denied', reason: 'not-running' },
      { endpointId: 'broken', state: 'invalid', reason: 'service-missing' },
    ]);

    // Once the service runs and the pass re-reads its address, the gateway attaches.
    target.serviceRunning(deploymentId);
    const again = await target.restart();
    again.stopPlatformAttachments();
    expect(target.docker.containerAttachments.get(GATEWAY)?.has(net)).toBe(true);
    expect((await again.getDeployment(deploymentId)).mcpConsents).toEqual(before.mcpConsents);
  });
});
