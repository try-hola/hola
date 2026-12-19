/**
 * A Hola-issued MCP token (`hola_mcp_<id>_<secret>`) opens MCP and nothing else
 * (spec 002 slice 04, FR-029): presented to the control plane as a Bearer token
 * or as `X-API-Key`, it authenticates nobody. The control plane is driven with
 * the production provider chain, not the Mock auth service (which accepts any token).
 */
import { afterEach, beforeAll, describe, expect, test } from 'bun:test';

import { featureFlags } from '../../config/features';
import { createAuthMiddleware } from '../../middleware/auth';
import { RealAuthService } from '../../services/auth/auth-service';
import { createAdminApiKeyProvider } from '../../services/auth/api-key-config';
import { createOidcAuthProvider } from '../../services/auth/oidc-provider';
import { getServices } from '../../services/simple-factory';
import { setupTestServer, TEST_BASE_URL } from '../utils/server';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const TOKEN = `hola_mcp_abcdefghijkl_${'A'.repeat(43)}`;
const ADMIN_KEY = 'synthetic-admin-key-for-test-only';
const prev = featureFlags.useAuth;
let original: unknown;

describe('Hola MCP tokens are not control-plane credentials', () => {
  beforeAll(async () => {
    await setupTestServer();
  });
  afterEach(() => {
    featureFlags.useAuth = prev;
    if (original) (getServices() as unknown as Record<string, unknown>).auth = original;
  });

  const chain = (): void => {
    original = getServices().auth;
    const real = new RealAuthService(true);
    real.registerProvider(createAdminApiKeyProvider(ADMIN_KEY));
    real.registerProvider(createOidcAuthProvider());
    (getServices() as unknown as Record<string, unknown>).auth = real;
    featureFlags.useAuth = true;
  };
  const call = (headers: Record<string, string>) =>
    createAuthMiddleware()(new Request(`${TEST_BASE_URL}/api/deployments`, { headers }), async () => new Response('ok'));

  test('as a Bearer token → 401', async () => {
    chain();
    expect((await call({ authorization: `Bearer ${TOKEN}` })).status).toBe(401);
  });

  test('as X-API-Key → 401', async () => {
    chain();
    expect((await call({ 'x-api-key': TOKEN })).status).toBe(401);
  });

  test('the same chain accepts the admin key (the 401s above are about the token, not the setup)', async () => {
    chain();
    expect((await call({ authorization: `Bearer ${ADMIN_KEY}` })).status).toBe(200);
  });

  test('no auth provider in the production factory knows the hola_mcp_ prefix', () => {
    const src = readFileSync(join(import.meta.dir, '../../services/simple-factory.ts'), 'utf8');
    expect(src).not.toContain('hola_mcp');
    expect(src).not.toMatch(/registerProvider\([^)]*[Mm]cp/);
  });
});

// Slice 05 (O4): every MCP control route refuses a data-plane credential. The Hola token is
// checked as Bearer and as X-API-Key; a JWT signed for the MCP provider's issuer is checked as Bearer.
describe('data-plane credentials on every /api/mcp/* route (O4)', () => {
  beforeAll(async () => {
    await setupTestServer();
  });
  afterEach(() => {
    featureFlags.useAuth = prev;
    if (original) (getServices() as unknown as Record<string, unknown>).auth = original;
  });

  const ROUTES: Array<[string, string]> = [
    ['GET', '/api/mcp/status'],
    ['GET', '/api/mcp/targets'],
    ['PUT', '/api/mcp/provider'],
    ['POST', '/api/mcp/reconcile'],
    ['GET', '/api/mcp/profiles'],
    ['POST', '/api/mcp/profiles'],
    ['PATCH', '/api/mcp/profiles/x1'],
    ['PUT', '/api/mcp/profiles/x1/grants'],
    ['DELETE', '/api/mcp/profiles/x1'],
    ['GET', '/api/mcp/bindings'],
    ['PUT', '/api/mcp/bindings/8b0f7c9e-1d2a-4c3b-9e5f-0123456789ab'],
    ['DELETE', '/api/mcp/bindings/8b0f7c9e-1d2a-4c3b-9e5f-0123456789ab'],
    ['GET', '/api/mcp/tokens'],
    ['POST', '/api/mcp/tokens'],
    ['POST', '/api/mcp/tokens/abcdefghijkl/rotate'],
    ['DELETE', '/api/mcp/tokens/abcdefghijkl'],
    ['POST', '/api/mcp/tool-listings'],
    ['GET', '/api/mcp/tool-listings'],
    ['GET', '/api/mcp/audit'],
    ['GET', '/api/mcp/client-setup'],
  ];
  const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
  // Shaped like an access token the MCP OAuth provider would issue; the signature is never valid here.
  const MCP_JWT = `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64({ iss: 'https://auth.example.test/application/o/hola-mcp/', aud: 'https://mcp.example.test/mcp', sub: 'user', scope: 'hola:mcp' })}.${'s'.repeat(43)}`;

  const call = (method: string, path: string, headers: Record<string, string>) =>
    createAuthMiddleware()(new Request(`${TEST_BASE_URL}${path}`, { method, headers, ...(method === 'GET' || method === 'DELETE' ? {} : { body: '{}' }) }), async () => new Response('ok'));
  const chain = (): void => {
    original = getServices().auth;
    const real = new RealAuthService(true);
    real.registerProvider(createAdminApiKeyProvider(ADMIN_KEY));
    real.registerProvider(createOidcAuthProvider());
    (getServices() as unknown as Record<string, unknown>).auth = real;
    featureFlags.useAuth = true;
  };

  for (const [method, path] of ROUTES) {
    test(`${method} ${path}: Hola token (Bearer, X-API-Key) and an MCP-provider JWT → 401`, async () => {
      chain();
      expect((await call(method, path, { authorization: `Bearer ${TOKEN}` })).status).toBe(401);
      expect((await call(method, path, { 'x-api-key': TOKEN })).status).toBe(401);
      expect((await call(method, path, { authorization: `Bearer ${MCP_JWT}` })).status).toBe(401);
    });
  }

  test('the admin key reaches the same routes (the 401s are about the credential)', async () => {
    chain();
    expect((await call('GET', '/api/mcp/status', { authorization: `Bearer ${ADMIN_KEY}` })).status).toBe(200);
  });
});
