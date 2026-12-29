/**
 * The decision table of contracts/auth-adapter-extauthz.md, row by row, in order:
 * status, challenge, `error`, reason code, profile and principal.
 */
import { describe, test, expect } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { decide } from '../../mcp-auth/decide';
import { startAdapter } from '../../mcp-auth/main';
import { indexStore } from '../../mcp-auth/view';
import { serializeAdapterConfig, serializeAdapterStore } from '../../services/core/mcp/adapter-codec';
import {
  configDoc,
  fakeDeps,
  fakeToken,
  FAKE_JWT,
  NOW,
  RESOURCE_METADATA,
  SUB,
  sha256Hex,
  storeDoc,
  tokenRecord,
} from './fixtures';

const t = fakeToken();
const challenge = (error?: string): string =>
  `Bearer resource_metadata="${RESOURCE_METADATA}"${error ? `, error="${error}"` : ''}`;

describe('decide: the Origin rule (row 0, plan R15)', () => {
  const credentials: Array<[string, { authorization?: string; apiKey?: string }]> = [
    ['no credential', {}],
    ['a valid Hola token in x-api-key', { apiKey: t.token }],
    ['a valid Hola token as Bearer', { authorization: `Bearer ${t.token}` }],
    ['an unknown Hola token', { apiKey: fakeToken('c', 'T').token }],
    ['a malformed x-api-key', { apiKey: 'plainly-wrong' }],
    ['a Bearer JWT', { authorization: `Bearer ${FAKE_JWT}` }],
    ['both credential headers', { authorization: 'Bearer x', apiKey: 'y' }],
  ];

  test.each(credentials)('no Origin header: %s is decided by the credential rows as before', async (_name, input) => {
    const without = await decide(input, fakeDeps());
    expect(without.status).not.toBe(403);
    expect(without.reason).not.toBe('origin-refused');
  });

  test('no Origin header: a valid Hola token is still served (CLI and SDK clients send none)', async () => {
    expect(await decide({ apiKey: t.token }, fakeDeps())).toMatchObject({ status: 200, profile: 'dev' });
  });

  test.each([
    ['a foreign https origin', 'https://other.example.test'],
    ['an http origin', 'http://localhost:5173'],
    ['the opaque origin', 'null'],
    ['the opaque origin in upper case', 'NULL'],
    ['an origin with a trailing slash', 'https://other.example.test/'],
    ['an origin with a port', 'https://other.example.test:8443'],
    ['an origin in mixed case', 'HTTPS://Other.Example.Test'],
    ['an empty value', ''],
    ['whitespace only', '  '],
    ['two origins joined', 'https://a.example.test, https://b.example.test'],
  ])('%s → 403 forbidden origin-refused, with no challenge', async (_name, origin) => {
    const d = await decide({ apiKey: t.token, origin }, fakeDeps());
    expect(d).toEqual({ status: 403, reason: 'origin-refused', error: 'forbidden' });
  });

  test.each(credentials)(
    'with an Origin, %s gets the same 403 (the answer says nothing about the credential)',
    async (_name, input) => {
      const d = await decide({ ...input, origin: 'https://other.example.test' }, fakeDeps());
      expect(d).toEqual({ status: 403, reason: 'origin-refused', error: 'forbidden' });
    },
  );

  test('the Origin rule reads nothing: no store, no config, no JWT check, no introspection', async () => {
    const deps = fakeDeps();
    let reads = 0;
    deps.store = () => {
      reads += 1;
      throw new Error('the store must not be read');
    };
    deps.config = () => {
      reads += 1;
      throw new Error('the config must not be read');
    };
    const d = await decide({ authorization: `Bearer ${FAKE_JWT}`, origin: 'https://other.example.test' }, deps);
    expect(d.status).toBe(403);
    expect(reads).toBe(0);
    expect(deps.calls.jwt).toEqual([]);
    expect(deps.calls.introspect).toEqual([]);
  });
});

