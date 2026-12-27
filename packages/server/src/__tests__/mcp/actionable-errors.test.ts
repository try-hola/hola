/**
 * Actionable errors (spec 002, slice 05, O8): a failed grant policy, a failed gateway reload, a credential
 * failure, a network failure and a store failure each answer with a stable `code`, a fixed `message`, an
 * `action` where the operator can act, and no secret or upstream text.
 *
 * "Fixed" is checked by sending two different hostile inputs and getting the same message back.
 */
import { afterEach, describe, expect, test } from 'bun:test';

import { mcpChecks } from '../../services/core/mcp/diagnostics';
import { MockMcpFileStore } from '../../services/core/mcp/files';
import { sanitizeGatewayError } from '../../services/core/mcp/gateway';
import { RealMcpToolListing } from '../../services/core/mcp/tool-listing';
import { controlWorld, type ControlWorld } from './control-harness';

/** Captured before the in-process server replaces the global `fetch`: the listing must reach a real socket. */
const realFetch = globalThis.fetch;

let world: ControlWorld | undefined;
let upstream: ReturnType<typeof Bun.serve> | undefined;
afterEach(async () => {
  upstream?.stop(true);
  upstream = undefined;
  await world?.restore();
  world = undefined;
});

const TARGET = 'abcdefghij';
const TOKEN = `hola_mcp_aaaaaaaaaaaa_${'B'.repeat(43)}`;
/** Text an upstream, a gateway or a hostile caller might put in a failure; none of it may come back out. */
const PLANTED = ['upstream-said-9f3a', 'planted-input-77c1', '10.77.5.21', 'ECONNREFUSED', 'Bearer', 'stack trace'];

const gatewayStatus = (over: Record<string, unknown> = {}) =>
  ({
    state: 'healthy',
    desiredGeneration: 2,
    appliedGeneration: 2,
    barrier: { profiles: 0 },
    route: 'emitted',
    limits: { rateLimitPerMinute: 600, responseIdleTimeoutSeconds: 120, maxInFlightRequests: 64 },
    concurrencyBound: 'ingress',
    toolNames: 'not-observed',
    targets: [{ targetId: TARGET, deploymentId: 'dep1', endpointId: 'notes', state: 'active' }],
    ...over,
  }) as never;

async function setup(): Promise<ControlWorld> {
  const w = await controlWorld({ realAccess: true });
  w.rt.bindDeployments({
    getDeployment: async () => ({ id: 'dep1', mcpConsents: [{ endpointId: 'notes', targetId: TARGET }] }),
    mcpEndpointRows: async () => [],
  } as never);
  w.gateway.setStatus(gatewayStatus());
  return w;
}

function expectActionable(
  res: {
    status: number;
    text: string;
    body: { error: { code: string; message: string; action?: string; [k: string]: unknown } };
  },
  expected: { code: string; status: number },
): void {
  expect(res.status).toBe(expected.status);
  expect(res.body.error.code).toBe(expected.code);
  expect(typeof res.body.error.message).toBe('string');
  expect(res.body.error.message.length).toBeGreaterThan(0);
  expect(typeof res.body.error.action, `${expected.code} names what the operator can do`).toBe('string');
  expect((res.body.error.action ?? '').length).toBeGreaterThan(0);
  for (const text of [...PLANTED, TOKEN]) expect(res.text, `${expected.code} echoes ${text}`).not.toContain(text);
}

describe('a failed grant policy', () => {
  test('an unacknowledged all-tools grant and a grant on an unconsented target each have a code and an action, and the message does not depend on the input', async () => {
    world = await setup();
    await world.call('POST', '/api/mcp/profiles', { id: 'dev', name: 'Dev' });
    const grant = (tools: unknown, targetId = TARGET) => ({
      grants: [{ deploymentId: 'dep1', endpointId: 'notes', targetId, tools }],
    });

    const first = await world.call('PUT', '/api/mcp/profiles/dev/grants', grant({ kind: 'all' }));
    expectActionable(first, { code: 'MCP_ALL_TOOLS_UNACKNOWLEDGED', status: 400 });
    const second = await world.call(
      'PUT',
      '/api/mcp/profiles/dev/grants',
      grant({ kind: 'all', note: 'planted-input-77c1' }),
    );
    expect(second.body.error.message).toBe(first.body.error.message);

    world.rt.bindDeployments({
      getDeployment: async () => ({ id: 'dep1', mcpConsents: [] }),
      mcpEndpointRows: async () => [],
    } as never);
    const unknown = await world.call(
      'PUT',
      '/api/mcp/profiles/dev/grants',
      grant({ kind: 'tools', names: ['search'] }),
    );
    expectActionable(unknown, { code: 'MCP_GRANT_TARGET_UNKNOWN', status: 400 });
    const other = await world.call(
      'PUT',
      '/api/mcp/profiles/dev/grants',
      grant({ kind: 'tools', names: ['search'] }, 'planted-input-77c1'.slice(0, 10)),
    );
    expect(other.body.error.message).toBe(unknown.body.error.message);
  });
});

