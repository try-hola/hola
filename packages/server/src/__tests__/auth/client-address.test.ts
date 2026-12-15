/**
 * Client attribution for the login throttle (hola#666): X-Forwarded-For is read
 * only through platform proxies, from the right.
 */
import { describe, test, expect } from 'bun:test';

import {
  ClientAddressResolver,
  DEFAULT_TRUSTED_PROXIES,
  TrustedProxies,
  UNKNOWN_CLIENT,
  attributeClient,
  normalizeAddress,
  recordPeerAddress,
  trustedProxyNames,
} from '../../services/auth/client-address';

const WEB = '172.18.0.5'; // hola-web (nginx), the server's peer in production
const TRAEFIK = '172.18.0.2';
const OPERATOR = '203.0.113.7';
const ATTACKER = '198.51.100.66';
const APP = '172.30.0.9'; // an app container on its own network, attached to hola-server

const trusted = (a: string) => a === WEB || a === TRAEFIK;

describe('attributeClient', () => {
  test('through the platform chain, the client is the hop Traefik appended', () => {
    // client → Traefik (appends client) → nginx (appends Traefik) → server
    expect(attributeClient(WEB, `${OPERATOR}, ${TRAEFIK}`, trusted)).toBe(OPERATOR);
  });

  test('a client-written prefix never wins, even if Traefik kept it', () => {
    expect(attributeClient(WEB, `${OPERATOR}, ${ATTACKER}, ${TRAEFIK}`, trusted)).toBe(ATTACKER);
    expect(attributeClient(WEB, `${TRAEFIK}, ${OPERATOR}, ${ATTACKER}, ${TRAEFIK}`, trusted)).toBe(ATTACKER);
  });

  test('a peer that is not a platform proxy is the client; its header is ignored', () => {
    expect(attributeClient(APP, OPERATOR, trusted)).toBe(APP);
    expect(attributeClient(APP, `${OPERATOR}, ${TRAEFIK}`, trusted)).toBe(APP);
  });

  test('no peer → the shared unknown bucket, whatever the header says', () => {
    expect(attributeClient(null, OPERATOR, trusted)).toBe(UNKNOWN_CLIENT);
  });

  test('a chain of only proxies, or none, is attributed to the nearest proxy', () => {
    expect(attributeClient(WEB, null, trusted)).toBe(WEB);
    expect(attributeClient(WEB, TRAEFIK, trusted)).toBe(TRAEFIK);
  });

  test('garbage before a client is named is attributed to the nearest proxy, not the garbage', () => {
    expect(attributeClient(WEB, `not-an-ip, ${TRAEFIK}`, trusted)).toBe(TRAEFIK);
    expect(attributeClient(WEB, `${OPERATOR}, , ${TRAEFIK}`, trusted)).toBe(TRAEFIK);
  });

  test('addresses compare in canonical form', () => {
    const t = (a: string) => a === WEB;
    expect(attributeClient(WEB, `[2001:DB8::1]:443, ${WEB}`, t)).toBe('2001:db8::1');
  });
});

describe('normalizeAddress', () => {
  test.each([
    ['::ffff:172.18.0.5', '172.18.0.5'],
    ['172.18.0.5:51234', '172.18.0.5'],
    ['[2001:db8::1]:80', '2001:db8::1'],
    ['2001:DB8::1', '2001:db8::1'],
    [' 10.0.0.1 ', '10.0.0.1'],
  ])('%s → %s', (raw, want) => {
    expect(normalizeAddress(raw)).toBe(want);
  });

  test.each(['', 'unknown', 'hola-web', '999.1.1.1', '1.2.3'])('%p is not an address', (raw) => {
    expect(normalizeAddress(raw)).toBeNull();
  });
});

describe('trustedProxyNames', () => {
  test('defaults to the platform web proxies and Traefik', () => {
    expect(trustedProxyNames(undefined)).toEqual([...DEFAULT_TRUSTED_PROXIES]);
    expect(trustedProxyNames('  ')).toEqual([...DEFAULT_TRUSTED_PROXIES]);
  });

  test('HOLA_TRUSTED_PROXIES replaces the default', () => {
    expect(trustedProxyNames('edge, 10.0.0.1 web')).toEqual(['edge', '10.0.0.1', 'web']);
  });
});

describe('TrustedProxies', () => {
  test('resolves names and literals; re-resolves only after the TTL', async () => {
    const c = { t: 0 };
    let calls = 0;
    let webAt = WEB;
    const p = new TrustedProxies(
      ['hola-web', '10.9.9.9'],
      async (host) => {
        calls++;
        if (host === 'hola-web') return [webAt];
        throw new Error('ENOTFOUND');
      },
      10_000,
      () => c.t,
    );
    expect([...(await p.current())].sort()).toEqual(['10.9.9.9', WEB].sort());
    webAt = '172.18.0.77'; // recreated container, new address
    c.t = 9_999;
    expect((await p.current()).has(WEB)).toBe(true);
    expect(calls).toBe(1);
    c.t = 10_000;
    const next = await p.current();
    expect(next.has('172.18.0.77')).toBe(true);
    expect(next.has(WEB)).toBe(false);
  });

  test('a name that does not resolve trusts nothing (fail closed)', async () => {
    const p = new TrustedProxies(['hola-web'], async () => {
      throw new Error('ENOTFOUND');
    });
    expect((await p.current()).size).toBe(0);
  });
});

describe('ClientAddressResolver', () => {
  const resolver = new ClientAddressResolver(new TrustedProxies([WEB, TRAEFIK]));
  const req = (peer: string | null, xff?: string) => {
    const r = new Request('http://hola-server:3001/api/auth/login', { method: 'POST', headers: xff ? { 'x-forwarded-for': xff } : {} });
    if (peer) recordPeerAddress(r, peer);
    return r;
  };

  test('uses the recorded TCP peer (Bun reports v4 peers as v4-mapped v6)', async () => {
    expect(await resolver.of(req(`::ffff:${WEB}`, `${OPERATOR}, ${TRAEFIK}`))).toBe(OPERATOR);
    expect(await resolver.of(req(`::ffff:${APP}`, `${OPERATOR}, ${TRAEFIK}`))).toBe(APP);
  });

  test('a request with no recorded peer is the unknown bucket', async () => {
    expect(await resolver.of(req(null, OPERATOR))).toBe(UNKNOWN_CLIENT);
  });
});
