/**
 * `GET /api/mcp/client-setup` (spec 002, slice 05, D05-15, Q5, O14): only harness-proven
 * configurations, each snippet with the placeholder and never a token; named clients are NOT RUN.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterEach, describe, expect, test } from 'bun:test';

import { authorizeRequest, getRequiredCapability, principalHasCapability } from '../../middleware/auth';
import { READONLY_CAPABILITIES } from '../../services/auth/oidc-provider';
import { MCP_OAUTH_REDIRECT_URIS } from '../../services/core/mcp/access';
import { HARNESS_ROWS, buildClientSetup } from '../../services/core/mcp/client-setup';
import { controlWorld, type ControlWorld } from './control-harness';

let world: ControlWorld | undefined;
afterEach(async () => {
  await world?.restore();
  world = undefined;
});

const AK_ENV = { HOLA_AUTH_MODE: 'authentik', HOLA_MCP_DOMAIN: 'mcp.example.test' };

describe('the configurations', () => {
  test('only forms with a passing harness row; each cites that row in proofRow (#763); the placeholder, never a token', async () => {
    world = await controlWorld();
    const res = await world.call('GET', '/api/mcp/client-setup');
    expect(res.status).toBe(200);
    expect(res.body.endpoint).toBe('https://mcp.example.test/mcp');
    expect(res.body.exposure).toBe('private');
    const ids = res.body.configurations.map((c: { id: string }) => c.id);
    expect(ids).toEqual(['streamable-http-bearer', 'streamable-http-x-api-key']);
    expect(Object.keys(HARNESS_ROWS).sort()).toEqual([...ids].sort());
    for (const c of res.body.configurations) {
      expect(c.proof).toBe('harness');
      // #763: the row is a structured field, not text inside the label.
      expect(c.proofRow).toBe(HARNESS_ROWS[c.id as keyof typeof HARNESS_ROWS]!.row);
      expect(c.label).not.toMatch(/harness row/);
      expect(c.snippet).toContain('<HOLA_MCP_TOKEN>');
      expect(c.snippet).toContain('https://mcp.example.test/mcp');
    }
    expect(res.text).not.toMatch(/hola_mcp_[A-Za-z0-9_-]/);
  });

  test('each cited row exists in the joint suite source', () => {
    const source = readFileSync(join(import.meta.dir, '..', 'integration', 'mcp-gateway-auth.it.ts'), 'utf8');
    for (const { row, marker } of Object.values(HARNESS_ROWS)) {
      expect(source).toContain(`test('${row} `);
      expect(source).toContain(marker);
    }
  });

  test('the header names are the ones the harness sent', () => {
    const setup = buildClientSetup({ env: { HOLA_MCP_DOMAIN: 'mcp.example.test' }, exposure: 'private' });
    expect(setup.configurations.find((c) => c.id === 'streamable-http-bearer')?.snippet).toContain(
      'Authorization: Bearer <HOLA_MCP_TOKEN>',
    );
    expect(setup.configurations.find((c) => c.id === 'streamable-http-x-api-key')?.snippet).toContain(
      'X-API-Key: <HOLA_MCP_TOKEN>',
    );
  });

  test('without HOLA_MCP_DOMAIN the endpoint is a named placeholder, not a guess; blank counts as unset', () => {
    for (const domain of [undefined, '', '  ']) {
      const setup = buildClientSetup({
        env: domain === undefined ? {} : { HOLA_MCP_DOMAIN: domain },
        exposure: 'private',
      });
      expect(setup.endpoint).toBe('https://<HOLA_MCP_DOMAIN>/mcp');
      expect(setup.notes.some((n) => n.includes('HOLA_MCP_DOMAIN is not set'))).toBe(true);
    }
  });

  test('named clients are all NOT RUN, and the notes are fixed strings', async () => {
    world = await controlWorld();
    const { body } = await world.call('GET', '/api/mcp/client-setup');
    expect(body.namedClients.length).toBeGreaterThan(0);
    for (const c of body.namedClients) expect(c.status).toBe('NOT RUN');
    expect(body.notes.join('\n')).toMatch(/two minutes/);
    expect(body.notes.join('\n')).toMatch(/refresh/i);
  });
});

describe('oauth', () => {
  test('absent in none mode', async () => {
    world = await controlWorld();
    world.rt.access.attachProvisioner(world.provisioner);
    expect((await world.call('GET', '/api/mcp/client-setup')).body.oauth).toBeUndefined();
  });

  test('absent in Authentik mode until OAuth is ready', async () => {
    world = await controlWorld({ env: AK_ENV });
    expect((await world.call('GET', '/api/mcp/client-setup')).body.oauth).toBeUndefined();
  });

  test('present when ready, with exactly the two callback URIs and the public client id', async () => {
    world = await controlWorld({ env: AK_ENV });
    world.rt.access.attachProvisioner(world.provisioner);
    const { body } = await world.call('GET', '/api/mcp/client-setup');
    expect(body.oauth).toEqual({
      issuer: 'https://auth.example.test/application/o/hola-mcp/',
      clientId: 'hola-mcp-client',
      redirectUris: [...MCP_OAUTH_REDIRECT_URIS],
      scope: 'hola:mcp',
      proof: 'harness',
    });
    expect(body.oauth.redirectUris).toHaveLength(2);
  });
});

describe('gating', () => {
  test('MCP_DISABLED (409) while switched off', async () => {
    world = await controlWorld();
    await world.rt.providerSwitch.set({ enabled: false });
    const res = await world.call('GET', '/api/mcp/client-setup');
    expect(res.status).toBe(409);
    expect(res.body.error).toMatchObject({ code: 'MCP_DISABLED' });
  });

  test('needs manage:grants, and only that', () => {
    const readonly = {
      id: 'u',
      type: 'user' as const,
      name: 'Viewer',
      roles: ['user'],
      capabilities: [...READONLY_CAPABILITIES],
    };
    expect(getRequiredCapability('/api/mcp/client-setup', 'GET')).toBe('manage:grants');
    expect(
      authorizeRequest(readonly, getRequiredCapability('/api/mcp/client-setup', 'GET'), (p, c) =>
        principalHasCapability(p, c),
      ),
    ).toBe('missing-capability');
  });

  test('other methods are not a route', async () => {
    world = await controlWorld();
    const res = await world.call('POST', '/api/mcp/client-setup', {});
    expect(res.status).not.toBe(200);
  });
});
