/**
 * The per-deployment MCP acts reach the control audit log (spec 002, slice 05, D05-11; O5): consent, revoke
 * and disable through the grant machinery, and a re-consent that a `params` edit caused. History keeps its
 * shape; the audit event names `<deploymentId>/<endpointId>` and never a setting's value.
 */
import { afterEach, describe, expect, test } from 'bun:test';

import type { McpAuditEvent } from '@hola/shared';

import { createMockMcpRuntime } from '../../services/core/mcp/runtime';
import { makeMcpSystem, type McpSystem } from '../deployments/mcp-fixture';

let sys: McpSystem;
afterEach(async () => {
  await sys?.cleanup();
});

async function world() {
  const runtime = createMockMcpRuntime();
  sys = await makeMcpSystem({ provider: true, runtime });
  sys.platformUp();
  const events = () => (runtime.audit as unknown as { events: McpAuditEvent[] }).events;
  const { deploymentId } = await sys.install('mcp-two');
  return { deploymentId, events };
}

describe('grant audit', () => {
  test('consent, revoke of one endpoint and disable each append one event with the target', async () => {
    const { deploymentId, events } = await world();
    await sys.deployments.addGrants(deploymentId, { mcpConsents: ['notes', 'tools'] }, 'Administrator');
    expect(events().map((e) => [e.action, e.target, e.by, e.outcome])).toEqual([
      ['grant.mcp-consent', `${deploymentId}/notes`, 'Administrator', 'ok'],
      ['grant.mcp-consent', `${deploymentId}/tools`, 'Administrator', 'ok'],
    ]);
    await sys.deployments.revokeGrant(deploymentId, 'mcp:tools', 'Administrator');
    expect(events().at(-1)).toMatchObject({ action: 'grant.mcp-revoke', target: `${deploymentId}/tools`, by: 'Administrator' });
    await sys.deployments.disableMcp(deploymentId, 'Administrator');
    expect(events().at(-1)).toMatchObject({ action: 'grant.mcp-disable', target: deploymentId, by: 'Administrator' });
    expect(events()).toHaveLength(4);
  });

  test('a consent given at install is audited too', async () => {
    const runtime = createMockMcpRuntime();
    sys = await makeMcpSystem({ provider: true, runtime });
    const { deploymentId } = await sys.install('mcp-two', { mcpConsents: ['notes'] });
    const events = (runtime.audit as unknown as { events: McpAuditEvent[] }).events;
    expect(events.map((e) => [e.action, e.target])).toEqual([['grant.mcp-consent', `${deploymentId}/notes`]]);
  });

  test('a consent already held changes nothing and is not audited again', async () => {
    const { deploymentId, events } = await world();
    await sys.deployments.addGrants(deploymentId, { mcpConsents: ['notes'] });
    await sys.deployments.addGrants(deploymentId, { mcpConsents: ['notes'] });
    expect(events().filter((e) => e.action === 'grant.mcp-consent')).toHaveLength(1);
  });

  test('a refused grant (an undeclared id) appends nothing', async () => {
    const { deploymentId, events } = await world();
    await sys.deployments.addGrants(deploymentId, { mcpConsents: ['nope'] }).catch(() => undefined);
    expect(events()).toEqual([]);
  });

  test('a provider or elevated grant is not an MCP act and is not audited here', async () => {
    const { deploymentId, events } = await world();
    await sys.deployments.revokeGrant(deploymentId, 'backup@1').catch(() => undefined);
    expect(events()).toEqual([]);
  });

  test('a params edit that moves a consented path appends params.reconsent with the endpoint and no value', async () => {
    const { deploymentId, events } = await world();
    sys.serviceRunning(deploymentId);
    await sys.deployments.addGrants(deploymentId, { mcpConsents: ['notes'] });
    await sys.deployments.updateDeployment(deploymentId, { env: [{ key: 'APP_BANK', value: 'private-bank-name', isSecret: false, type: 'string' }] as never });
    const reconsent = events().filter((e) => e.action === 'params.reconsent');
    expect(reconsent).toEqual([expect.objectContaining({ target: `${deploymentId}/notes`, outcome: 'ok' })]);
    expect(JSON.stringify(events())).not.toContain('private-bank-name');
  });

  test('grantHistory keeps its shape', async () => {
    const { deploymentId } = await world();
    await sys.deployments.addGrants(deploymentId, { mcpConsents: ['notes'] }, 'Administrator');
    const entry = (await sys.deployments.getDeployment(deploymentId)).grantHistory!.at(-1)!;
    expect(Object.keys(entry).sort()).toEqual(['action', 'at', 'grant', 'kinds', 'principal', 'releaseId'].sort());
    expect(entry).toMatchObject({ action: 'consented', grant: 'mcp:notes', principal: 'Administrator' });
  });

  test('an audit log that fails never fails the grant', async () => {
    const { deploymentId } = await world();
    const runtime = (sys.deployments as unknown as { mcpRuntime: { audit: { append: () => Promise<boolean> } } }).mcpRuntime;
    runtime.audit.append = async () => {
      throw new Error('disk full');
    };
    await expect(sys.deployments.addGrants(deploymentId, { mcpConsents: ['notes'] })).resolves.toMatchObject({ deploymentId });
  });
});
