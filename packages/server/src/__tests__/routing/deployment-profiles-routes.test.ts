/**
 * #702: the Compose-profile routes' authorization, origin posture and wiring.
 * (Service behaviour is covered in deployments/profile-change.test.ts.)
 */
import { describe, test, expect, beforeAll, afterAll } from 'bun:test';

import { API, CAPABILITIES } from '@hola/shared';
import { setupTestServer, teardownTestServer, TEST_BASE_URL } from '../utils/server';
import { SESSION_COOKIE, getRequiredCapability } from '../../middleware/auth';
import { READONLY_CAPABILITIES } from '../../services/auth/oidc-provider';

const PATH = API.deployments.profiles('dep-1');

describe('capabilities', () => {
  test('the change needs write:deployments; the read names no capability', () => {
    expect(PATH).toBe('/api/deployments/dep-1/profiles');
    expect(getRequiredCapability(PATH, 'PUT')).toBe('write:deployments');
    expect(getRequiredCapability(PATH, 'GET')).toBeNull();
  });

  test('a read-only principal cannot change profiles', () => {
    expect(READONLY_CAPABILITIES).not.toContain(CAPABILITIES.WRITE_DEPLOYMENTS);
  });
});

describe('routes', () => {
  beforeAll(async () => { await setupTestServer(); });
  afterAll(async () => { await teardownTestServer(); });

  test('a cookie-authenticated cross-origin PUT is refused before the handler', async () => {
    const res = await fetch(`${TEST_BASE_URL}${PATH}`, {
      method: 'PUT',
      headers: {
        'content-type': 'text/plain',
        origin: 'https://evil.hola.example.com',
        'sec-fetch-site': 'same-site',
        cookie: `${SESSION_COOKIE}=dummy-admin-key`,
      },
      body: JSON.stringify({ profiles: [] }),
    });
    expect(res.status).toBe(403);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('CROSS_ORIGIN_MUTATION');
  });

  test.each(['GET', 'PUT'])('%s reaches the deployment service (404 for an unknown deployment)', async (method) => {
    const res = await fetch(`${TEST_BASE_URL}/api/deployments/no-such-deployment/profiles`, {
      method,
      headers: { 'content-type': 'application/json' },
      body: method === 'PUT' ? JSON.stringify({ profiles: [] }) : undefined,
    });
    expect(res.status).toBe(404);
  });
});
