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