describe('decide: credentials and the Hola-token path (rows 1-6a)', () => {
  test('row 1: both headers → 401 invalid_request ambiguous-credentials', async () => {
    const d = await decide({ authorization: `Bearer ${t.token}`, apiKey: t.token }, fakeDeps());
    expect(d).toMatchObject({
      status: 401,
      error: 'invalid_request',
      reason: 'ambiguous-credentials',
      challenge: challenge('invalid_request'),
    });
  });

  test('row 1 wins over a store failure (nothing past the headers is consulted)', async () => {
    const d = await decide(
      { authorization: 'Bearer x', apiKey: 'y' },
      fakeDeps({ store: { ok: false, code: 'ENOENT' } }),
    );
    expect(d.reason).toBe('ambiguous-credentials');
  });

  test.each([
    ['an x-api-key that is not a Hola token', { apiKey: 'plainly-wrong' }],
    ['an x-api-key with the wrong id alphabet (uppercase)', { apiKey: `hola_mcp_ABCDEFGHIJKL_${'S'.repeat(43)}` }],
    ['an x-api-key with a short secret', { apiKey: `hola_mcp_${t.id}_${'S'.repeat(42)}` }],
    ['an x-api-key with a long secret', { apiKey: `hola_mcp_${t.id}_${'S'.repeat(44)}` }],
    ['an x-api-key that is empty', { apiKey: '' }],
    ['a Bearer hola_mcp_ prefix with a malformed body', { authorization: 'Bearer hola_mcp_nope' }],
    ['a Bearer hola_mcp_ prefix with characters outside token68', { authorization: 'Bearer hola_mcp_a b' }],
  ])('row 2: %s → 401 invalid_token token-malformed', async (_name, input) => {
    const d = await decide(input, fakeDeps());
    expect(d).toMatchObject({
      status: 401,
      error: 'invalid_token',
      reason: 'token-malformed',
      challenge: challenge('invalid_token'),
    });
  });

  test('row 2 is decided before the store is read and never reaches the JWT path', async () => {
    const deps = fakeDeps({ store: { ok: false, code: 'ENOENT' } });
    const d = await decide({ authorization: 'Bearer hola_mcp_nope' }, deps);
    expect(d.reason).toBe('token-malformed');
    expect(deps.calls.jwt).toEqual([]);
  });

  test('row 3: an unknown id and a wrong secret get the SAME reason (no id oracle)', async () => {
    const unknown = fakeToken('c', 'T');
    const wrongSecret = { ...t, token: `hola_mcp_${t.id}_${'Z'.repeat(43)}` };
    const a = await decide({ apiKey: unknown.token }, fakeDeps());
    const b = await decide({ apiKey: wrongSecret.token }, fakeDeps());
    expect(a).toMatchObject({ status: 401, error: 'invalid_token', reason: 'token-unknown' });
    expect(b).toMatchObject({ status: 401, error: 'invalid_token', reason: 'token-unknown' });
    expect(a.challenge).toBe(b.challenge);
  });

  test('row 3: the lookup is by <id> and the compare is on sha256 of the secret part only', async () => {
    // The same secret under another id must not authenticate that id.
    const other = fakeToken('c', 'S');
    const d = await decide({ apiKey: other.token }, fakeDeps());
    expect(d.reason).toBe('token-unknown');
  });

  test('row 4: a revoked record → token-revoked', async () => {
    const d = await decide(
      { apiKey: t.token },
      fakeDeps({ store: storeDoc({ tokens: [tokenRecord(t, { revoked: true })] }) }),
    );
    expect(d).toMatchObject({ status: 401, error: 'invalid_token', reason: 'token-revoked', tokenId: t.id });
  });

  test('row 5: an expired record → token-expired; zero leeway at the boundary', async () => {
    const expired = fakeDeps({ store: storeDoc({ tokens: [tokenRecord(t, { expiresAt: '2026-12-17T11:59:59Z' })] }) });
    expect((await decide({ apiKey: t.token }, expired)).reason).toBe('token-expired');
    const boundary = fakeDeps({
      store: storeDoc({ tokens: [tokenRecord(t, { expiresAt: NOW.toISOString().replace('.000Z', 'Z') })] }),
    });
    expect((await decide({ apiKey: t.token }, boundary)).reason).toBe('token-expired');
    const live = fakeDeps({ store: storeDoc({ tokens: [tokenRecord(t, { expiresAt: '2026-12-17T12:00:01Z' })] }) });
    expect((await decide({ apiKey: t.token }, live)).status).toBe(200);
  });

  test('row 4 is checked before row 5 (revoked and expired reads revoked)', async () => {
    const d = await decide(
      { apiKey: t.token },
      fakeDeps({ store: storeDoc({ tokens: [tokenRecord(t, { revoked: true, expiresAt: '2020-01-01T00:00:00Z' })] }) }),
    );
    expect(d.reason).toBe('token-revoked');
  });

  test.each([
    ['x-api-key', { apiKey: t.token }, 'x-api-key'],
    ['Bearer', { authorization: `Bearer ${t.token}` }, 'bearer'],
    ['bearer (lowercase scheme)', { authorization: `bearer ${t.token}` }, 'bearer'],
  ])('row 6: a valid token via %s → 200 {profile, principal}', async (_n, input, via) => {
    const deps = fakeDeps();
    const d = await decide(input, deps);
    expect(d).toMatchObject({ status: 200, profile: 'dev', principal: `token:${t.id}`, tokenId: t.id, via });
    expect(d.reason).toBeUndefined();
    expect(deps.calls.jwt).toEqual([]);
    expect(deps.calls.introspect).toEqual([]);
  });

  test('the principal never contains the token, the secret or the verifier', async () => {
    const d = await decide({ apiKey: t.token }, fakeDeps());
    expect(JSON.stringify(d)).not.toContain(t.secret);
    expect(JSON.stringify(d)).not.toContain(sha256Hex(t.secret));
  });

  test('row 6: a token naming a profile not in `profiles` resolves to `none`, which is never barred', async () => {
    const store = storeDoc({
      tokens: [tokenRecord(t, { profile: 'ghost' })],
      barred: [{ profile: 'none', generation: 2, since: '2026-12-17T11:00:00Z' }],
    });
    const d = await decide({ apiKey: t.token }, fakeDeps({ store }));
    expect(d).toMatchObject({ status: 200, profile: 'none' });
  });

  test('row 6a: a valid token whose profile is barred → 503 temporarily_unavailable withdrawal-pending, no challenge', async () => {
    const store = storeDoc({ barred: [{ profile: 'dev', generation: 9, since: '2026-12-17T11:00:00Z' }] });
    const d = await decide({ apiKey: t.token }, fakeDeps({ store }));
    expect(d).toMatchObject({
      status: 503,
      error: 'temporarily_unavailable',
      reason: 'withdrawal-pending',
      profile: 'dev',
    });
    expect(d.challenge).toBeUndefined();
  });

  test('row 6a does not leak the bar to an INVALID token of that profile (the invalid row decides first)', async () => {
    const store = storeDoc({ barred: [{ profile: 'dev', generation: 9, since: '2026-12-17T11:00:00Z' }] });
    const d = await decide({ apiKey: `hola_mcp_${t.id}_${'Z'.repeat(43)}` }, fakeDeps({ store }));
    expect(d).toMatchObject({ status: 401, reason: 'token-unknown' });
  });

  test('a bar on another profile does not affect this one', async () => {
    const store = storeDoc({ barred: [{ profile: 'ops', generation: 9, since: '2026-12-17T11:00:00Z' }] });
    expect((await decide({ apiKey: t.token }, fakeDeps({ store }))).status).toBe(200);
  });
});

