/**
 * Request body limits (#889): a server-wide cap on `Bun.serve`, a smaller
 * per-route limit enforced from `Content-Length` before the body is read, and
 * the login throttle consulted before the login body is parsed.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test';

import { AUTH_API } from '@hola/shared';
import {
  DEFAULT_BODY_LIMIT_BYTES,
  MAX_REQUEST_BODY_BYTES,
  refuseOversizedBody,
  requestBodyLimit,
} from '../../middleware/body-limit';
import { featureFlags } from '../../config/features';
import { handleRequest, route } from '../../server';
import { ClientAddressResolver, TrustedProxies, recordPeerAddress } from '../../services/auth/client-address';
import { getServices } from '../../services/simple-factory';
import { setupTestServer, teardownTestServer } from '../utils/server';

const MIB = 1024 * 1024;

describe('requestBodyLimit', () => {
  test('every route gets the default limit', () => {
    expect(requestBodyLimit('PATCH', '/api/settings')).toBe(DEFAULT_BODY_LIMIT_BYTES);
    expect(requestBodyLimit('POST', '/api/auth/login')).toBe(DEFAULT_BODY_LIMIT_BYTES);
    expect(requestBodyLimit('POST', '/api/drafts')).toBe(DEFAULT_BODY_LIMIT_BYTES);
    expect(requestBodyLimit('POST', '/no/such/route')).toBe(DEFAULT_BODY_LIMIT_BYTES);
  });

  test('draft uploads and the restore index get the server-wide cap', () => {
    expect(requestBodyLimit('POST', '/api/drafts/d1/uploads')).toBe(MAX_REQUEST_BODY_BYTES);
    expect(requestBodyLimit('POST', '/api/contracts/restore/index')).toBe(MAX_REQUEST_BODY_BYTES);
    // Only for the method that carries the body.
    expect(requestBodyLimit('PUT', '/api/drafts/d1/uploads')).toBe(DEFAULT_BODY_LIMIT_BYTES);
  });

  test('server.ts passes the cap to Bun.serve', async () => {
    const source = await Bun.file(new URL('../../server.ts', import.meta.url)).text();
    expect(source).toContain('maxRequestBodySize: MAX_REQUEST_BODY_BYTES,');
  });

  test('the cap is larger than the largest legitimate body', () => {
    // A restore index at its bounds: 5000 entries with a 1024-byte location.
    const entry = {
      captureId: 'c'.repeat(128),
      takenAt: new Date(0).toISOString(),
      sizeBytes: Number.MAX_SAFE_INTEGER,
      location: 'l'.repeat(1024),
      identity: { app: 'some-app', version: '1.2.3', deploymentId: 'some-app-0123abcd' },
    };
    const index = JSON.stringify({ entries: Array.from({ length: 5000 }, () => entry) });
    expect(index.length).toBeLessThan(MAX_REQUEST_BODY_BYTES);
  });
});

describe('refuseOversizedBody', () => {
  const at = (path: string, length: number | null, method = 'POST') =>
    refuseOversizedBody(
      new Request(`http://localhost${path}`, {
        method,
        headers: length === null ? {} : { 'content-length': String(length) },
      }),
      path,
    );

  test('refuses a declared body over the route limit with 413', async () => {
    const res = at('/api/settings', DEFAULT_BODY_LIMIT_BYTES + 1, 'PATCH');
    expect(res?.status).toBe(413);
    expect(((await res!.json()) as { error: { code: string } }).error.code).toBe('PAYLOAD_TOO_LARGE');
  });

  test('allows a body at the limit, and a body with no declared length', () => {
    expect(at('/api/settings', DEFAULT_BODY_LIMIT_BYTES, 'PATCH')).toBeNull();
    expect(at('/api/drafts/d1/uploads', 8 * MIB)).toBeNull();
    expect(at('/api/settings', null, 'PATCH')).toBeNull();
  });
});

describe('over HTTP', () => {
  let server: ReturnType<typeof Bun.serve>;
  let base: string;

  beforeAll(async () => {
    await setupTestServer();
    // The same options server.ts passes, on a free port.
    server = Bun.serve({ port: 0, maxRequestBodySize: MAX_REQUEST_BODY_BYTES, fetch: (req) => handleRequest(req) });
    base = `http://127.0.0.1:${server.port}`;
  });
  afterAll(async () => {
    server.stop(true);
    await teardownTestServer();
  });

  test('a JSON route refuses a 2 MiB body with 413', async () => {
    const res = await Bun.fetch(`${base}/api/settings`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ padding: 'x'.repeat(2 * MIB) }),
    });
    expect(res.status).toBe(413);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('PAYLOAD_TOO_LARGE');
  });

  test('Bun refuses a body over the server-wide cap with 413, even on an upload route', async () => {
    const res = await Bun.fetch(`${base}/api/drafts/no-such-draft/uploads`, {
      method: 'POST',
      headers: { 'content-type': 'application/octet-stream' },
      body: new Uint8Array(MAX_REQUEST_BODY_BYTES + 1),
    });
    expect(res.status).toBe(413);
  });

  test('an upload route accepts a body over the JSON limit', async () => {
    const res = await Bun.fetch(`${base}/api/drafts/no-such-draft/uploads`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'big.txt', content: Buffer.alloc(2 * MIB).toString('base64') }),
    });
    // Past the size checks: refused for the missing draft, not for its size.
    expect(res.status).not.toBe(413);
  });
});

describe('login', () => {
  const prevUseAuth = featureFlags.useAuth;
  const WEB = '172.18.0.5';
  const TRAEFIK = '172.18.0.2';
  const services = getServices() as unknown as Record<string, unknown>;
  const auth = getServices().auth as unknown as Record<string, unknown>;
  const saved = { clientAddresses: services.clientAddresses, authenticate: auth.authenticate };

  beforeEach(() => {
    featureFlags.useAuth = true;
    services.clientAddresses = new ClientAddressResolver(new TrustedProxies([WEB, TRAEFIK]));
    auth.authenticate = async () => ({ success: false, error: 'nope' });
  });
  afterEach(() => {
    featureFlags.useAuth = prevUseAuth;
    services.clientAddresses = saved.clientAddresses;
    auth.authenticate = saved.authenticate;
  });

  const loginRequest = (body: string, ip: string) => {
    const req = new Request(`http://localhost:3001${AUTH_API.login}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-forwarded-for': `${ip}, ${TRAEFIK}` },
      body,
    });
    recordPeerAddress(req, WEB);
    return req;
  };

  test('a throttled client is refused before its body is read', async () => {
    const ip = '198.51.100.41';
    for (let i = 0; i < 10; i++) {
      const res = await route(new URL(`http://localhost:3001${AUTH_API.login}`), loginRequest('{"key":"guess"}', ip));
      expect(res.status).toBe(401);
    }
    // Not JSON: were the body parsed first, this would be a 400.
    const req = loginRequest('this is not json', ip);
    const res = await route(new URL(req.url), req);
    expect(res.status).toBe(429);
    expect(req.bodyUsed).toBe(false);
  });

  test('a client that is not throttled still gets its body checked', async () => {
    const req = loginRequest('this is not json', '198.51.100.42');
    const res = await route(new URL(req.url), req);
    expect(res.status).toBe(400);
  });
});
