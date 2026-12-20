/**
 * Editing a setting an MCP endpoint's `params` bind (spec 002, slice 05, D05-8): the endpoint is re-judged
 * on the active manifest, a value outside the placeholder grammar is refused before anything is written,
 * and a changed concrete path is a widening that needs the operator's consent again.
 */
import { afterEach, describe, expect, test } from 'bun:test';

import { createMockMcpRuntime } from '../../services/core/mcp/runtime';
import { makeMcpSystem, MCP_SECRET_VALUE, type McpSystem } from './mcp-fixture';

let sys: McpSystem;
afterEach(async () => {
  await sys?.cleanup();
});

async function installed(app = 'mcp-app') {
  const runtime = createMockMcpRuntime();
  runtime.credentials = {
    prepare: async (_id: string, value: string | undefined) =>
      value === undefined ? ({ ok: false, reason: 'credential-unavailable' } as const) : ({ ok: true } as const),
    retain: async () => {},
  };
  sys = await makeMcpSystem({ provider: true, runtime });
  sys.platformUp();
  const { deploymentId } = await sys.install(app, { mcpConsents: ['notes'] });
  sys.serviceRunning(deploymentId);
  // The install-time pass ran before the service existed; one more observes it.
  await sys.deployments.requestMcpReconcile();
  await sys.deployments.settleMcpReconciles();
  return { deploymentId };
}

const bank = (value: string) => ({ env: [{ key: 'APP_BANK', value, isSecret: false, type: 'string' }] as never });
type Manifest = { mcpResolution?: Record<string, unknown>; appEnv: { key: string; value: string }[] };
/** The active release's manifest as the service reads it (the on-disk layout is the service's business). */
const manifestOf = async (id: string): Promise<Manifest> => {
  const service = sys.deployments as unknown as {
    requireDeployment(id: string): unknown;
    readActiveManifest(d: unknown): Promise<Manifest>;
  };
  return service.readActiveManifest(service.requireDeployment(id));
};

describe('a params-bound setting changes', () => {
  test('a valid new value re-resolves the endpoint on the active manifest', async () => {
    const { deploymentId } = await installed();
    const before = await manifestOf(deploymentId);
    expect(before.mcpResolution).toMatchObject({ notes: { status: 'ok', path: '/mcp/default/' } });
    await sys.deployments.updateDeployment(deploymentId, bank('other'));
    const after = await manifestOf(deploymentId);
    expect(after.mcpResolution).toMatchObject({ notes: { status: 'ok', path: '/mcp/other/' } });
    expect(after.appEnv.find((e) => e.key === 'APP_BANK')?.value).toBe('other');
  });

  test('a changed concrete path is pending-consent, the response names the endpoint, and the target leaves the desired set', async () => {
    const { deploymentId } = await installed();
    expect((await sys.deployments.mcpDesiredTargets!()).targets).toHaveLength(1);
    const res = await sys.deployments.updateDeployment(deploymentId, bank('other'));
    expect(res.mcpWarnings).toEqual([{ code: 'MCP_RECONSENT_REQUIRED', endpointId: 'notes' }]);
    expect(res.warnings?.join('\n')).toContain('notes');
    const detail = await sys.deployments.getDeployment(deploymentId);
    expect(detail.contracts?.mcp?.participation.find((p) => p.endpointId === 'notes')?.state).toBe('pending-consent');
    expect((await sys.deployments.mcpDesiredTargets!()).targets).toEqual([]);
    // The consent itself is untouched: the operator widens by consenting again, never by an edit.
    expect(detail.mcpConsents?.[0]?.snapshot.path).toBe('/mcp/default/');
  });

  test('consenting again after the edit restores participation and keeps the target id', async () => {
    const { deploymentId } = await installed();
    const first = (await sys.deployments.getDeployment(deploymentId)).mcpConsents![0]!.targetId;
    await sys.deployments.updateDeployment(deploymentId, bank('other'));
    await sys.deployments.addGrants(deploymentId, { mcpConsents: ['notes'] });
    await sys.deployments.settleMcpReconciles();
    const detail = await sys.deployments.getDeployment(deploymentId);
    expect(detail.mcpConsents![0]).toMatchObject({ targetId: first, snapshot: { path: '/mcp/other/' } });
    expect(detail.contracts?.mcp?.participation.find((p) => p.endpointId === 'notes')?.state).toBe('consented');
  });

  test('setting the same value again changes nothing and warns of nothing', async () => {
    const { deploymentId } = await installed();
    const res = await sys.deployments.updateDeployment(deploymentId, bank('default'));
    expect(res.mcpWarnings).toBeUndefined();
    expect(
      (await sys.deployments.getDeployment(deploymentId)).contracts?.mcp?.participation.find(
        (p) => p.endpointId === 'notes',
      )?.state,
    ).toBe('consented');
  });

  test('a value outside the placeholder grammar is MCP_PARAM_VALUE_INVALID (400) and nothing is written', async () => {
    const { deploymentId } = await installed();
    const manifestBefore = JSON.stringify(await manifestOf(deploymentId));
    const recordBefore = JSON.stringify(await sys.deployments.getDeployment(deploymentId));
    const jobsBefore = (await sys.jobs.listJobs?.({ deploymentId } as never).catch(() => undefined))?.length;
    for (const bad of ['../etc', 'a/b', ' x', 'x'.repeat(65), '.hidden', 'with space', 'q?x=1', '%2e%2e']) {
      const error = await sys.deployments.updateDeployment(deploymentId, bank(bad)).catch((e) => e);
      expect(error.code).toBe('MCP_PARAM_VALUE_INVALID');
      expect(error.status).toBe(400);
      expect(error.action).toBeTruthy();
      expect(String(error.message)).not.toContain(bad || '\u0000');
    }
    expect(JSON.stringify(await manifestOf(deploymentId))).toBe(manifestBefore);
    expect(JSON.stringify(await sys.deployments.getDeployment(deploymentId))).toBe(recordBefore);
    expect((await sys.jobs.listJobs?.({ deploymentId } as never).catch(() => undefined))?.length).toBe(jobsBefore);
  });

  test('a required bound setting cleared to empty is MCP_PARAM_VALUE_INVALID (#767: only an optional one is unused)', async () => {
    sys = await makeMcpSystem({ provider: true });
    const { deploymentId } = await sys.install('mcp-generated');
    const error = await sys.deployments.updateDeployment(deploymentId, bank('')).catch((e) => e);
    expect(error.code).toBe('MCP_PARAM_VALUE_INVALID');
    expect(error.status).toBe(400);
  });

  test('the check applies only to a deployment that declares MCP; another app takes the same value as before', async () => {
    sys = await makeMcpSystem({ provider: true });
    const { deploymentId } = await sys.install('plain-app');
    const res = await sys.deployments.updateDeployment(deploymentId, {
      env: [{ key: 'ANYTHING', value: '../fine-here', isSecret: false, type: 'string' }] as never,
    });
    expect(res.ok).toBe(true);
    expect(res.mcpWarnings).toBeUndefined();
  });
});

