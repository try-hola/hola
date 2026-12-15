import { describe, expect, test } from 'bun:test';
import { EventEmitter } from 'events';
import type { PeerCertificate, TLSSocket } from 'tls';

import { certNameMatches, describeCertificate, probeCertificate, type TlsConnect } from '../../services/core/cert-probe';

const NOW = new Date('2026-12-15T00:00:00Z');
const inDays = (d: number) => new Date(NOW.getTime() + d * 86_400_000).toUTCString();

function cert(over: Partial<PeerCertificate> & Record<string, unknown>): PeerCertificate {
  return {
    subject: { CN: '*.home.example.com' },
    issuer: { O: "Let's Encrypt", CN: 'R11' },
    subjectaltname: 'DNS:*.home.example.com, DNS:home.example.com',
    valid_to: inDays(60),
    ...over,
  } as unknown as PeerCertificate;
}

/** A fake tls.connect that "handshakes" with `c`, errors, or never answers. */
function fakeConnect(outcome: { cert?: PeerCertificate; error?: string; hang?: boolean }): { connect: TlsConnect; seen: unknown[] } {
  const seen: unknown[] = [];
  const connect: TlsConnect = (opts, onSecure) => {
    seen.push(opts);
    const sock = new EventEmitter() as unknown as TLSSocket & EventEmitter;
    (sock as unknown as { getPeerCertificate: () => PeerCertificate }).getPeerCertificate = () => outcome.cert!;
    (sock as unknown as { destroy: () => void }).destroy = () => {};
    if (!outcome.hang) {
      setTimeout(() => (outcome.error ? sock.emit('error', new Error(outcome.error)) : onSecure()), 1);
    }
    return sock;
  };
  return { connect, seen };
}

describe('cert probe (spec 016)', () => {
  test('reads days left, issuer and coverage through Traefik with the host as SNI', async () => {
    const { connect, seen } = fakeConnect({ cert: cert({}) });
    const r = await probeCertificate({ host: 'app.home.example.com', connectHost: 'traefik', port: 443, connect, now: () => NOW });
    expect(r).toMatchObject({ ok: true, daysLeft: 60, issuer: "Let's Encrypt / R11", isTraefikDefault: false, hostnameMismatch: false });
    expect(seen[0]).toMatchObject({ host: 'traefik', port: 443, servername: 'app.home.example.com', rejectUnauthorized: false });
  });

  test('flags an expired certificate with negative days', () => {
    expect(describeCertificate(cert({ valid_to: inDays(-2) }), 'app.home.example.com', NOW).daysLeft).toBe(-2);
  });

  test("recognises Traefik's default self-signed certificate", () => {
    const r = describeCertificate(
      cert({ subject: { CN: 'TRAEFIK DEFAULT CERT' } as never, issuer: { CN: 'TRAEFIK DEFAULT CERT' } as never, subjectaltname: '' }),
      'app.home.example.com',
      NOW,
    );
    expect(r.isTraefikDefault).toBe(true);
    expect(r.hostnameMismatch).toBe(true);
  });

  test("recognises Let's Encrypt staging", () => {
    expect(describeCertificate(cert({ issuer: { O: "(STAGING) Let's Encrypt", CN: 'Fake LE' } as never }), 'home.example.com', NOW).isStaging).toBe(true);
  });

  test('a connection error or no answer is reported, never thrown', async () => {
    expect(await probeCertificate({ host: 'x.test', connect: fakeConnect({ error: 'ECONNREFUSED' }).connect, now: () => NOW })).toEqual({
      ok: false,
      error: 'ECONNREFUSED',
    });
    const hung = await probeCertificate({ host: 'x.test', connect: fakeConnect({ hang: true }).connect, timeoutMs: 20 });
    expect(hung.ok).toBe(false);
    expect(hung.error).toContain('20 ms');
  });

  test('wildcards cover exactly one label', () => {
    expect(certNameMatches('*.home.example.com', 'app.home.example.com')).toBe(true);
    expect(certNameMatches('*.home.example.com', 'home.example.com')).toBe(false);
    expect(certNameMatches('*.home.example.com', 'a.b.home.example.com')).toBe(false);
  });
});
