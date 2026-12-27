/**
 * `POST`/`GET /api/mcp/tool-listings` (spec 002, slice 05, D05-6): the credential is used and dropped, the
 * answer is never cached, and nothing the client sent is echoed back.
 */
import { afterEach, describe, expect, test } from 'bun:test';

import { authorizeRequest, getRequiredCapability, principalHasCapability } from '../../middleware/auth';
import { READONLY_CAPABILITIES } from '../../services/auth/oidc-provider';
import { MockMcpToolListing } from '../../services/core/mcp/tool-listing';
import { getServices } from '../../services/simple-factory';
import { controlWorld, type ControlWorld } from './control-harness';

let world: ControlWorld | undefined;
afterEach(async () => {
  await world?.restore();
  world = undefined;
});

const TOKEN = `hola_mcp_aaaaaaaaaaaa_${'B'.repeat(43)}`;
const A = 'abcdefghij';

async function setup(): Promise<{ w: ControlWorld; listing: MockMcpToolListing; restoreRows: () => void }> {
  const w = await controlWorld({ realAccess: true });
  const listing = new MockMcpToolListing(w.rt.observations);
  listing.generation = 2;
  w.rt.toolListing = listing;
  w.gateway.setStatus({
    state: 'healthy',
    desiredGeneration: 2,
    appliedGeneration: 2,
    barrier: { profiles: 0 },
    route: 'emitted',
    limits: { rateLimitPerMinute: 600, responseIdleTimeoutSeconds: 120, maxInFlightRequests: 64 },
    concurrencyBound: 'ingress',
    toolNames: 'not-observed',
    targets: [{ targetId: A, deploymentId: 'dep1', endpointId: 'notes', state: 'active' }],
  });
  const deployments = getServices().deployments as unknown as { mcpEndpointRows?: unknown };
  const original = deployments.mcpEndpointRows;
  deployments.mcpEndpointRows = async () => [];
  return {
    w,
    listing,
    restoreRows: () => {
      deployments.mcpEndpointRows = original;
    },
  };
}

describe('POST /api/mcp/tool-listings', () => {
  test('lists the active targets with the credential, answers no-store, and records one audit event without it', async () => {
    const { w, listing, restoreRows } = await setup();
    world = w;
    listing.names.set(A, ['search', 'read']);
    const res = await w.call('POST', '/api/mcp/tool-listings', { credential: TOKEN });
    restoreRows();
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toContain('no-store');
    expect(res.body.targets[0]).toMatchObject({ targetId: A, deploymentId: 'dep1', endpointId: 'notes' });
    expect(res.body.targets[0].tools.map((t: { name: string }) => t.name)).toEqual(['search', 'read']);
    expect(listing.calls[0]!.targets).toEqual([{ targetId: A, deploymentId: 'dep1', endpointId: 'notes' }]);
    expect(res.text).not.toContain(TOKEN);
    expect(w.audit()).toHaveLength(1);
    expect(w.audit()[0]).toMatchObject({ action: 'tools.list', outcome: 'ok', counts: { targets: 1, tools: 2 } });
    expect(JSON.stringify(w.audit())).not.toContain('hola_mcp_');
  });

  test('the observations the listing recorded are what GET returns', async () => {
    const { w, listing, restoreRows } = await setup();
    world = w;
    listing.names.set(A, ['search']);
    await w.call('POST', '/api/mcp/tool-listings', { credential: TOKEN });
    const got = await w.call('GET', '/api/mcp/tool-listings');
    restoreRows();
    expect(got.status).toBe(200);
    expect(got.body.targets[0]).toMatchObject({ targetId: A, names: ['search'] });
    expect(got.body.reviews).toEqual([]);
    const status = await w.call('GET', '/api/mcp/status');
    expect(status.body.tools).toMatchObject({ observed: 'complete' });
  });

  test('MCP_DISABLED (409) while switched off, and the gateway is never asked', async () => {
    const { w, listing, restoreRows } = await setup();
    world = w;
    await w.rt.providerSwitch.set({ enabled: false });
    const res = await w.call('POST', '/api/mcp/tool-listings', { credential: TOKEN });
    restoreRows();
    expect(res.status).toBe(409);
    expect(res.body.error).toMatchObject({ code: 'MCP_DISABLED' });
    expect(listing.calls).toEqual([]);
  });

  test('a refused listing is audited as refused with the closed reason, never with the credential', async () => {
    const { w, listing, restoreRows } = await setup();
    world = w;
    const { McpAccessError } = await import('../../services/core/mcp/access-store');
    listing.failWith = new McpAccessError('MCP_LISTING_UNAUTHORIZED', 'x', 422, undefined, {
      action: 'Use a current token',
      reason: 'token-revoked',
    });
    const res = await w.call('POST', '/api/mcp/tool-listings', { credential: TOKEN });
    restoreRows();
    expect(res.status).toBe(422);
    expect(res.body.error).toMatchObject({ code: 'MCP_LISTING_UNAUTHORIZED', reason: 'token-revoked' });
    expect(w.audit()[0]).toMatchObject({ action: 'tools.list', outcome: 'refused', reason: 'token-revoked' });
    expect(res.text + JSON.stringify(w.audit())).not.toContain(TOKEN);
  });

  test('a bad body is a validation error and echoes nothing', async () => {
    const { w, restoreRows } = await setup();
    world = w;
    for (const body of [
      {},
      { credential: 5 },
      { credential: 'not a credential secret-marker' },
      { credential: TOKEN, extra: 'secret-marker' },
      'not json secret-marker',
    ]) {
      const res = await w.call('POST', '/api/mcp/tool-listings', body);
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
      expect(res.text).not.toContain('secret-marker');
    }
    restoreRows();
    expect(w.audit().filter((e) => e.outcome === 'ok')).toEqual([]);
  });

  test('an unexpected failure answers without the credential in any field', async () => {
    const { w, listing, restoreRows } = await setup();
    world = w;
    listing.list = async () => {
      throw new Error(`boom ${TOKEN}`);
    };
    const res = await w.call('POST', '/api/mcp/tool-listings', { credential: TOKEN });
    restoreRows();
    expect(res.status).toBe(500);
    expect(res.text).not.toContain(TOKEN);
  });
});