describe('decide: the OAuth path (rows 7-14a)', () => {
  test('row 7: neither header → 401 with a challenge and NO error', async () => {
    const d = await decide({}, fakeDeps());
    expect(d).toMatchObject({ status: 401, reason: 'missing', challenge: challenge() });
    expect(d.error).toBeUndefined();
    expect(d.challenge).not.toContain('error=');
  });

  test('the challenge names resource_metadata only when config.json names one', async () => {
    const d = await decide({}, fakeDeps({ config: configDoc({ resourceMetadataUrl: undefined }) }));
    expect(d.challenge).toBe('Bearer');
    const e = await decide(
      { authorization: 'Basic abc' },
      fakeDeps({ config: configDoc({ resourceMetadataUrl: undefined }) }),
    );
    expect(e.challenge).toBe('Bearer error="invalid_token"');
  });

  test('the challenge survives an unreadable config.json (without resource_metadata)', async () => {
    const d = await decide({}, fakeDeps({ config: { ok: false, code: 'ENOENT' } }));
    expect(d).toMatchObject({ status: 401, reason: 'missing', challenge: 'Bearer' });
  });

  test.each([['Basic dXNlcjpwdw=='], ['Bearer'], ['Bearer '], ['Bearer a b'], ['Token abc'], ['Bearer a,b']])(
    'row 8: %j → 401 invalid_token malformed',
    async (authorization) => {
      const d = await decide({ authorization }, fakeDeps());
      expect(d).toMatchObject({
        status: 401,
        error: 'invalid_token',
        reason: 'malformed',
        challenge: challenge('invalid_token'),
      });
    },
  );

  test('row 8a: a Bearer JWT while config.json has no oauth block → 401 oauth-unavailable (HOLA_AUTH_MODE=none)', async () => {
    const deps = fakeDeps({ config: configDoc({ oauth: undefined, resourceMetadataUrl: undefined }) });
    const d = await decide({ authorization: `Bearer ${FAKE_JWT}` }, deps);
    expect(d).toMatchObject({ status: 401, error: 'invalid_token', reason: 'oauth-unavailable' });
    expect(deps.calls.jwt).toEqual([]);
    // Hola tokens still decide in the same mode.
    expect((await decide({ apiKey: t.token }, deps)).status).toBe(200);
  });

  test('config.json missing or invalid → OAuth path 503 adapter-config-unavailable; the Hola-token path still decides', async () => {
    const deps = fakeDeps({ config: { ok: false, code: 'invalid' } });
    const d = await decide({ authorization: `Bearer ${FAKE_JWT}` }, deps);
    expect(d).toMatchObject({ status: 503, error: 'temporarily_unavailable', reason: 'adapter-config-unavailable' });
    expect(d.challenge).toBeUndefined();
    expect((await decide({ apiKey: t.token }, deps)).status).toBe(200);
  });

  test('row 9: a JWT failing local validation → 401 jwt-invalid:<code>', async () => {
    const d = await decide(
      { authorization: `Bearer ${FAKE_JWT}` },
      fakeDeps({ jwt: { ok: false, verdict: 'invalid', code: 'ERR_JWT_EXPIRED' } }),
    );
    expect(d).toMatchObject({
      status: 401,
      error: 'invalid_token',
      reason: 'jwt-invalid:ERR_JWT_EXPIRED',
      challenge: challenge('invalid_token'),
    });
  });

  test('row 10: JWKS unreachable → 503 jwks-unavailable', async () => {
    const d = await decide(
      { authorization: `Bearer ${FAKE_JWT}` },
      fakeDeps({ jwt: { ok: false, verdict: 'unavailable', code: 'ERR_JWKS_TIMEOUT' } }),
    );
    expect(d).toMatchObject({ status: 503, error: 'temporarily_unavailable', reason: 'jwks-unavailable' });
    expect(d.challenge).toBeUndefined();
  });

  test('row 11: no scope claim or no MCP scope (an ID token) → 401 not-an-access-token-or-missing-scope', async () => {
    const deps = fakeDeps({ jwt: { ok: false, verdict: 'not-access-token' } });
    const d = await decide({ authorization: `Bearer ${FAKE_JWT}` }, deps);
    expect(d).toMatchObject({ status: 401, error: 'invalid_token', reason: 'not-an-access-token-or-missing-scope' });
    expect(deps.calls.introspect).toEqual([]);
  });

  test('row 12: introspection unreachable or non-2xx → 503 introspection-unavailable', async () => {
    const d = await decide({ authorization: `Bearer ${FAKE_JWT}` }, fakeDeps({ introspect: { ok: false } }));
    expect(d).toMatchObject({ status: 503, error: 'temporarily_unavailable', reason: 'introspection-unavailable' });
  });

  test('row 13: introspection active:false → 401 revoked-or-inactive', async () => {
    const d = await decide(
      { authorization: `Bearer ${FAKE_JWT}` },
      fakeDeps({ introspect: { ok: true, active: false } }),
    );
    expect(d).toMatchObject({ status: 401, error: 'invalid_token', reason: 'revoked-or-inactive' });
  });

  test('row 14: active → 200, profile from the subject binding, principal oauth:<12 hex of sha256(sub)>', async () => {
    const d = await decide({ authorization: `Bearer ${FAKE_JWT}` }, fakeDeps());
    expect(d).toMatchObject({
      status: 200,
      profile: 'dev',
      principal: `oauth:${sha256Hex(SUB).slice(0, 12)}`,
      via: 'jwt',
    });
    expect(d.principal).not.toContain(SUB);
  });

  test('row 14: an unbound subject → profile none, which is a 200 that grants nothing', async () => {
    const d = await decide({ authorization: `Bearer ${FAKE_JWT}` }, fakeDeps({ store: storeDoc({ subjects: [] }) }));
    expect(d).toMatchObject({ status: 200, profile: 'none' });
  });

  test('row 14: a binding naming a profile not in `profiles` resolves to none', async () => {
    const store = storeDoc({ subjects: [{ subject: `sha256:${sha256Hex(SUB)}`, profile: 'ghost' }] });
    expect((await decide({ authorization: `Bearer ${FAKE_JWT}` }, fakeDeps({ store }))).profile).toBe('none');
  });

  test('the profile is NEVER taken from a token claim: a JWT result carries no profile and a header cannot name one', async () => {
    const d = await decide(
      { authorization: `Bearer ${FAKE_JWT}` },
      fakeDeps({ jwt: { ok: true, sub: SUB, profile: 'ops', hola_mcp_profile: 'ops' } as never }),
    );
    expect(d.profile).toBe('dev');
  });

  test('row 14a: an active token whose bound profile is barred → 503 withdrawal-pending', async () => {
    const store = storeDoc({ barred: [{ profile: 'dev', generation: 4, since: '2026-12-17T11:00:00Z' }] });
    const d = await decide({ authorization: `Bearer ${FAKE_JWT}` }, fakeDeps({ store }));
    expect(d).toMatchObject({ status: 503, error: 'temporarily_unavailable', reason: 'withdrawal-pending' });
  });

  test('an unbound subject (none) is not turned into a 503 by a bar on another profile', async () => {
    const store = storeDoc({
      subjects: [],
      barred: [{ profile: 'dev', generation: 4, since: '2026-12-17T11:00:00Z' }],
    });
    expect((await decide({ authorization: `Bearer ${FAKE_JWT}` }, fakeDeps({ store }))).status).toBe(200);
  });
});

