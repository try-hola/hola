/**
 * The plural `mcp` block's shared reader and grammar (spec 002, slice 02;
 * data-model.md `AppMcpEndpoint`). Pure @hola/shared helpers, exercised from
 * the server suite like the other shared tests.
 */
import { describe, test, expect } from 'bun:test';

import {
  MCP_CONTRACT_REF,
  MCP_ENV_KEY_PATTERN,
  MCP_ID_PATTERN,
  MCP_PARAM_NAME_PATTERN,
  MCP_PARAM_VALUE_PATTERN,
  MCP_PATH_PATTERN,
  MCP_SERVICE_PATTERN,
  checkMcpEndpoint,
  mcpEndpoints,
  mcpPathPlaceholders,
  parseContractRef,
} from '@hola/shared/contracts';

import type { AppMcpEndpoint } from '@hola/shared';

const valid: AppMcpEndpoint = {
  id: 'default',
  transport: 'streamable-http' as const,
  service: 'api',
  port: 3000,
  path: '/mcp/',
  auth: { mode: 'none' },
};

function withField(field: string, value: unknown): unknown {
  return { ...valid, [field]: value };
}

describe('mcp@1 contract entry', () => {
  test('is a provisioned, platform-provided, declared contract with an `mcp` block and no grant', () => {
    expect(MCP_CONTRACT_REF).toBe('mcp@1');
    const def = parseContractRef(MCP_CONTRACT_REF);
    expect(def).toMatchObject({
      id: 'mcp',
      version: 1,
      shape: 'provisioned',
      providerKind: 'platform',
      participation: 'declared',
      acceptorBlock: 'mcp',
    });
    expect(def?.providerGrant).toBeUndefined();
  });

  test('mcp@2 is unknown', () => {
    expect(parseContractRef('mcp@2')).toBeUndefined();
  });
});

describe('mcpEndpoints()', () => {
  test('keeps a well-formed entry unchanged', () => {
    expect(mcpEndpoints([valid])).toEqual([valid]);
  });

  test('a singular object yields none (D02-1)', () => {
    expect(mcpEndpoints(valid)).toEqual([]);
  });

  test.each([undefined, null, 'x', 3, true])('a non-array (%p) yields none', (v) => {
    expect(mcpEndpoints(v)).toEqual([]);
  });

  test('keeps declaration order and drops the later of two duplicate ids', () => {
    const out = mcpEndpoints([
      { ...valid, id: 'a', service: 'one' },
      { ...valid, id: 'b', service: 'two' },
      { ...valid, id: 'a', service: 'three' },
    ]);
    expect(out.map((e) => `${e.id}:${e.service}`)).toEqual(['a:one', 'b:two']);
  });

  test('drops a malformed entry and keeps its neighbours', () => {
    const out = mcpEndpoints([{ ...valid, id: 'a' }, { ...valid, id: 'B' }, 'junk', { ...valid, id: 'c' }]);
    expect(out.map((e) => e.id)).toEqual(['a', 'c']);
  });

  test('eight entries are accepted, nine reject the whole block', () => {
    const entry = (i: number) => ({ ...valid, id: `e${i}` });
    expect(mcpEndpoints(Array.from({ length: 8 }, (_, i) => entry(i)))).toHaveLength(8);
    expect(mcpEndpoints(Array.from({ length: 9 }, (_, i) => entry(i)))).toEqual([]);
  });

  test('an empty array yields none', () => {
    expect(mcpEndpoints([])).toEqual([]);
  });
});

