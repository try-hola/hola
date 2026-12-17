/** `coerceManifestMcp` and `declaredMcpEndpoints` (spec 002, slice 02): one warning per drop, fail-open. */
import { describe, test, expect } from 'bun:test';

import type { AppEnvVar } from '@hola/shared';

import { coerceManifestMcp, declaredMcpEndpoints } from '../../services/core/manifest-mcp';

const env: AppEnvVar[] = [
  { key: 'APP_MCP_TOKEN', value: '', isSecret: true } as AppEnvVar,
  { key: 'APP_BANK', value: 'default', isSecret: false } as AppEnvVar,
];
const ep = (over: Record<string, unknown> = {}) => ({ id: 'a', transport: 'streamable-http', service: 'api', port: 3000, path: '/mcp/', auth: { mode: 'none' }, ...over });

function run(raw: unknown) {
  const warnings: string[] = [];
  const logger = { warn: (m: string) => warnings.push(m), info() {}, error() {}, debug() {}, child() { return logger; } } as never;
  return { result: coerceManifestMcp(raw, env, logger, { appId: 'x', version: '1.0.0' }), warnings };
}

describe('coerceManifestMcp', () => {
  test('absent is undefined with no warning', () => {
    expect(run(undefined)).toEqual({ result: undefined, warnings: [] });
  });

  test('a valid block is returned in order, unwarned', () => {
    const { result, warnings } = run([ep(), ep({ id: 'b', auth: { mode: 'bearer', secretEnv: 'APP_MCP_TOKEN' } })]);
    expect(result?.map((e) => e.id)).toEqual(['a', 'b']);
    expect(warnings).toEqual([]);
  });

  const drops: Array<[string, unknown]> = [
    ['a singular object', ep()],
    ['a string', 'x'],
    ['an unknown key', [ep({ url: 'http://x/' })]],
    ['a bad id', [ep({ id: 'Bad Id' })]],
    ['a bad transport', [ep({ transport: 'sse' })]],
    ['a bad service', [ep({ service: 'a.b' })]],
    ['a bad port', [ep({ port: 0 })]],
    ['a traversal path', [ep({ path: '/a/../b' })]],
    ['a placeholder with no param', [ep({ path: '/m/{bank}/' })]],
    ['a param with no placeholder', [ep({ params: { bank: { env: 'APP_BANK' } } })]],
    ['a secretEnv naming a non-secret entry', [ep({ auth: { mode: 'bearer', secretEnv: 'APP_BANK' } })]],
    ['a secretEnv naming nothing', [ep({ auth: { mode: 'bearer', secretEnv: 'NOPE' } })]],
    ['a param naming a secret entry', [ep({ path: '/m/{bank}/', params: { bank: { env: 'APP_MCP_TOKEN' } } })]],
    ['more than eight entries', Array.from({ length: 9 }, (_, i) => ep({ id: `e${i}` }))],
  ];
  for (const [name, raw] of drops) {
    test(`drops ${name} with exactly one warning`, () => {
      const { result, warnings } = run(raw);
      expect(result).toBeUndefined();
      expect(warnings).toHaveLength(1);
    });
  }

  test('a duplicate id keeps the first and warns once; a bad entry does not take its siblings down', () => {
    const { result, warnings } = run([ep(), ep({ port: 4000 }), ep({ id: 'c', port: 0 }), ep({ id: 'd' })]);
    expect(result?.map((e) => [e.id, e.port])).toEqual([['a', 3000], ['d', 3000]]);
    expect(warnings).toHaveLength(2);
  });

  test('the warnings never carry a secret value or the whole entry', () => {
    const { warnings } = run([ep({ auth: { mode: 'bearer', secretEnv: 'APP_BANK' }, path: '/s3cr3t-looking/' })]);
    for (const w of warnings) expect(w).not.toContain('s3cr3t');
  });
});

describe('declaredMcpEndpoints', () => {
  test('needs both halves: accepts mcp@1 and a block', () => {
    expect(declaredMcpEndpoints({ accepts: ['mcp@1'], mcp: [ep()] }).map((e) => e.id)).toEqual(['a']);
    expect(declaredMcpEndpoints({ mcp: [ep()] })).toEqual([]);
    expect(declaredMcpEndpoints({ accepts: ['backup@1'], mcp: [ep()] })).toEqual([]);
    expect(declaredMcpEndpoints({ accepts: ['mcp@1'] })).toEqual([]);
    expect(declaredMcpEndpoints({ accepts: ['mcp@1'], mcp: ep() })).toEqual([]);
  });
});
