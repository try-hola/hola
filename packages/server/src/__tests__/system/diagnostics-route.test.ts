/**
 * `GET /api/system/diagnostics` (spec 016, US3): admin-only, and the handler
 * returns the diagnostics service's report as-is (a failing probe is a check,
 * not an HTTP error).
 */
import { describe, test, expect, beforeAll, afterAll } from 'bun:test';
import { API, CAPABILITIES, type DiagnosticsReport } from '@hola/shared';
import { authorizeRequest, getRequiredCapability, principalHasCapability } from '../../middleware/auth';
import { setupTestServer, teardownTestServer, TEST_BASE_URL } from '../utils/server';
import { route } from '../../server';
import type { Principal } from '../../services/auth/auth-service';

const VIEWER: Principal = { id: 'v', type: 'user', name: 'Viewer', roles: ['viewer'], capabilities: [CAPABILITIES.READ_DEPLOYMENTS] };
const ADMIN: Principal = { id: 'a', type: 'user', name: 'Admin', roles: ['admin'], capabilities: ['*'] };

describe('GET /api/system/diagnostics', () => {
  beforeAll(async () => { await setupTestServer(); });
  afterAll(async () => { await teardownTestServer(); });

  test('requires manage:system', () => {
    expect(getRequiredCapability(API.system.diagnostics, 'GET')).toBe('manage:system');
    expect(authorizeRequest(VIEWER, 'manage:system', principalHasCapability)).toBe('missing-capability');
    expect(authorizeRequest(ADMIN, 'manage:system', principalHasCapability)).toBe('allow');
  });

  test('returns a report (the test environment wires the mock: all unknown)', async () => {
    const req = new Request(`${TEST_BASE_URL}${API.system.diagnostics}`);
    (req as Request & { authContext?: unknown }).authContext = { isAuthenticated: true, principal: ADMIN };
    const res = await route(new URL(req.url), req);
    expect(res.status).toBe(200);
    const body = (await res.json()) as DiagnosticsReport;
    expect(body.overall).toBe('unknown');
    expect(body.checks.length).toBeGreaterThan(0);
    expect(body.checks.every(c => c.status !== 'pass')).toBe(true);
  });
});