describe('a failed gateway reload', () => {
  test("validate-failed is a stable reason on the status, the gateway's own line reaches it only sanitized, and the doctor says what to do", async () => {
    world = await setup();
    // `lastError` is the gateway service's sanitized line (slice 03): addresses and tokens are already replaced.
    const lastError = sanitizeGatewayError(`candidate rejected near 10.77.5.21 with ${TOKEN}`);
    expect(lastError).toContain('<ip>');
    world.gateway.setStatus(
      gatewayStatus({ state: 'degraded', reason: 'validate-failed', appliedGeneration: 1, lastError }),
    );
    const status = await world.call('GET', '/api/mcp/status');
    expect(status.status).toBe(200);
    expect(status.body.gateway).toMatchObject({ state: 'degraded', reason: 'validate-failed' });
    for (const text of ['10.77.5.21', TOKEN]) expect(status.text).not.toContain(text);

    const checks = mcpChecks({ status: status.body, adapter: 'read' });
    const gateway = checks.find((c) => c.id === 'mcp-gateway')!;
    expect(gateway.status).not.toBe('pass');
    expect(gateway.action).toContain('hola mcp reconcile');
    expect(gateway.evidence).toContain('validate-failed');
    for (const check of checks)
      for (const text of ['10.77.5.21', TOKEN]) expect(JSON.stringify(check)).not.toContain(text);
  });
});

describe('a credential failure', () => {
  test('a listing the gateway refuses with 401 is MCP_LISTING_UNAUTHORIZED with an action and none of the upstream body', async () => {
    world = await setup();
    upstream = Bun.serve({
      port: 0,
      fetch: () =>
        new Response(
          JSON.stringify({
            error: 'invalid_token',
            error_description: 'token-revoked',
            detail: 'upstream-said-9f3a 10.77.5.21 stack trace',
          }),
          { status: 401, headers: { 'content-type': 'application/json' } },
        ),
    });
    world.rt.toolListing = new RealMcpToolListing({
      endpoint: async () => ({ ok: true, url: `http://127.0.0.1:${upstream!.port}/mcp` }),
      observations: world.rt.observations!,
      profileOf: async () => undefined,
      generation: () => 2,
      fetchImpl: realFetch,
    });
    const res = await world.call('POST', '/api/mcp/tool-listings', { credential: TOKEN });
    expectActionable(res, { code: 'MCP_LISTING_UNAUTHORIZED', status: 422 });
    expect(res.body.error.reason).toBe('token-revoked');
    const again = await world.call('POST', '/api/mcp/tool-listings', {
      credential: `hola_mcp_bbbbbbbbbbbb_${'C'.repeat(43)}`,
    });
    expect(again.body.error.message).toBe(res.body.error.message);
  });
});

describe('a network failure', () => {
  test('a gateway that cannot be reached is MCP_LISTING_UNAVAILABLE with an action, and no address or socket error', async () => {
    world = await setup();
    // A port nothing listens on: bind one, then close it.
    const probe = Bun.serve({ port: 0, fetch: () => new Response('') });
    const port = probe.port;
    probe.stop(true);
    world.rt.toolListing = new RealMcpToolListing({
      endpoint: async () => ({ ok: true, url: `http://127.0.0.1:${port}/mcp` }),
      observations: world.rt.observations!,
      profileOf: async () => undefined,
      generation: () => 2,
      fetchImpl: realFetch,
    });
    const res = await world.call('POST', '/api/mcp/tool-listings', { credential: TOKEN });
    expectActionable(res, { code: 'MCP_LISTING_UNAVAILABLE', status: 503 });
    expect(res.text).not.toContain(String(port));
    expect(res.text).not.toContain('127.0.0.1');
  });

  test('a gateway whose address cannot be read names a reason code, not the Docker error', async () => {
    world = await setup();
    world.rt.toolListing = new RealMcpToolListing({
      endpoint: async () => ({ ok: false, reason: 'not-found' }),
      observations: world.rt.observations!,
      profileOf: async () => undefined,
      generation: () => 2,
      fetchImpl: realFetch,
    });
    const res = await world.call('POST', '/api/mcp/tool-listings', { credential: TOKEN });
    expectActionable(res, { code: 'MCP_LISTING_UNAVAILABLE', status: 503 });
    expect(res.body.error.reason).toBe('not-found');
  });
});

describe('a store failure', () => {
  test('an access change the store cannot write is a 503 with a code and an action, and the file error never reaches the operator', async () => {
    world = await setup();
    await world.call('POST', '/api/mcp/profiles', { id: 'dev', name: 'Dev' });
    (world.rt.files as MockMcpFileStore).failWrites = () => true;
    const res = await world.call('POST', '/api/mcp/tokens', { name: 'ci', profile: 'dev' });
    expect(res.status).toBeGreaterThanOrEqual(500);
    expect(res.body.error.code).toBeTruthy();
    expect(typeof res.body.error.action, `${res.body.error.code} names what the operator can do`).toBe('string');
    expect(res.text).not.toContain('[mock] write failed');
    expect(res.text).not.toContain('/data/');
    // And the credential-bearing request left nothing behind.
    (world.rt.files as MockMcpFileStore).failWrites = undefined;
    const listed = await world.call('GET', '/api/mcp/tokens');
    expect(listed.body).toEqual([]);
  });
});
