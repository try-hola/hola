/**
 * OAuth access-token validation against a real JWKS served over HTTP: RS256 only,
 * exact issuer and audience, zero leeway, required claims, the MCP scope, and the
 * key set taken from config.json alone.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { SignJWT, exportJWK, generateKeyPair, type JWK } from 'jose';

import { createJwtVerifier } from '../../mcp-auth/jwt';
import { OAUTH, SUB } from './fixtures';

let priv: CryptoKey;
let otherPriv: CryptoKey;
let jwk: JWK;
let jwks: ReturnType<typeof Bun.serve>;
let attacker: ReturnType<typeof Bun.serve>;
let jwksHits = 0;
let attackerHits = 0;
let mode: 'ok' | 'status500' | 'garbage' = 'ok';
const oauth = () => ({ ...OAUTH, jwksUrl: `http://127.0.0.1:${jwks.port}/jwks/` });

const now = () => Math.floor(Date.now() / 1000);
type Claims = Record<string, unknown>;
const base = (): Claims => ({ iss: OAUTH.issuer, aud: OAUTH.audience, sub: SUB, scope: 'openid profile hola:mcp', exp: now() + 300, iat: now() });

async function sign(claims: Claims, opts: { key?: CryptoKey; alg?: string; header?: Record<string, unknown> } = {}): Promise<string> {
  const builder = new SignJWT({ ...claims } as never).setProtectedHeader({ alg: opts.alg ?? 'RS256', kid: 'k1', ...opts.header });
  return builder.sign(opts.key ?? priv);
}
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');

beforeAll(async () => {
  ({ privateKey: otherPriv } = await generateKeyPair('RS256', { extractable: true }));
  const { publicKey, privateKey } = await generateKeyPair('RS256', { extractable: true });
  priv = privateKey;
  jwk = { ...(await exportJWK(publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' };
  jwks = Bun.serve({
    port: 0,
    fetch() {
      jwksHits++;
      if (mode === 'status500') return new Response('boom', { status: 500 });
      if (mode === 'garbage') return new Response('not json', { status: 200 });
      return Response.json({ keys: [jwk] });
    },
  });
  attacker = Bun.serve({
    port: 0,
    fetch() {
      attackerHits++;
      return Response.json({ keys: [] });
    },
  });
});
afterAll(() => {
  jwks.stop(true);
  attacker.stop(true);
});

const verify = (token: string, o = oauth()) => createJwtVerifier()(token, o);

describe('jwt: acceptance', () => {
  test('a valid RS256 access token from the config JWKS → ok with the sub', async () => {
    expect(await verify(await sign(base()))).toEqual({ ok: true, sub: SUB });
  });

  test('an audience array containing the resource is accepted; one without it is refused', async () => {
    expect((await verify(await sign({ ...base(), aud: ['other', OAUTH.audience] }))).ok).toBe(true);
    expect(await verify(await sign({ ...base(), aud: ['other'] }))).toMatchObject({ ok: false, verdict: 'invalid', code: 'ERR_JWT_CLAIM_VALIDATION_FAILED' });
  });
});

describe('jwt: algorithms (RS256 only)', () => {
  test('alg none is refused without fetching any key', async () => {
    const before = jwksHits;
    const token = `${b64({ alg: 'none', typ: 'JWT' })}.${b64(base())}.`;
    expect(await verify(token)).toMatchObject({ ok: false, verdict: 'invalid' });
    expect(jwksHits).toBe(before);
  });

  test('HS256 is refused (an HMAC token "signed" with the public modulus must not pass)', async () => {
    const secret = new TextEncoder().encode(String(jwk.n));
    const token = await new SignJWT(base() as never).setProtectedHeader({ alg: 'HS256', kid: 'k1' }).sign(secret);
    const before = jwksHits;
    expect(await verify(token)).toMatchObject({ ok: false, verdict: 'invalid', code: 'ERR_JOSE_ALG_NOT_ALLOWED' });
    expect(jwksHits).toBe(before);
  });

  test('another RSA algorithm (RS384) is refused', async () => {
    const { privateKey: rs384 } = await generateKeyPair('RS384');
    expect(await verify(await sign(base(), { alg: 'RS384', key: rs384 }))).toMatchObject({ ok: false, verdict: 'invalid', code: 'ERR_JOSE_ALG_NOT_ALLOWED' });
  });

  test('a token signed by another key under the same kid fails signature verification', async () => {
    expect(await verify(await sign(base(), { key: otherPriv }))).toMatchObject({ ok: false, verdict: 'invalid', code: 'ERR_JWS_SIGNATURE_VERIFICATION_FAILED' });
  });
});

describe('jwt: claims', () => {
  test('the issuer must match exactly (no prefix, no trailing-slash tolerance)', async () => {
    for (const iss of ['https://auth.example.test/application/o/hola-mcp', 'https://auth.example.test/application/o/hola-dashboard/', `${OAUTH.issuer}x`]) {
      expect(await verify(await sign({ ...base(), iss }))).toMatchObject({ ok: false, verdict: 'invalid', code: 'ERR_JWT_CLAIM_VALIDATION_FAILED' });
    }
  });

  test('the audience must match the resource (a dashboard or client-id audience is refused)', async () => {
    expect(await verify(await sign({ ...base(), aud: 'a-client-id' }))).toMatchObject({ ok: false, verdict: 'invalid' });
  });

  test('zero leeway: a token expired one second ago is refused, and nbf in the future is refused', async () => {
    expect(await verify(await sign({ ...base(), exp: now() - 1 }))).toMatchObject({ ok: false, verdict: 'invalid', code: 'ERR_JWT_EXPIRED' });
    expect(await verify(await sign({ ...base(), nbf: now() + 5 }))).toMatchObject({ ok: false, verdict: 'invalid', code: 'ERR_JWT_CLAIM_VALIDATION_FAILED' });
  });

  test.each(['exp', 'iat', 'sub'])('a token without %s is refused', async (claim) => {
    const claims = base();
    delete claims[claim];
    expect(await verify(await sign(claims))).toMatchObject({ ok: false, verdict: 'invalid', code: 'ERR_JWT_CLAIM_VALIDATION_FAILED' });
  });

  test('an empty sub is refused', async () => {
    expect(await verify(await sign({ ...base(), sub: '' }))).toMatchObject({ ok: false, verdict: 'invalid' });
  });
});

describe('jwt: scope (rejects ID tokens)', () => {
  test('no scope claim (an ID token) → not-access-token', async () => {
    const claims = base();
    delete claims.scope;
    expect(await verify(await sign(claims))).toEqual({ ok: false, verdict: 'not-access-token' });
  });

  test.each(['openid profile email', 'hola:mcpx', 'hola', ''])('scope %j without hola:mcp → not-access-token', async (scope) => {
    expect(await verify(await sign({ ...base(), scope }))).toEqual({ ok: false, verdict: 'not-access-token' });
  });

  test('a scope claim that is not a string → not-access-token', async () => {
    expect(await verify(await sign({ ...base(), scope: ['hola:mcp'] }))).toEqual({ ok: false, verdict: 'not-access-token' });
  });
});

describe('jwt: the key set comes from config.json only', () => {
  test('a token whose header names its own jku or embeds its own jwk is not trusted', async () => {
    const before = attackerHits;
    const token = await sign(base(), { key: otherPriv, header: { jku: `http://127.0.0.1:${attacker.port}/jwks`, jwk } });
    expect(await verify(token)).toMatchObject({ ok: false, verdict: 'invalid' });
    expect(attackerHits).toBe(before);
  });
});

describe('jwt: the JWKS is a dependency', () => {
  test('JWKS unreachable (nothing listens) → unavailable', async () => {
    const down = Bun.serve({ port: 0, fetch: () => new Response('x') });
    const port = down.port;
    down.stop(true);
    const result = await verify(await sign(base()), { ...OAUTH, jwksUrl: `http://127.0.0.1:${port}/jwks/` });
    expect(result).toMatchObject({ ok: false, verdict: 'unavailable' });
  });

  test('JWKS answering 500 or not JSON → unavailable, never "invalid token"', async () => {
    for (const m of ['status500', 'garbage'] as const) {
      mode = m;
      expect(await createJwtVerifier()(await sign(base()), oauth())).toMatchObject({ ok: false, verdict: 'unavailable' });
    }
    mode = 'ok';
  });

  test('a JWKS that times out → unavailable', async () => {
    const slow = Bun.serve({ port: 0, fetch: () => new Promise<Response>(() => undefined) });
    const result = await createJwtVerifier()(await sign(base()), { ...OAUTH, jwksUrl: `http://127.0.0.1:${slow.port}/jwks/` });
    slow.stop(true);
    expect(result).toMatchObject({ ok: false, verdict: 'unavailable', code: 'ERR_JWKS_TIMEOUT' });
  }, 10_000);

  test('a garbage non-JWT value is "invalid" locally, before any JWKS fetch', async () => {
    const before = jwksHits;
    expect(await verify('not.a.jwt')).toMatchObject({ ok: false, verdict: 'invalid' });
    expect(jwksHits).toBe(before);
  });
});
