/**
 * `/api/openapi.json` lists every MCP control route with the capability it needs (spec 002, slice 05, T598),
 * and that capability is the one `getRequiredCapability` enforces: the document cannot drift from the guard.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';

import { getRequiredCapability } from '../../middleware/auth';
import { setupTestServer, teardownTestServer, TEST_BASE_URL } from '../utils/server';

const ID = 'x1';
const TOKEN = 'abcdefghijkl';
const UUID = '8b0f7c9e-1d2a-4c3b-9e5f-0123456789ab';

// [method, OpenAPI path template, concrete path] for every MCP control route.
const ROUTES: Array<[string, string, string]> = [
  ['GET', '/api/mcp/status', '/api/mcp/status'],
  ['GET', '/api/mcp/targets', '/api/mcp/targets'],
  ['PUT', '/api/mcp/provider', '/api/mcp/provider'],
  ['POST', '/api/mcp/reconcile', '/api/mcp/reconcile'],
  ['GET', '/api/mcp/profiles', '/api/mcp/profiles'],
  ['POST', '/api/mcp/profiles', '/api/mcp/profiles'],
  ['PATCH', '/api/mcp/profiles/{id}', `/api/mcp/profiles/${ID}`],
  ['PUT', '/api/mcp/profiles/{id}/grants', `/api/mcp/profiles/${ID}/grants`],
  ['DELETE', '/api/mcp/profiles/{id}', `/api/mcp/profiles/${ID}`],
  ['GET', '/api/mcp/bindings', '/api/mcp/bindings'],
  ['PUT', '/api/mcp/bindings/{userUuid}', `/api/mcp/bindings/${UUID}`],
  ['DELETE', '/api/mcp/bindings/{userUuid}', `/api/mcp/bindings/${UUID}`],
  ['GET', '/api/mcp/tokens', '/api/mcp/tokens'],
  ['POST', '/api/mcp/tokens', '/api/mcp/tokens'],
  ['POST', '/api/mcp/tokens/{id}/rotate', `/api/mcp/tokens/${TOKEN}/rotate`],
  ['DELETE', '/api/mcp/tokens/{id}', `/api/mcp/tokens/${TOKEN}`],
  ['POST', '/api/mcp/tool-listings', '/api/mcp/tool-listings'],
  ['GET', '/api/mcp/tool-listings', '/api/mcp/tool-listings'],
  ['GET', '/api/mcp/audit', '/api/mcp/audit'],
  ['GET', '/api/mcp/client-setup', '/api/mcp/client-setup'],
];

let spec: { paths: Record<string, Record<string, Record<string, unknown>>> };
beforeAll(async () => {
  await setupTestServer();
  const res = await fetch(`${TEST_BASE_URL}/api/openapi.json`);
  expect(res.status).toBe(200);
  spec = await res.json();
});
afterAll(async () => {
  await teardownTestServer();
});

describe('/api/openapi.json and the MCP control routes', () => {
  for (const [method, template, concrete] of ROUTES) {
    test(`${method} ${template} is listed with the capability the guard enforces`, () => {
      const operation = spec.paths[template]?.[method.toLowerCase()];
      expect(operation, `${method} ${template} is missing from the document`).toBeDefined();
      expect(operation!['x-hola-capability']).toBe(getRequiredCapability(concrete, method) ?? 'authenticated');
    });
  }

  test('the document lists no MCP route the guard does not know', () => {
    const listed = Object.entries(spec.paths)
      .filter(([path]) => path.startsWith('/api/mcp/'))
      .flatMap(([path, ops]) => Object.keys(ops).map((m) => `${m.toUpperCase()} ${path}`))
      .sort();
    expect(listed).toEqual(ROUTES.map(([m, t]) => `${m} ${t}`).sort());
  });
});