describe('the all-tools review', () => {
  test('acknowledging an all-tools grant snapshots the names listed so far; later names appear as added, and an exact grant has no review', async () => {
    const { w, listing, restoreRows } = await setup();
    world = w;
    w.rt.bindDeployments({
      getDeployment: async () => ({ id: 'dep1', mcpConsents: [{ endpointId: 'notes', targetId: A }] }),
    } as never);
    await w.call('POST', '/api/mcp/profiles', { id: 'dev', name: 'Dev' });
    await w.call('POST', '/api/mcp/profiles', { id: 'ops', name: 'Ops' });
    listing.names.set(A, ['search']);
    await w.call('POST', '/api/mcp/tool-listings', { credential: TOKEN });
    const grant = (tools: unknown) => ({ grants: [{ deploymentId: 'dep1', endpointId: 'notes', targetId: A, tools }] });
    await w.call('PUT', '/api/mcp/profiles/dev/grants', grant({ kind: 'all', acknowledgedAt: '2026-12-19T10:00:00Z' }));
    await w.call('PUT', '/api/mcp/profiles/ops/grants', grant({ kind: 'tools', names: ['search'] }));
    expect((await w.call('GET', '/api/mcp/tool-listings')).body.reviews).toEqual([
      expect.objectContaining({ profile: 'dev', targetId: A, added: [] }),
    ]);

    listing.names.set(A, ['search', 'delete']);
    const second = await w.call('POST', '/api/mcp/tool-listings', { credential: TOKEN });
    expect(second.body.reviews).toEqual([{ profile: 'dev', targetId: A, added: ['delete'] }]);
    expect((await w.call('GET', '/api/mcp/status')).body.tools.reviewsPending).toBe(1);

    await w.call('PUT', '/api/mcp/profiles/dev/grants', grant({ kind: 'all', acknowledgedAt: '2026-12-19T11:00:00Z' }));
    expect((await w.call('GET', '/api/mcp/tool-listings')).body.reviews[0].added).toEqual([]);
    restoreRows();
  });

  test('an all-tools grant sent back unchanged keeps its review and who acknowledged it; narrowing or deleting drops the review', async () => {
    const { w, listing, restoreRows } = await setup();
    world = w;
    w.rt.bindDeployments({
      getDeployment: async () => ({ id: 'dep1', mcpConsents: [{ endpointId: 'notes', targetId: A }] }),
    } as never);
    await w.call('POST', '/api/mcp/profiles', { id: 'dev', name: 'Dev' });
    listing.names.set(A, ['search']);
    await w.call('POST', '/api/mcp/tool-listings', { credential: TOKEN });
    const grant = (tools: unknown) => ({ grants: [{ deploymentId: 'dep1', endpointId: 'notes', targetId: A, tools }] });
    const first = await w.call(
      'PUT',
      '/api/mcp/profiles/dev/grants',
      grant({ kind: 'all', acknowledgedAt: '2026-12-19T10:00:00Z' }),
    );
    listing.names.set(A, ['search', 'delete']);
    await w.call('POST', '/api/mcp/tool-listings', { credential: TOKEN });

    // What an editor does when another grant changes: every held grant is sent back as it was.
    const resent = await w.call('PUT', '/api/mcp/profiles/dev/grants', grant(first.body.grants[0].tools));
    expect(resent.body.grants[0].tools).toEqual(first.body.grants[0].tools);
    expect((await w.call('GET', '/api/mcp/tool-listings')).body.reviews).toEqual([
      expect.objectContaining({ profile: 'dev', targetId: A, added: ['delete'] }),
    ]);

    await w.call('PUT', '/api/mcp/profiles/dev/grants', grant({ kind: 'tools', names: ['search'] }));
    expect((await w.call('GET', '/api/mcp/tool-listings')).body.reviews).toEqual([]);

    await w.call('PUT', '/api/mcp/profiles/dev/grants', grant({ kind: 'all', acknowledgedAt: '2026-12-19T12:00:00Z' }));
    expect((await w.call('GET', '/api/mcp/tool-listings')).body.reviews).toHaveLength(1);
    await w.call('DELETE', '/api/mcp/profiles/dev');
    expect((await w.call('GET', '/api/mcp/tool-listings')).body.reviews).toEqual([]);
    restoreRows();
  });
});

describe('GET /api/mcp/tool-listings', () => {
  test('is readable while switched off (it only reads what was kept)', async () => {
    const { w, restoreRows } = await setup();
    world = w;
    await w.rt.providerSwitch.set({ enabled: false });
    const res = await w.call('GET', '/api/mcp/tool-listings');
    restoreRows();
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ targets: [], reviews: [] });
  });
});

describe('capability', () => {
  test('both routes need manage:grants', () => {
    const readonly = {
      id: 'u',
      type: 'user' as const,
      name: 'Viewer',
      roles: ['user'],
      capabilities: [...READONLY_CAPABILITIES],
    };
    for (const method of ['GET', 'POST']) {
      expect(getRequiredCapability('/api/mcp/tool-listings', method)).toBe('manage:grants');
      expect(
        authorizeRequest(readonly, getRequiredCapability('/api/mcp/tool-listings', method), (p, c) =>
          principalHasCapability(p, c),
        ),
      ).toBe('missing-capability');
    }
  });
});
