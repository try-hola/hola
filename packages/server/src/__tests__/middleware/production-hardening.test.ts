/**
 * Production hardening (#890): Bun's development mode follows the environment,
 * `/docs/migration` escapes its query values, the Phase 0 scaffolding and the
 * header-built mock identity are gone, and with auth off CORS names only the
 * dashboard's own origins.
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';

import { API, AUTH_API } from '@hola/shared';
import { featureFlags } from '../../config/features';
import { bunServeDevelopment } from '../../config/serve-options';
import { corsAllowOrigin } from '../../middleware/cors';
import { setupTestServer, teardownTestServer, TEST_BASE_URL } from '../utils/server';

describe('Bun.serve development mode', () => {
  test('is on only in the development environment', () => {
    expect(bunServeDevelopment('development')).toBe(true);
    expect(bunServeDevelopment('production')).toBe(false);
    expect(bunServeDevelopment('test')).toBe(false);
  });

  test('follows NODE_ENV, and is off when NODE_ENV is unset', async () => {
    const module = new URL('../../config/serve-options.ts', import.meta.url).pathname;
    const script = `import { bunServeDevelopment } from ${JSON.stringify(module)}; console.log(bunServeDevelopment());`;
    const run = async (nodeEnv: string | undefined) => {
      const env: Record<string, string> = {};
      for (const [k, v] of Object.entries(process.env)) {
        if (v !== undefined && !['NODE_ENV', 'VITEST', 'HOLA_DISABLE_AUTOSTART'].includes(k)) env[k] = v;
      }
      if (nodeEnv !== undefined) env.NODE_ENV = nodeEnv;
      const proc = Bun.spawn(['bun', '-e', script], { env, stdout: 'pipe', stderr: 'ignore' });
      const out = await new Response(proc.stdout).text();
      await proc.exited;
      return out.trim().split('\n').at(-1);
    };
    expect(await run('production')).toBe('false');
    expect(await run(undefined)).toBe('false');
    expect(await run('development')).toBe('true');
  });

  test('server.ts takes the mode from the environment', async () => {
    const source = await Bun.file(new URL('../../server.ts', import.meta.url)).text();
    expect(source).toContain('development: bunServeDevelopment(),');
    expect(source).not.toContain('development: true');
  });
});

describe('corsAllowOrigin', () => {
  const base = { host: 'hola.example.test', trustedHosts: ['dash.example.test', 'alt.example.test:8443'] };

  test('is * with auth on', () => {
    expect(corsAllowOrigin({ ...base, useAuth: true, origin: 'https://elsewhere.example' })).toBe('*');
    expect(corsAllowOrigin({ ...base, useAuth: true, origin: null })).toBe('*');
  });

  test('with auth off, names only the dashboard origins', () => {
    const off = (origin: string | null) => corsAllowOrigin({ ...base, useAuth: false, origin });
    expect(off('https://hola.example.test')).toBe('https://hola.example.test');
    expect(off('https://dash.example.test')).toBe('https://dash.example.test');
    expect(off('https://alt.example.test:8443')).toBe('https://alt.example.test:8443');
    expect(off('https://app.dash.example.test')).toBeNull();
    expect(off('https://elsewhere.example')).toBeNull();
    expect(off('null')).toBeNull();
    expect(off(null)).toBeNull();
  });
});

describe('over the router', () => {
  const prevUseAuth = featureFlags.useAuth;
  beforeAll(async () => {
    await setupTestServer();
  });
  afterEach(() => {
    featureFlags.useAuth = prevUseAuth;
  });
  afterAll(async () => {
    await teardownTestServer();
  });

  test('/docs/migration escapes the from and to values', async () => {
    const from = encodeURIComponent('<script>alert(1)</script>');
    const to = encodeURIComponent('"><img src=x onerror=alert(1)>');
    const res = await fetch(`${TEST_BASE_URL}/docs/migration?from=${from}&to=${to}`);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<img');
    expect(html).toContain(
      'Migrating from &lt;script&gt;alert(1)&lt;/script&gt; to &quot;&gt;&lt;img src=x onerror=alert(1)&gt;',
    );
  });

  test('/docs/migration keeps its defaults', async () => {
    const html = await (await fetch(`${TEST_BASE_URL}/docs/migration`)).text();
    expect(html).toContain('Migrating from unknown to latest');
  });

  test('/api/me answers the authenticated principal, not one built from x-user-* headers', async () => {
    const headers = { 'x-user-id': 'someone', 'x-user-email': 'someone@example.test', 'x-user-name': 'Someone' };
    for (const path of [API.me, AUTH_API.me]) {
      const res = await fetch(`${TEST_BASE_URL}${path}`, { headers });
      expect(res.status).toBe(200);
      const me = (await res.json()) as { id: string; type: string; capabilities: string[] };
      // Auth is off in the test environment: the wildcard system principal.
      expect(me.type).toBe('system');
      expect(me.capabilities).toContain('*');
      expect(me.id).not.toBe('someone');
      expect(JSON.stringify(me)).not.toContain('someone@example.test');
    }
  });

  test('/api/me needs a credential with auth on', async () => {
    featureFlags.useAuth = true;
    const res = await fetch(`${TEST_BASE_URL}${API.me}`, { headers: { 'x-user-id': 'someone' } });
    expect(res.status).toBe(401);
  });

  test('CORS is * with auth on, and names the dashboard only with auth off', async () => {
    const origin = 'https://elsewhere.example';
    featureFlags.useAuth = true;
    const on = await fetch(`${TEST_BASE_URL}${API.health}`, { method: 'OPTIONS', headers: { origin } });
    expect(on.headers.get('access-control-allow-origin')).toBe('*');

    featureFlags.useAuth = false;
    const off = await fetch(`${TEST_BASE_URL}${API.health}`, { method: 'OPTIONS', headers: { origin } });
    expect(off.status).toBe(204);
    expect(off.headers.get('access-control-allow-origin')).toBeNull();
    expect(off.headers.get('vary')).toContain('Origin');

    const own = new URL(TEST_BASE_URL).origin;
    const same = await fetch(`${TEST_BASE_URL}${API.health}`, { headers: { origin: own } });
    expect(same.headers.get('access-control-allow-origin')).toBe(own);
  });
});
