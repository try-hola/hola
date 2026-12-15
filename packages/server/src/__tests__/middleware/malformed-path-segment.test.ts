/**
 * A malformed percent-encoding in a session or grant id (#667, spec 012
 * review): `decodeURIComponent` threw a URIError, which the server answered as
 * a 500. It is the request's fault, so it is a 400 that says what was malformed.
 */

import { describe, test, expect, beforeAll, afterAll } from 'bun:test';

import { setupTestServer, teardownTestServer, TEST_BASE_URL } from '../utils/server';
import { featureFlags } from '../../config/features';
import { handleRequest } from '../../server';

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

  test('a well-formed but unknown session id is still a 404', async () => {
    expect((await del('/api/auth/sessions/no-such-session')).status).toBe(404);
  });
});
