/**
 * An identity provider that accepts the connection and never answers (#688).
 * Discovery used to have no timeout, so every request that had to verify a JWT
 * waited on it indefinitely. Each test runs against a real local socket that
 * accepts and then stays silent, and asserts the verification fails promptly
 * with an error that names the timeout.
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'bun:test';
import type { Server, TCPSocketListener } from 'bun';
import { SignJWT, generateKeyPair } from 'jose';

import { OidcAuthProvider } from '../../services/auth/oidc-provider';
import { fetchJwksUri } from '../../services/auth/oidc-discovery';
import { clearProvisionedOidc } from '../../config/oidc';

const CLIENT_ID = 'dashboard-client-688';
const TIMEOUT_MS = 200;
/** Far below the 5 s test timeout, far above TIMEOUT_MS. */
const PROMPT_MS = 3000;

/** Accepts every connection and never writes a byte. */
let silent: TCPSocketListener<undefined>;
/** Serves a discovery document whose jwks_uri points at the silent socket. */
let discovery: Server<undefined>;
let privateKey: CryptoKey;

const silentBase = () => `http://127.0.0.1:${silent.port}`;

async function token(issuer: string): Promise<string> {
  return new SignJWT({ azp: CLIENT_ID })
    .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
    .setIssuedAt()
    .setExpirationTime('5m')
    .setSubject('u1')
    .setIssuer(issuer)
    .setAudience(CLIENT_ID)
    .sign(privateKey);
}

async function timed<T>(p: Promise<T>): Promise<{ value: T; ms: number }> {
  const start = Date.now();
  const value = await p;
  return { value, ms: Date.now() - start };
}

describe('OIDC against an identity provider that never answers (#688)', () => {
  beforeAll(async () => {
    silent = Bun.listen({ hostname: '127.0.0.1', port: 0, socket: { data() {} } });
    discovery = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch: () => Response.json({ jwks_uri: `${silentBase()}/jwks/` }),
    });
    privateKey = (await generateKeyPair('RS256')).privateKey;
  });

  afterAll(() => {
    silent.stop(true);
    void discovery.stop(true);
  });

  beforeEach(() => {
    clearProvisionedOidc();
    process.env.HOLA_OIDC_CLIENT_ID = CLIENT_ID;
  });

  afterEach(() => {
    delete process.env.HOLA_OIDC_ISSUER;
    delete process.env.HOLA_OIDC_CLIENT_ID;
    clearProvisionedOidc();
  });

  it('discovery fails with a timeout error naming the URL', async () => {
    const issuer = `${silentBase()}/application/o/hola-dashboard/`;
    const { value: err, ms } = await timed(
      fetchJwksUri(issuer, { selfProvisioned: false, timeoutMs: TIMEOUT_MS }).then(
        () => undefined,
        (e: unknown) => e as Error,
      ),
    );
    expect(err?.message).toBe(
      `OIDC discovery timed out after ${TIMEOUT_MS}ms (${issuer}.well-known/openid-configuration)`,
    );
    expect(ms).toBeLessThan(PROMPT_MS);
  });

  it('a hung discovery endpoint rejects the token promptly with a clear error', async () => {
    const issuer = `${silentBase()}/application/o/hola-dashboard/`;
    process.env.HOLA_OIDC_ISSUER = issuer;
    const provider = new OidcAuthProvider({ fetchTimeoutMs: TIMEOUT_MS });
    const { value: r, ms } = await timed(provider.authenticate(await token(issuer)));
    expect(r.success).toBe(false);
    expect(r.error).toBe(`identity provider did not respond within ${TIMEOUT_MS}ms`);
    expect(ms).toBeLessThan(PROMPT_MS);
  });

  it('a hung key endpoint rejects the token promptly with a clear error', async () => {
    const issuer = `http://127.0.0.1:${discovery.port}/application/o/hola-dashboard/`;
    process.env.HOLA_OIDC_ISSUER = issuer;
    const provider = new OidcAuthProvider({ fetchTimeoutMs: TIMEOUT_MS });
    const { value: r, ms } = await timed(provider.authenticate(await token(issuer)));
    expect(r.success).toBe(false);
    expect(r.error).toBe(`identity provider did not respond within ${TIMEOUT_MS}ms`);
    expect(ms).toBeLessThan(PROMPT_MS);
  });
});
