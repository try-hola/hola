/**
 * A malformed percent-encoding in a path segment (#667, spec 012 review; the
 * remaining routes in #670): `decodeURIComponent` threw a URIError, which the
 * server answered as a 500. It is the request's fault, so it is a 400 that says
 * what was malformed. Every route that decodes a path segment has a row here.
 */

import { describe, test, expect, beforeAll, afterAll } from 'bun:test';

import { setupTestServer, teardownTestServer, TEST_BASE_URL } from '../utils/server';
import { featureFlags } from '../../config/features';
import { handleRequest, route } from '../../server';
import type { Principal } from '../../services/auth/auth-service';

const BAD = '%E0%A4%A';

type ErrorBody = { error: { code: string; message: string; details?: { code?: string } } };

async function expectMalformed(res: Response, what: string): Promise<void> {
  expect(res.status).toBe(400);
  const body = (await res.json()) as ErrorBody;
  expect(body.error.code).toBe('VALIDATION_ERROR');
  expect(body.error.message).toContain(`Malformed ${what}`);
  expect(body.error.details?.code).toBe('MALFORMED_PATH_SEGMENT');
}

/**
 * The broker routes resolve the calling deployment before the id, so they need
 * the contract principal the auth middleware would have attached; driven
 * through `route()` for the reason given in `contract-broker-routes.test.ts`.
 */
function contractRequest(path: string, body: unknown): Request {
  const principal: Principal = {
    id: 'contract:backrest-1a2b3c4d',
    type: 'service',
    name: 'Contract provider',
    roles: [],
    capabilities: ['contract:restore'],
    metadata: { deploymentId: 'backrest-1a2b3c4d', contracts: ['restore@1'] },
  };
  const req = new Request(`${TEST_BASE_URL}${path}`, {
    method: 'POST',
    body: JSON.stringify(body),
    headers: { 'content-type': 'application/json' },
  });
  (req as Request & { authContext?: { isAuthenticated: boolean; principal: Principal } }).authContext = {
    isAuthenticated: true,
    principal,
  };
  return req;
}

const prevUseAuth = featureFlags.useAuth;

describe('malformed path segments', () => {
  beforeAll(async () => {
    await setupTestServer();
    featureFlags.useAuth = false;
  });
  afterAll(async () => {
    featureFlags.useAuth = prevUseAuth;
    await teardownTestServer();
  });

  const del = (path: string) => handleRequest(new Request(`${TEST_BASE_URL}${path}`, { method: 'DELETE' }));

  for (const [what, path] of [
    ['session id', '/api/auth/sessions/%E0%A4%A'],
    ['grant id', '/api/deployments/x1/grants/privileged%3Arunner%'],
  ] as const) {
    test(`a malformed ${what} is a 400, not a 500`, async () => {
      const res = await del(path);
      expect(res.status).toBe(400);
      const body = (await res.json()) as { error: { code: string; message: string; details?: { code?: string } } };
      expect(body.error.message).toContain(`Malformed ${what}`);
      expect(body.error.details?.code).toBe('MALFORMED_PATH_SEGMENT');
    });
  }

  for (const [what, method, path] of [
    ['app id', 'GET', `/api/catalog/apps/${BAD}`],
    ['app id', 'GET', `/api/catalog/apps/${BAD}/versions`],
    ['app id', 'GET', `/api/catalog/apps/${BAD}/versions/1.0.0`],
    ['version', 'GET', `/api/catalog/apps/whoami/versions/${BAD}`],
    ['app id', 'GET', `/api/apps/${BAD}/restore-candidates`],
    ['credential id', 'DELETE', `/api/registry-credentials/${BAD}`],
    ['catalog source id', 'PATCH', `/api/catalog-sources/${BAD}`],
    ['catalog source id', 'PUT', `/api/catalog-sources/${BAD}`],
    ['catalog source id', 'DELETE', `/api/catalog-sources/${BAD}`],
  ] as const) {
    test(`${method} ${path.replace(BAD, ':bad')}: a malformed ${what} is a 400, not a 500`, async () => {
      const res = await handleRequest(
        new Request(`${TEST_BASE_URL}${path}`, {
          method,
          ...(method === 'PATCH' || method === 'PUT'
            ? { body: '{}', headers: { 'content-type': 'application/json' } }
            : {}),
        }),
      );
      await expectMalformed(res, what);
    });
  }

  for (const [path, body] of [
    [`/api/contracts/restore/requests/${BAD}/claim`, {}],
    [`/api/contracts/restore/requests/${BAD}/complete`, { outcome: 'completed' }],
  ] as const) {
    test(`POST ${path.replace(BAD, ':bad')}: a malformed restore request id is a 400, not a 500`, async () => {
      const req = contractRequest(path, body);
      await expectMalformed(await route(new URL(req.url), req), 'restore request id');
    });
  }

  test('a well-formed but unknown session id is still a 404', async () => {
    expect((await del('/api/auth/sessions/no-such-session')).status).toBe(404);
  });
});
