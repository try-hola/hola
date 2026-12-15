/**
 * Spec 016 (#452): a self-provisioned issuer is verified with keys fetched over
 * Authentik's internal address, so an untrusted public certificate (LAN-only,
 * sslip.io, self-signed) does not turn every sign-in into a 401.
 */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { SignJWT, exportJWK, generateKeyPair } from 'jose';

import { clearProvisionedOidc, setProvisionedOidc } from '../../config/oidc';
import { OidcAuthProvider } from '../../services/auth/oidc-provider';
import { fetchJwksUri, oidcDiscoveryTarget, resolveJwksUri } from '../../services/auth/oidc-discovery';

const PUBLIC_ISSUER = 'https://auth.home.example.com/application/o/hola-dashboard/';
const INTERNAL = 'http://authentik-server:9000';
const CLIENT_ID = 'dash';

describe('oidcDiscoveryTarget', () => {
  it('uses the internal origin for a self-provisioned issuer and rewrites the public jwks origin', () => {
    const t = oidcDiscoveryTarget(PUBLIC_ISSUER, { internalUrl: INTERNAL, selfProvisioned: true });
    expect(t.discoveryUrl).toBe('http://authentik-server:9000/application/o/hola-dashboard/.well-known/openid-configuration');
    expect(resolveJwksUri('https://auth.home.example.com/application/o/hola-dashboard/jwks/', t)).toBe(
      'http://authentik-server:9000/application/o/hola-dashboard/jwks/',
    );
    // A jwks_uri already on the internal origin is kept.
    expect(resolveJwksUri('http://authentik-server:9000/x/jwks/', t)).toBe('http://authentik-server:9000/x/jwks/');
  });

  it('keeps the public URL for an explicit (external) issuer', () => {
    const t = oidcDiscoveryTarget(PUBLIC_ISSUER, { internalUrl: INTERNAL, selfProvisioned: false });
    expect(t).toEqual({ discoveryUrl: `${PUBLIC_ISSUER}.well-known/openid-configuration`, internal: false });
  });

  it('keeps the public URL when there is no internal address or it is the same origin', () => {
    expect(oidcDiscoveryTarget(PUBLIC_ISSUER, { selfProvisioned: true }).internal).toBe(false);
    expect(oidcDiscoveryTarget(PUBLIC_ISSUER, { internalUrl: 'https://auth.home.example.com', selfProvisioned: true }).internal).toBe(false);
  });

  it('names the URL that failed', async () => {
    const failing = (async () => { throw new Error('self-signed certificate'); }) as unknown as typeof fetch;
    await expect(fetchJwksUri(PUBLIC_ISSUER, { selfProvisioned: false, fetchImpl: failing })).rejects.toThrow(
      `self-signed certificate (${PUBLIC_ISSUER}.well-known/openid-configuration)`,
    );
  });
});

describe('OidcAuthProvider with an unreachable public issuer (#452)', () => {
  let realFetch: typeof fetch;
  const fetched: string[] = [];
  let privateKey: CryptoKey;
  let publicJwk: Record<string, unknown>;

  beforeEach(async () => {
    const pair = await generateKeyPair('RS256');
    privateKey = pair.privateKey;
    publicJwk = { ...(await exportJWK(pair.publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' };
    realFetch = globalThis.fetch;
    fetched.length = 0;
    // The public host is unreachable (an untrusted certificate); only the
    // internal address answers. Authentik answers with URLs on the host it was
    // asked on.
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      fetched.push(url);
      if (url.startsWith('https://auth.home.example.com')) throw new Error('unable to verify the first certificate');
      if (url.endsWith('/.well-known/openid-configuration')) {
        return new Response(JSON.stringify({ issuer: PUBLIC_ISSUER, jwks_uri: 'https://auth.home.example.com/application/o/hola-dashboard/jwks/' }), { status: 200 });
      }
      if (url === 'http://authentik-server:9000/application/o/hola-dashboard/jwks/') {
        return new Response(JSON.stringify({ keys: [publicJwk] }), { status: 200 });
      }
      return new Response('nope', { status: 404 });
    }) as typeof fetch;
    delete process.env.HOLA_OIDC_ISSUER;
    delete process.env.HOLA_OIDC_CLIENT_ID;
    clearProvisionedOidc();
    setProvisionedOidc({ issuer: PUBLIC_ISSUER, clientId: CLIENT_ID, redirectUri: 'https://hola.home.example.com/callback' });
  });

  afterEach(() => {
    globalThis.fetch = realFetch;
    clearProvisionedOidc();
  });

  const token = (iss: string) =>
    new SignJWT({ azp: CLIENT_ID })
      .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
      .setIssuedAt()
      .setExpirationTime('5m')
      .setSubject('u1')
      .setIssuer(iss)
      .setAudience(CLIENT_ID)
      .sign(privateKey);

  it('verifies a token without ever fetching the public issuer', async () => {
    const r = await new OidcAuthProvider({ internalUrl: INTERNAL }).authenticate(await token(PUBLIC_ISSUER));
    expect(r.success).toBe(true);
    expect(fetched.every((u) => u.startsWith(INTERNAL))).toBe(true);
  });

  it('still rejects a token whose iss is the internal address (the public issuer string is what is checked)', async () => {
    const r = await new OidcAuthProvider({ internalUrl: INTERNAL }).authenticate(await token('http://authentik-server:9000/application/o/hola-dashboard/'));
    expect(r.success).toBe(false);
  });

  it('without the internal address the public fetch fails and the token is rejected (the pre-fix behaviour)', async () => {
    const r = await new OidcAuthProvider({}).authenticate(await token(PUBLIC_ISSUER));
    expect(r.success).toBe(false);
  });
});