describe('decide: the store and internal errors', () => {
  test.each([
    ['x-api-key', { apiKey: t.token }],
    ['Bearer hola token', { authorization: `Bearer ${t.token}` }],
    ['Bearer JWT', { authorization: `Bearer ${FAKE_JWT}` }],
  ])('a missing or unreadable store.json → 503 token-store-unavailable:<code> on the %s path', async (_n, input) => {
    const d = await decide(input, fakeDeps({ store: { ok: false, code: 'ENOENT' } }));
    expect(d).toMatchObject({
      status: 503,
      error: 'temporarily_unavailable',
      reason: 'token-store-unavailable:ENOENT',
    });
    expect(d.challenge).toBeUndefined();
  });

  test('any internal error → 503 adapter-error', async () => {
    const deps = fakeDeps();
    deps.store = () => {
      throw new Error('boom');
    };
    expect(await decide({ apiKey: t.token }, deps)).toMatchObject({ status: 503, reason: 'adapter-error' });
    const deps2 = fakeDeps({ jwt: () => Promise.reject(new Error('boom')) });
    expect(await decide({ authorization: `Bearer ${FAKE_JWT}` }, deps2)).toMatchObject({
      status: 503,
      reason: 'adapter-error',
    });
  });

  test('indexStore keeps tokens by id and subjects by hash', () => {
    const v = indexStore(storeDoc());
    expect(v.tokens.get(t.id)?.profile).toBe('dev');
    expect(v.profiles.has('ops')).toBe(true);
  });
});