describe('checkMcpEndpoint: each field of AppMcpEndpoint', () => {
  test.each([
    ['id', 'a'],
    ['id', 'a1b2c3d4e5f6g7h8'],
    ['service', 'api'],
    ['service', 'My_Service-2'],
    ['port', 1],
    ['port', 65535],
    ['transport', 'streamable-http'],
  ])('accepts %s = %p', (field, value) => {
    expect(checkMcpEndpoint(withField(field, value)).ok).toBe(true);
  });

  test.each([
    ['id', ''],
    ['id', 'Upper'],
    ['id', 'a-b'],
    ['id', 'a'.repeat(17)],
    ['id', 7],
    ['transport', 'sse'],
    ['transport', 'stdio'],
    ['transport', undefined],
    ['service', ''],
    ['service', 'has.dot'],
    ['service', '-lead'],
    ['service', 'a'.repeat(64)],
    ['service', '${SVC}'],
    ['service', 'hola-server'],
    ['service', 'hola-mcp-gateway'],
    ['service', 'svc-0123abcd'],
    ['service', 'ünï'],
    ['port', 0],
    ['port', 65536],
    ['port', 80.5],
    ['port', '80'],
    ['port', undefined],
    ['path', undefined],
    ['auth', undefined],
    ['auth', 'none'],
    ['auth', { mode: 'basic' }],
    ['auth', { mode: 'none', secretEnv: 'X' }],
    ['auth', { mode: 'bearer' }],
    ['auth', { mode: 'bearer', secretEnv: 'bad-key' }],
    ['auth', { mode: 'bearer', secretEnv: 'K', extra: 1 }],
  ])('rejects %s = %p', (field, value) => {
    expect(checkMcpEndpoint(withField(field, value)).ok).toBe(false);
  });

  test('rejects an unknown key at the top level (URL, host, headers, ...)', () => {
    for (const key of ['url', 'host', 'network', 'alias', 'headers', 'policy', 'command', 'oauth']) {
      expect(checkMcpEndpoint({ ...valid, [key]: 'x' }).ok).toBe(false);
    }
  });

  test('rejects non-objects', () => {
    for (const v of [null, undefined, 'x', 1, [], [valid]]) expect(checkMcpEndpoint(v).ok).toBe(false);
  });

  test('accepts bearer auth and returns only the typed fields', () => {
    const r = checkMcpEndpoint({ ...valid, auth: { mode: 'bearer', secretEnv: 'APP_MCP_TOKEN' } });
    expect(r).toEqual({ ok: true, endpoint: { ...valid, auth: { mode: 'bearer', secretEnv: 'APP_MCP_TOKEN' } } });
  });
});

describe('checkMcpEndpoint: the path attack corpus', () => {
  const bad = [
    '',
    'mcp',
    '/mcp//x',
    '//',
    '/mcp/..',
    '/..',
    '/.',
    '/mcp/./x',
    '/mcp/../x',
    '/%2e%2e/',
    '/%2E%2E',
    '/mcp%2Fx',
    '/mcp%2fx',
    '/a%00',
    '/%',
    '/a\\b',
    '\\',
    '/a:b',
    '/a@b',
    '/a?x=1',
    '/a#f',
    '/a b',
    '/a\tb',
    '/a\nb',
    '/a\u0000b',
    '/a\u007fb',
    '/ünï',
    '/a/é',
    'http://x/',
    '//host/path',
    '/.hidden',
    '/a/.b',
    '/' + 'a'.repeat(65),
  ];
  test.each(bad)('rejects %j', (path) => {
    expect(checkMcpEndpoint(withField('path', path)).ok).toBe(false);
  });

  test('rejects a path of 257 characters even when every segment is valid', () => {
    const segment = 'a'.repeat(63);
    const path = '/' + [segment, segment, segment, 'b'.repeat(256 - 1 - 63 * 3 - 3 + 1)].join('/');
    expect(path.length).toBeGreaterThan(256);
    expect(MCP_PATH_PATTERN.test(path)).toBe(true);
    expect(checkMcpEndpoint(withField('path', path)).ok).toBe(false);
  });

  test('accepts a path of exactly 256 characters', () => {
    const segment = 'a'.repeat(63);
    const rest = 256 - (1 + 63) * 3 - 1;
    const path = `/${segment}/${segment}/${segment}/${'b'.repeat(rest)}`;
    expect(path).toHaveLength(256);
    expect(checkMcpEndpoint(withField('path', path)).ok).toBe(true);
  });

  test.each(['/', '/mcp', '/mcp/', '/a/b/c', '/mcp-v1/_x/~y', '/v1.2/x', '/a.b'])('accepts %j', (path) => {
    expect(checkMcpEndpoint(withField('path', path)).ok).toBe(true);
  });
});

