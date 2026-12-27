/**
 * Secret sweep (spec 002 slice 04, FR-029/FR-030/SC-005): plant synthetic secrets,
 * drive every access operation, and assert none appears anywhere except the one
 * owner-only file meant to hold it. "A backup copy of hola-data" is every file the
 * service wrote, read back as text.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parse as parseYAML } from 'yaml';

import type { DiagnosticsReport } from '@hola/shared';

import { buildSupportBundle } from '../../../../cli/src/commands/doctor/export';
import { InProcessEventBus } from '../../services/core/event-bus';
import { McpAccessError } from '../../services/core/mcp/access-store';
import { mcpChecks } from '../../services/core/mcp/diagnostics';
import { publishMcpEvents } from '../../services/core/mcp/events';
import { RealMcpToolListing } from '../../services/core/mcp/tool-listing';
import { MockMcpToolListing } from '../../services/core/mcp/tool-listing';
import { mcpPaths } from '../../services/core/mcp/types';
import { RealMcpUpstreamCredentials } from '../../services/core/mcp/upstream-credentials';
import { getServices } from '../../services/simple-factory';
import { started, USER_A, grantAll, type Harness } from '../mcp/access-harness';
import { controlWorld, type ControlWorld } from '../mcp/control-harness';
import { tokenSecret } from '../mcp/token-parts';

const INTROSPECTION = 'synthetic-introspection-secret'; // FakeProvisioner's client secret
const UPSTREAM = 'synthetic-upstream-credential-7777';

let logs: string[] = [];
const realLog = console.log;
const realWarn = console.warn;
const realErr = console.error;
beforeEach(() => {
  logs = [];
  const sink = (...a: unknown[]) =>
    void logs.push(a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' '));
  console.log = sink;
  console.warn = sink;
  console.error = sink;
});
afterEach(() => {
  console.log = realLog;
  console.warn = realWarn;
  console.error = realErr;
});

const everywhere = (h: Harness, extra: unknown[]): Map<string, string> => {
  const out = new Map<string, string>();
  for (const [p, f] of h.files.files) out.set(`file:${p}`, f.content);
  out.set('logs', logs.join('\n'));
  extra.forEach((e, i) => out.set(`value:${i}`, JSON.stringify(e)));
  return out;
};

describe('secret sweep', () => {
  test('a Hola token secret is held nowhere (only its verifier), an introspection secret only in introspection.secret, an upstream credential only in its 0440 file', async () => {
    const h = await started();
    const creds = new RealMcpUpstreamCredentials(h.files, h.paths);
    await h.svc.createProfile({ id: 'dev', name: 'Dev' }, 'admin');
    await h.svc.setGrants('dev', [grantAll]);
    const t = await h.svc.createToken({ name: 'ci', profile: 'dev' }, 'admin');
    const secret = tokenSecret(t.token);
    const rotated = await h.svc.rotateToken(t.id, 'admin');
    const rotatedSecret = tokenSecret(rotated.token);
    await h.svc.revokeToken(rotated.id, 'admin');
    await h.svc.bind(USER_A, 'dev', 'admin');
    await h.svc.ensureOAuth();
    await creds.prepare('abcdefghij', UPSTREAM);
    await h.svc.unbind(USER_A, 'admin');

    const surfaces = [
      await h.svc.listProfiles(),
      await h.svc.listTokens(),
      await h.svc.listBindings(),
      await h.svc.renderProfiles(),
      h.writer.current(),
      h.audits,
      h.svc.status(),
      await h.svc.healthCheck(),
    ];
    const all = everywhere(h, surfaces);

    for (const [where, text] of all) {
      expect(text, `${where} holds a token secret`).not.toContain(secret);
      expect(text, `${where} holds a rotated token secret`).not.toContain(rotatedSecret);
      expect(text, `${where} holds a full token`).not.toContain(t.token);
      if (where !== `file:${h.paths.adapterIntrospectionSecret}`)
        expect(text, `${where} holds the introspection secret`).not.toContain(INTROSPECTION);
      if (where !== `file:${h.paths.secretsDir}/abcdefghij.token`)
        expect(text, `${where} holds the upstream credential`).not.toContain(UPSTREAM);
    }
    expect(h.files.files.get(h.paths.adapterIntrospectionSecret)).toMatchObject({ mode: 0o440, gid: 64991 });
    expect(h.files.files.get(`${h.paths.secretsDir}/abcdefghij.token`)).toMatchObject({ mode: 0o440, gid: 64990 });
    expect(h.files.files.get(h.paths.access)!.mode).toBe(0o600);
  });

  test('failures do not echo secrets either: a failed provisioner, a failed write and a refused value', async () => {
    const h = await started();
    const creds = new RealMcpUpstreamCredentials(h.files, h.paths);
    h.prov.ensureMcpResource = async () => {
      throw new Error('authentik 500');
    };
    await h.svc.ensureOAuth();
    await creds.prepare('abcdefghij', UPSTREAM);
    h.files.failWrites = () => true;
    let message = '';
    try {
      await creds.prepare('abcdefghij', `${UPSTREAM}-next`);
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).not.toContain(UPSTREAM);
    expect(logs.join('\n')).not.toContain(UPSTREAM);
  });
});

// ---- slice 07 (R14): what a copy of hola-data can hold ---------------------------------------------------------

describe('a backup of hola-data holds no MCP secret', () => {
  test('the two files holding a secret value live on their own volumes, mounted over hola-data', async () => {
    const compose = parseYAML(await readFile(join(import.meta.dir, '../../../../compose/docker-compose.yml'), 'utf8'), {
      merge: true,
    }) as { services: Record<string, { volumes?: string[] }> };
    const paths = mcpPaths('/data');
    const mounts = (compose.services.server?.volumes ?? []).map((v) => v.split(':'));
    expect(mounts.find(([, at]) => at === '/data')?.[0]).toBeDefined();
    for (const file of [`${paths.secretsDir}/abcdefghij.token`, paths.adapterIntrospectionSecret]) {
      const over = mounts.find(([source, at]) => file.startsWith(`${at}/`) && at !== '/data' && source !== undefined);
      expect(over, `${file} is stored inside hola-data`).toBeDefined();
      expect(over![0]).not.toBe(mounts.find(([, at]) => at === '/data')![0]);
    }
  });
});

// ---- slice 05: every control-plane surface (O2, FR-029) ---------------------------------------------------------

const LISTING_TOKEN = `hola_mcp_zzzzzzzzzzzz_${'L'.repeat(43)}`;
const LISTING_JWT = `eyJhbGciOiJSUzI1NiJ9.${Buffer.from(JSON.stringify({ sub: '3f1c2d4e-5a6b-4c7d-8e9f-0a1b2c3d4e5f', note: 'planted-claim-9c1' })).toString('base64url')}.${'S'.repeat(40)}`;
const TARGET = 'abcdefghij';
const SWEEP_UUID = '3f1c2d4e-5a6b-4c7d-8e9f-0a1b2c3d4e5f';

describe('slice 05 surfaces never carry a planted secret', () => {
  let world: ControlWorld | undefined;
  afterEach(async () => {
    await world?.restore();
    world = undefined;
  });

  test('routes, the audit view, diagnostics, mcp_update events and the support bundle hold no token or listing credential (only the one create or rotate response does)', async () => {
    const w = (world = await controlWorld({ realAccess: true }));
    w.rt.bindDeployments({
      getDeployment: async () => ({ id: 'dep1', mcpConsents: [{ endpointId: 'notes', targetId: TARGET }] }),
      mcpEndpointRows: async () => [],
    } as never);
    const deployments = getServices().deployments as unknown as { mcpEndpointRows?: unknown };
    const originalRows = deployments.mcpEndpointRows;
    deployments.mcpEndpointRows = async () => [];
    const bus = new InProcessEventBus();
    const events: unknown[] = [];
    bus.subscribe((e) => void events.push(e));
    const stopEvents = publishMcpEvents(w.rt, bus);

    const listing = new MockMcpToolListing(w.rt.observations);
    listing.names.set(TARGET, ['search', 'read']);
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
      targets: [{ targetId: TARGET, deploymentId: 'dep1', endpointId: 'notes', state: 'active' }],
    });

    const responses: string[] = [];
    const call = async (method: string, path: string, body?: unknown) => {
      const r = await w.call(method, path, body);
      responses.push(`${method} ${path} -> ${r.status}\n${r.text}`);
      return r;
    };

    await call('PUT', '/api/mcp/provider', { enabled: true });
    await call('PUT', '/api/mcp/provider', { exposure: 'private' });
    await call('POST', '/api/mcp/profiles', { id: 'dev', name: 'Developers' });
    await call('PATCH', '/api/mcp/profiles/dev', { name: 'Devs' });
    await call('PUT', '/api/mcp/profiles/dev/grants', {
      grants: [
        { deploymentId: 'dep1', endpointId: 'notes', targetId: TARGET, tools: { kind: 'tools', names: ['search'] } },
      ],
    });
    // The two responses that may carry a token.
    const created = await w.call('POST', '/api/mcp/tokens', { name: 'ci', profile: 'dev' });
    const rotated = await w.call('POST', `/api/mcp/tokens/${created.body.id}/rotate`);
    const planted = [created.body.token as string, rotated.body.token as string];
    expect(planted.every((t) => /^hola_mcp_[a-z2-7]{12}_/.test(t))).toBe(true);
    // Their metadata stays on the record, so the bodies minus the token are swept too.
    responses.push(
      JSON.stringify({ ...created.body, token: undefined }),
      JSON.stringify({ ...rotated.body, token: undefined }),
    );

    await call('GET', '/api/mcp/tokens');
    await call('GET', '/api/mcp/profiles');
    await call('GET', '/api/mcp/bindings');
    await call('PUT', `/api/mcp/bindings/${SWEEP_UUID}`, { profile: 'dev' });
    await call('POST', '/api/mcp/tool-listings', { credential: LISTING_TOKEN });
    await call('POST', '/api/mcp/tool-listings', { credential: LISTING_JWT });
    await call('POST', '/api/mcp/tool-listings', { credential: planted[1] });
    // The refusal paths: a credential in the wrong shape, then a gateway that cannot be reached.
    await call('POST', '/api/mcp/tool-listings', { credential: `not-a-credential-${LISTING_TOKEN}` });
    w.rt.toolListing = new RealMcpToolListing({
      endpoint: async () => ({ ok: false, reason: 'not-found' }),
      observations: w.rt.observations!,
      profileOf: async () => undefined,
      generation: () => 2,
    });
    await call('POST', '/api/mcp/tool-listings', { credential: LISTING_TOKEN });
    listing.failWith = new McpAccessError(
      'MCP_LISTING_UNAUTHORIZED',
      'The MCP gateway did not accept that credential.',
      422,
      undefined,
      { reason: 'token-revoked' },
    );
    w.rt.toolListing = listing;
    await call('POST', '/api/mcp/tool-listings', { credential: LISTING_JWT });
    await call('GET', '/api/mcp/tool-listings');
    await call('GET', '/api/mcp/status');
    await call('GET', '/api/mcp/targets');
    await call('GET', '/api/mcp/client-setup');
    await call('POST', '/api/mcp/reconcile');
    await call('GET', '/api/mcp/audit?source=control&limit=500');
    await call('GET', '/api/mcp/audit?source=decisions&limit=500');
    await call('DELETE', `/api/mcp/tokens/${created.body.id}`);
    await call('DELETE', '/api/mcp/profiles/dev');
    await call('PUT', '/api/mcp/provider', { enabled: false });

    // The same status the doctor and the support bundle read.
    const status = (await w.call('GET', '/api/mcp/status')).body;
    const checks = mcpChecks({ status, adapter: 'read' });
    const bundle = buildSupportBundle({
      cliVersion: '0.0.0',
      doctor: { checks: [] } as unknown as DiagnosticsReport,
      mcp: status,
      now: new Date('2026-12-19T00:00:00Z'),
    });
    stopEvents();
    deployments.mcpEndpointRows = originalRows;

    const surfaces: Array<[string, string]> = [
      ['route responses', responses.join('\n')],
      ['control audit log', JSON.stringify(w.audit())],
      ['diagnostics', JSON.stringify(checks)],
      ['mcp_update events', JSON.stringify(events)],
      ['support bundle', JSON.stringify(bundle)],
      ['process log', logs.join('\n')],
    ];
    for (const [file, f] of (w.rt.files as unknown as { files: Map<string, { content: string }> }).files)
      surfaces.push([`file:${file}`, f.content]);
    expect(events.length).toBeGreaterThan(0);
    expect(w.audit().length).toBeGreaterThan(5);

    const secrets = [
      LISTING_TOKEN,
      LISTING_JWT,
      ...planted,
      ...planted.map(tokenSecret),
      LISTING_TOKEN.slice(-43),
      LISTING_JWT.split('.')[2]!,
      'planted-claim-9c1',
    ];
    for (const [where, text] of surfaces) {
      for (const secret of secrets) expect(text, `${where} holds a planted value`).not.toContain(secret);
    }
  });
});