/** What a client may add to a request to claim an identity, an address or an earlier decision. */
const FORGED: Record<string, string> = {
  'x-hola-profile': 'ops',
  'x-hola-principal': 'token:forged',
  'x-hola-subject': 'sha256:forged',
  'x-hola-token-id': 'forged',
  'x-ext-authz-profile': 'ops',
  'x-auth-request-user': 'admin',
  'x-authentik-username': 'admin',
  'x-forwarded-for': '127.0.0.1',
  'x-forwarded-host': 'mcp.example.test',
  'x-real-ip': '127.0.0.1',
  forwarded: 'for=127.0.0.1;host=mcp.example.test',
};

describe('the Origin rule over HTTP (adapter process)', () => {
  const check = (port: number, headers: Record<string, string>) =>
    new Promise<{ status: number; body: string; headers: Record<string, unknown> }>((resolve, reject) => {
      const req = request({ host: '127.0.0.1', port, path: '/check', method: 'POST', headers }, (res) => {
        let body = '';
        res.on('data', (c) => (body += c));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body, headers: res.headers }));
      });
      req.on('error', reject);
      req.end();
    });

  test('absent → decided by the credential; present → 403 with a fixed body, no challenge, no token named', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mcp-origin-'));
    const lines: string[] = [];
    await writeFile(join(dir, 'store.json'), serializeAdapterStore(storeDoc()));
    await writeFile(join(dir, 'config.json'), serializeAdapterConfig(configDoc()));
    await writeFile(join(dir, 'introspection.secret'), 'synthetic');
    const adapter = await startAdapter({ dir, usageDir: dir, port: 0, host: '127.0.0.1', out: (l) => lines.push(l) });
    try {
      expect((await check(adapter.port, { 'x-api-key': t.token })).status).toBe(200);
      for (const origin of ['https://other.example.test', 'null', 'https://other.example.test/']) {
        const refused = await check(adapter.port, { 'x-api-key': t.token, Origin: origin });
        expect(refused.status).toBe(403);
        expect(JSON.parse(refused.body)).toEqual({ error: 'forbidden', error_description: 'origin-refused' });
        expect(refused.headers['www-authenticate']).toBeUndefined();
        expect(refused.headers['cache-control']).toBe('no-store');
      }
      const refusals = lines.filter((l) => l.includes('origin-refused'));
      expect(refusals.length).toBe(3);
      // A refusal is decided before the token is read, so it names no token and records no use of one.
      for (const line of refusals) expect(line).not.toContain(t.id);
      // The log names the reason, never the origin that was sent.
      expect(lines.join('\n')).not.toContain('other.example.test');
    } finally {
      await adapter.close();
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('forged client headers are inert (R11)', () => {
  const check = (port: number, headers: Record<string, string>) =>
    new Promise<{ status: number; body: string; headers: Record<string, unknown> }>((resolve, reject) => {
      const req = request({ host: '127.0.0.1', port, path: '/check', method: 'POST', headers }, (res) => {
        let body = '';
        res.on('data', (c) => (body += c));
        res.on('end', () => {
          const headers = Object.fromEntries(Object.entries(res.headers).filter(([name]) => name !== 'date'));
          resolve({ status: res.statusCode ?? 0, body, headers });
        });
      });
      req.on('error', reject);
      req.end();
    });

  test('neither a refusal nor an acceptance changes, and no forged value is answered or logged', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mcp-forged-'));
    const lines: string[] = [];
    await writeFile(join(dir, 'store.json'), serializeAdapterStore(storeDoc()));
    await writeFile(join(dir, 'config.json'), serializeAdapterConfig(configDoc()));
    await writeFile(join(dir, 'introspection.secret'), 'synthetic');
    const adapter = await startAdapter({ dir, usageDir: dir, port: 0, host: '127.0.0.1', out: (l) => lines.push(l) });
    try {
      for (const credential of [{}, { 'x-api-key': 'wrong' }, { 'x-api-key': t.token }] as Record<string, string>[]) {
        const plain = await check(adapter.port, credential);
        expect(await check(adapter.port, { ...credential, ...FORGED })).toEqual(plain);
      }
      const accepted = await check(adapter.port, { 'x-api-key': t.token, ...FORGED });
      expect(accepted.status).toBe(200);
      expect(JSON.parse(accepted.body).profile).toBe('dev');
      expect(lines.join('\n')).not.toContain('forged');
    } finally {
      await adapter.close();
      await rm(dir, { recursive: true, force: true });
    }
  });
});