describe('checkMcpEndpoint: placeholders and params', () => {
  const bank = { bank: { env: 'APP_BANK' } };

  test('a placeholder bound by params is accepted', () => {
    const r = checkMcpEndpoint({ ...valid, path: '/mcp/{bank}/', params: bank });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.endpoint.params).toEqual(bank);
  });

  test('two placeholders are accepted, three are refused', () => {
    const two = { a: { env: 'A' }, b: { env: 'B' } };
    expect(checkMcpEndpoint({ ...valid, path: '/{a}/{b}', params: two }).ok).toBe(true);
    expect(checkMcpEndpoint({ ...valid, path: '/{a}/{b}/{c}', params: { ...two, c: { env: 'C' } } }).ok).toBe(false);
  });

  test('a placeholder with no params key, or a params key with no placeholder, is refused', () => {
    expect(checkMcpEndpoint({ ...valid, path: '/mcp/{bank}/' }).ok).toBe(false);
    expect(checkMcpEndpoint({ ...valid, path: '/mcp/', params: bank }).ok).toBe(false);
    expect(checkMcpEndpoint({ ...valid, path: '/mcp/{other}/', params: bank }).ok).toBe(false);
  });

  test('a placeholder is a whole segment only', () => {
    expect(checkMcpEndpoint({ ...valid, path: '/mcp/x{bank}/', params: bank }).ok).toBe(false);
    expect(checkMcpEndpoint({ ...valid, path: '/mcp/{bank}x/', params: bank }).ok).toBe(false);
    expect(checkMcpEndpoint({ ...valid, path: '/mcp/{Bank}/', params: { Bank: { env: 'X' } } }).ok).toBe(false);
  });

  test.each([
    [{ bank: { env: 'bad-key' } }],
    [{ bank: { env: '' } }],
    [{ bank: {} }],
    [{ bank: { env: 'A', extra: 1 } }],
    [{ 'Bad-Name': { env: 'A' } }],
    ['x'],
    [[]],
  ])('rejects malformed params %j', (params) => {
    expect(checkMcpEndpoint({ ...valid, path: '/mcp/{bank}/', params }).ok).toBe(false);
  });

  test('mcpPathPlaceholders lists names in order', () => {
    expect(mcpPathPlaceholders('/a/{x}/b/{y}')).toEqual(['x', 'y']);
    expect(mcpPathPlaceholders('/a/b')).toEqual([]);
  });
});

describe('exported patterns', () => {
  test('MCP_ID_PATTERN', () => {
    expect(MCP_ID_PATTERN.test('abc123')).toBe(true);
    expect(MCP_ID_PATTERN.test('Abc')).toBe(false);
    expect(MCP_ID_PATTERN.test('')).toBe(false);
  });
  test('MCP_SERVICE_PATTERN', () => {
    expect(MCP_SERVICE_PATTERN.test('api')).toBe(true);
    expect(MCP_SERVICE_PATTERN.test('a.b')).toBe(false);
  });
  test('MCP_PARAM_NAME_PATTERN', () => {
    expect(MCP_PARAM_NAME_PATTERN.test('bank')).toBe(true);
    expect(MCP_PARAM_NAME_PATTERN.test('1bank')).toBe(false);
    expect(MCP_PARAM_NAME_PATTERN.test('a'.repeat(17))).toBe(false);
  });
  test('MCP_PARAM_VALUE_PATTERN refuses everything that is not an unreserved path segment', () => {
    for (const ok of ['default', 'a.b', 'A-b_c~d', 'x'.repeat(64)]) expect(MCP_PARAM_VALUE_PATTERN.test(ok)).toBe(true);
    for (const bad of ['', '.', '..', '.x', 'a/b', 'a b', 'a%2e', 'a?b', 'a#b', 'a:b', 'x'.repeat(65), 'é', 'a\nb']) {
      expect(MCP_PARAM_VALUE_PATTERN.test(bad)).toBe(false);
    }
  });
  test('MCP_ENV_KEY_PATTERN', () => {
    expect(MCP_ENV_KEY_PATTERN.test('APP_MCP_TOKEN')).toBe(true);
    expect(MCP_ENV_KEY_PATTERN.test('_x')).toBe(true);
    expect(MCP_ENV_KEY_PATTERN.test('1X')).toBe(false);
    expect(MCP_ENV_KEY_PATTERN.test('A-B')).toBe(false);
    expect(MCP_ENV_KEY_PATTERN.test('A'.repeat(129))).toBe(false);
  });
});

/** CEL, YAML and shell metacharacters: none may survive the shared grammar (R15). */
const METACHARACTERS = ['"', "'", '\\', '(', ')', '&&', '||', '\n'];

describe('checkMcpEndpoint: metacharacters and host-shaped services (R15)', () => {
  test.each(METACHARACTERS)('%j is refused in an id, a service, a path, a param name and an env key', (meta) => {
    for (const [field, value] of [
      ['id', `a${meta}b`],
      ['service', `a${meta}b`],
      ['path', `/a${meta}b`],
      ['path', `/a/{b${meta}}`],
      ['params', { [`b${meta}`]: { env: 'K' } }],
      ['params', { b: { env: `K${meta}` } }],
      ['auth', { mode: 'bearer', secretEnv: `K${meta}` }],
    ] as const) {
      expect([field, value, checkMcpEndpoint(withField(field, value)).ok]).toEqual([field, value, false]);
    }
  });

  test.each(['10.0.0.1', '127.0.0.1', 'api.internal', 'api:3000', 'user@api', '//api', 'http://api', '[::1]'])(
    'a host-shaped service %j is refused',
    (service) => {
      expect(checkMcpEndpoint(withField('service', service)).ok).toBe(false);
    },
  );
});