describe('an unrelated setting changes (O5)', () => {
  test('the manifest resolution and the consent are untouched and there is no MCP warning', async () => {
    const { deploymentId } = await installed();
    const before = await manifestOf(deploymentId);
    const res = await sys.deployments.updateDeployment(deploymentId, {
      env: [{ key: 'APP_MCP_TOKEN', value: `${MCP_SECRET_VALUE}-rotated`, isSecret: true, type: 'string' }] as never,
    });
    expect(res.mcpWarnings).toBeUndefined();
    expect((await manifestOf(deploymentId)).mcpResolution).toEqual(before.mcpResolution);
    expect(
      (await sys.deployments.getDeployment(deploymentId)).contracts?.mcp?.participation.find(
        (p) => p.endpointId === 'notes',
      )?.state,
    ).toBe('consented');
  });

  test('a channel-only change touches no MCP state', async () => {
    const { deploymentId } = await installed();
    const res = await sys.deployments.updateDeployment(deploymentId, { channel: 'stable' });
    expect(res.mcpWarnings).toBeUndefined();
  });
});

describe('the consent is only a warning when one was held', () => {
  test('an endpoint that was declared but never consented to produces no re-consent warning', async () => {
    sys = await makeMcpSystem({ provider: true });
    const { deploymentId } = await sys.install('mcp-app');
    const res = await sys.deployments.updateDeployment(deploymentId, bank('other'));
    expect(res.mcpWarnings).toBeUndefined();
    expect((await manifestOf(deploymentId)).mcpResolution).toMatchObject({
      notes: { status: 'ok', path: '/mcp/other/' },
    });
  });
});

describe('an optional bound setting left empty (#767)', () => {
  test('is accepted; the endpoint reads unused, is not served, and is never offered for consent', async () => {
    const { deploymentId } = await installed();
    const res = await sys.deployments.updateDeployment(deploymentId, bank(''));
    expect(res.ok).toBe(true);
    expect(res.mcpWarnings).toBeUndefined();
    expect((await manifestOf(deploymentId)).mcpResolution).toMatchObject({
      notes: { status: 'unused', setting: 'APP_BANK' },
    });
    const detail = await sys.deployments.getDeployment(deploymentId);
    expect(detail.contracts?.mcp?.participation.find((p) => p.endpointId === 'notes')).toEqual({
      endpointId: 'notes',
      state: 'unused',
    });
    expect((await sys.deployments.mcpDesiredTargets!()).targets).toEqual([]);
    // Naming a bank again brings back the same consent and target.
    await sys.deployments.updateDeployment(deploymentId, bank('default'));
    expect(
      (await sys.deployments.getDeployment(deploymentId)).contracts?.mcp?.participation.find(
        (p) => p.endpointId === 'notes',
      )?.state,
    ).toBe('consented');
  });

  test('consenting to an unused endpoint is MCP_ENDPOINT_UNUSED and names the empty setting', async () => {
    sys = await makeMcpSystem({ provider: true });
    const { deploymentId } = await sys.install('mcp-app');
    await sys.deployments.updateDeployment(deploymentId, bank(''));
    const error = await sys.deployments.addGrants(deploymentId, { mcpConsents: ['notes'] }).catch((e) => e);
    expect(error.details?.code ?? error.code).toBe('MCP_ENDPOINT_UNUSED');
    expect(String(error.message)).toContain('APP_BANK');
    expect((await sys.deployments.getDeployment(deploymentId)).mcpConsents ?? []).toEqual([]);
  });
});
