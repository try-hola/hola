/**
 * Spec 024 owner decision 3: the known-exploited override (`allowExploited`) is
 * for the server's operator only (`manage:system`). Any other principal is
 * refused with 403 whenever the field is sent, before the deployment service is
 * reached, so the answer never depends on what the draft holds. The server, not
 * the client, names who confirmed.
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { setupTestServer, teardownTestServer, TEST_BASE_URL } from '../utils/server';
import { route } from '../../server';
import { getServices } from '../../services/simple-factory';
import type { Principal } from '../../services/auth/auth-service';

const ADMIN: Principal = {
  id: 'admin',
  type: 'user',
  name: 'Administrator',
  roles: ['admin'],
  capabilities: ['*'],
  metadata: { provider: 'admin-key' },
};
const OPERATOR: Principal = {
  id: 'op',
  type: 'user',
  name: 'Operator',
  roles: ['user'],
  capabilities: ['read:deployments', 'write:deployments', 'manage:grants'],
};

function withPrincipal(req: Request, principal: Principal): Request {
  (req as Request & { authContext?: unknown }).authContext = { isAuthenticated: true, principal };
  return req;
}

describe('allowExploited needs manage:system', () => {
  const originals: Array<[Record<string, unknown>, string, unknown]> = [];
  const stub = (obj: unknown, key: string, value: unknown) => {
    const o = obj as Record<string, unknown>;
    originals.push([o, key, o[key]]);
    o[key] = value;
  };
  let reached: Array<Record<string, unknown>> = [];

  beforeAll(async () => {
    await setupTestServer();
  });
  afterEach(() => {
    for (const [o, k, v] of originals.splice(0).reverse()) o[k] = v;
    reached = [];
  });
  afterAll(async () => {
    await teardownTestServer();
  });

  const post = async (path: string, body: unknown, principal: Principal) => {
    const req = withPrincipal(
      new Request(`${TEST_BASE_URL}${path}`, {
        method: 'POST',
        body: JSON.stringify(body),
        headers: { 'content-type': 'application/json' },
      }),
      principal,
    );
    return route(new URL(req.url), req);
  };

  function stubDeployments() {
    const d = getServices().deployments;
    stub(d, 'createFromDraft', async (request: Record<string, unknown>) => {
      reached.push(request);
      return { deploymentId: 'd1', releaseId: 'r1' };
    });
    stub(d, 'getDeployment', async () => {
      reached.push({ getDeployment: true });
      throw new Error('stop here');
    });
  }

  test('install: any other principal is refused with 403, before the service', async () => {
    stubDeployments();
    const res = await post('/api/deployments', { draftId: 'x', allowExploited: true }, OPERATOR);
    expect(res.status).toBe(403);
    expect(((await res.json()) as { error: { message: string } }).error.message).toContain('manage:system');
    expect(reached).toEqual([]);
  });

  test('upgrade: any other principal is refused with 403, before the service', async () => {
    stubDeployments();
    expect((await post('/api/deployments/d1/promote', { allowExploited: true }, OPERATOR)).status).toBe(403);
    expect(reached).toEqual([]);
  });

  test('the confirmation alone needs no capability, and the server names the actor', async () => {
    stubDeployments();
    const res = await post(
      '/api/deployments',
      { draftId: 'x', allowSuperseded: true, supersessionActor: 'someone-else' },
      OPERATOR,
    );
    expect(res.status).toBe(200);
    expect(reached[0]).toMatchObject({ allowSuperseded: true, supersessionActor: 'Operator' });
  });

  test('the operator gets through', async () => {
    stubDeployments();
    expect((await post('/api/deployments', { draftId: 'x', allowExploited: true }, ADMIN)).status).toBe(200);
    expect(reached[0]).toMatchObject({ allowExploited: true });
  });

  test('the flags must be booleans', async () => {
    stubDeployments();
    expect((await post('/api/deployments', { draftId: 'x', allowSuperseded: 'yes' }, ADMIN)).status).toBe(400);
    expect((await post('/api/deployments', { draftId: 'x', allowExploited: 'yes' }, ADMIN)).status).toBe(400);
    expect(reached).toEqual([]);
  });
});
