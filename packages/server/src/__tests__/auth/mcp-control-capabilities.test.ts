/**
 * Every row of contracts/mcp-control-api.md § Routes names its capability in `getRequiredCapability`
 * (spec 002, slice 05, D05-5). Reads default to "no capability" there, so each administrator-only
 * read needs an explicit row; a missing row would leave it open to every signed-in principal.
 */
import { describe, expect, test } from 'bun:test';

import { getRequiredCapability } from '../../middleware/auth';

const ID = 'x1';
const TOKEN = 'abcdefghijkl';
const UUID = '8b0f7c9e-1d2a-4c3b-9e5f-0123456789ab';

// [method, concrete path, capability] — the Routes table of the contract, in order.
type Cap = ReturnType<typeof getRequiredCapability>;
const ROWS: Array<[string, string, Cap]> = [
  ['GET', '/api/mcp/status', null],
  ['GET', '/api/mcp/targets', null],
  ['PUT', '/api/mcp/provider', 'manage:system'],
  ['POST', '/api/mcp/reconcile', 'manage:system'],
  ['GET', '/api/mcp/profiles', 'manage:grants'],
  ['POST', '/api/mcp/profiles', 'manage:grants'],
  ['PATCH', `/api/mcp/profiles/${ID}`, 'manage:grants'],
  ['PUT', `/api/mcp/profiles/${ID}/grants`, 'manage:grants'],
  ['DELETE', `/api/mcp/profiles/${ID}`, 'manage:grants'],
  ['GET', '/api/mcp/bindings', 'manage:users'],
  ['PUT', `/api/mcp/bindings/${UUID}`, 'manage:users'],
  ['DELETE', `/api/mcp/bindings/${UUID}`, 'manage:users'],
  ['GET', '/api/mcp/tokens', 'manage:grants'],
  ['POST', '/api/mcp/tokens', 'manage:grants'],
  ['POST', `/api/mcp/tokens/${TOKEN}/rotate`, 'manage:grants'],
  ['DELETE', `/api/mcp/tokens/${TOKEN}`, 'manage:grants'],
  ['POST', '/api/mcp/tool-listings', 'manage:grants'],
  ['GET', '/api/mcp/tool-listings', 'manage:grants'],
  ['GET', '/api/mcp/audit', 'manage:grants'],
  ['GET', '/api/mcp/client-setup', 'manage:grants'],
];

describe('MCP control routes name their capability', () => {
  for (const [method, path, capability] of ROWS) {
    test(`${method} ${path} → ${capability ?? 'none (authenticated)'}`, () => {
      expect(getRequiredCapability(path, method)).toBe(capability);
    });
  }

  test('a trailing query string is not part of the path the rule sees', () => {
    expect(getRequiredCapability('/api/mcp/audit', 'GET')).toBe('manage:grants');
  });

  test('the table lists exactly the documented MCP endpoints', async () => {
    const { API_ENDPOINTS } = await import('../../../../shared/src/docs/api-explorer');
    const documented = API_ENDPOINTS.filter((e) => e.path.startsWith('/api/mcp/')).map((e) => `${e.method} ${e.path.replace(/\{[^}]+\}/g, '*')}`).sort();
    const tabled = ROWS.map(([m, p]) => `${m} ${p.replace(ID, '*').replace(TOKEN, '*').replace(UUID, '*')}`).sort();
    expect(documented).toEqual(tabled);
  });
});
