import { describe, expect, it } from 'vitest';

import { isSecretKey, newRedactionContext, redactConfig, redactDeep, redactForDisplay, redactText } from '../lib/redact';
import { FIXTURE_CONFIG, FIXTURE_TEXT, PLANTED } from './fixtures/redaction-fixture';

const survivors = (out: string) => Object.entries(PLANTED).filter(([, v]) => out.includes(v)).map(([k]) => k);

describe('redaction (spec 016, SC-004)', () => {
  it('plants at least ten distinct secret forms', () => {
    expect(Object.keys(PLANTED).length).toBeGreaterThanOrEqual(10);
  });

  it('removes every planted secret from config + free text, leaving context intact', () => {
    const { values, ctx } = redactConfig(FIXTURE_CONFIG);
    const text = redactText(FIXTURE_TEXT, ctx);
    const all = JSON.stringify(values) + '\n' + text;
    expect(survivors(all)).toEqual([]);
    // Non-secret context survives.
    expect(values.HOLA_DOMAIN).toBe('apps.example.test');
    expect(values.HOLA_AUTH_MODE).toBe('authentik');
    expect(text).toContain('gitea-ab12cd34');
    expect(text).toContain('registry.example.test');
    // Every removal is marked, and counted.
    expect(text).toContain('[REDACTED:');
    expect(values.HOLA_API_KEY).toBe('[REDACTED:key]');
    expect(Object.values(ctx.counts).reduce((a, b) => a + (b ?? 0), 0)).toBeGreaterThanOrEqual(10);
  });

  it('catches secrets by shape even when the value was never seen', () => {
    const out = redactForDisplay(FIXTURE_TEXT);
    for (const k of ['bearerOnly', 'jwt', 'urlPassword', 'cookie', 'flowToken', 'privateKeyBody', 'awsAccessKeyId', 'paramSecret'] as const) {
      expect(out).not.toContain(PLANTED[k]);
    }
  });

  it('is idempotent', () => {
    const { ctx } = redactConfig(FIXTURE_CONFIG);
    const once = redactText(FIXTURE_TEXT, ctx);
    const twice = redactText(once, newRedactionContext(ctx.knownSecrets));
    expect(twice).toBe(once);
  });

  it('deep-redacts JSON, blanking secret-named keys', () => {
    const { ctx } = redactConfig(FIXTURE_CONFIG);
    const out = redactDeep({ job: { error: `bad ${PLANTED.apiKey}` }, nested: [{ password: 'hunter2hunter2' }], version: '1.2.3' }, ctx);
    expect(JSON.stringify(out)).not.toContain(PLANTED.apiKey);
    expect(JSON.stringify(out)).not.toContain('hunter2hunter2');
    expect(out.version).toBe('1.2.3');
  });

  it('classifies secret config keys', () => {
    for (const k of ['HOLA_API_KEY', 'HOLA_TOKEN', 'CF_DNS_API_TOKEN', 'AWS_SECRET_ACCESS_KEY', 'AWS_ACCESS_KEY_ID', 'TRAEFIK_DASHBOARD_PASSWORD', 'AUTHENTIK_SECRET_KEY', 'PG_PASS']) {
      expect(isSecretKey(k)).toBe(true);
    }
    for (const k of ['HOLA_DOMAIN', 'HOLA_BASE_DOMAIN', 'HOLA_AUTH_MODE', 'ACME_DNS_PROVIDER', 'HOLA_OIDC_CLIENT_ID', 'TRAEFIK_DASHBOARD_USER']) {
      expect(isSecretKey(k)).toBe(false);
    }
  });

  it('does not redact short values by value (only by key)', () => {
    const { values, ctx } = redactConfig({ DB_PASSWORD: 'admin', HOLA_DOMAIN: 'admin.example.test' });
    expect(values.DB_PASSWORD).toBe('[REDACTED:key]');
    expect(redactText('user admin logged in', ctx)).toBe('user admin logged in');
  });

  // Review of spec 016: forms that used to pass through untouched.
  describe('bypass forms', () => {
    const SECRET = 'hunter2-s3cret-value';
    const basic = Buffer.from(`admin:${SECRET}`).toString('base64');
    const ghToken = `ghp_${'A1b2C3d4'.repeat(5)}`;
    const tsKey = `tskey-auth-k${SECRET.replace(/-/g, '')}CNTRL-${SECRET.replace(/-/g, '')}`;
    // [name, text, the part that must not survive]
    const cases: Array<[string, string, string]> = [
      ['JSON key/value', `upstream said {"password":"${SECRET}","user":"admin"}`, SECRET],
      ['JSON quoted inside a string', `error: "{\\"client_secret\\":\\"${SECRET}\\"}"`, SECRET],
      ['quoted value with spaces', `password: "${SECRET} with spaces"`, SECRET],
      ['Authorization: Basic', `Authorization: Basic ${basic}`, basic],
      ['Authorization: token', `authorization: token ${SECRET}`, SECRET],
      ['short bearer inside Authorization', `Authorization: Bearer ${SECRET.slice(0, 6)}`, SECRET.slice(0, 6)],
      ['empty URL user', `redis://:${SECRET}@redis:6379/0`, SECRET],
      ['@ inside a URL password', `postgres://hola:${SECRET}@x@db:5432/hola`, SECRET],
      ['truncated private key', `-----BEGIN OPENSSH PRIVATE KEY-----\n${SECRET}\n(message truncated)`, SECRET],
      ['GitHub token', ghToken, ghToken],
      ['Tailscale auth key', tsKey, tsKey],
      ['Authentik session cookie outside a header', `authentik_session=${SECRET}; Path=/`, SECRET],
    ];
    for (const [name, text, secretPart] of cases) {
      it(`removes the secret: ${name}`, () => {
        const out = redactForDisplay(text);
        expect(out).not.toContain(secretPart);
        expect(out).toContain('[REDACTED:');
        expect(redactForDisplay(out)).toBe(out); // still idempotent
      });
    }

    it('keeps the surrounding text of a redacted URL', () => {
      expect(redactForDisplay(`postgres://hola:${SECRET}@x@db:5432/hola`)).toBe('postgres://[REDACTED:userinfo]@db:5432/hola');
      expect(redactForDisplay('{"password":"' + SECRET + '","user":"admin"}')).toBe('{"password":"[REDACTED:param]","user":"admin"}');
    });

    it('removes a known secret that was percent-encoded or JSON-escaped', () => {
      const secret = 'hk_live_a+b/c=d?e&f"g';
      const { ctx } = redactConfig({ HOLA_API_KEY: secret });
      const out = redactText(
        `url ?k=${encodeURIComponent(secret)} json ${JSON.stringify(secret)} slashed ${JSON.stringify(secret).replace(/\//g, '\\/')}`,
        ctx,
      );
      expect(out).not.toContain(encodeURIComponent(secret));
      expect(out).not.toContain(JSON.stringify(secret).slice(1, -1));
      expect(out).not.toContain('hk_live_a+b');
    });

    it('blanks an Authorization header value in JSON by its key', () => {
      const out = redactDeep({ headers: { Authorization: `Basic ${SECRET}` } }, newRedactionContext());
      expect(JSON.stringify(out)).not.toContain(SECRET);
      for (const k of ['TS_AUTHKEY', 'HOLA_BACKUP_PASSPHRASE', 'AUTHORIZATION']) expect(isSecretKey(k)).toBe(true);
    });
  });
});


describe('mcp-token rule (spec 002 slice 05, D05-13)', () => {
  const secret = 'A'.repeat(43);
  const token = `hola_mcp_abcdefghijkl_${secret}`;
  const redacted = (text: string) => {
    const ctx = newRedactionContext([]);
    return { out: redactText(text, ctx), ctx };
  };

  it('redacts a well-formed token and counts it under mcp-token', () => {
    const { out, ctx } = redacted(`the token is ${token} end`);
    expect(out).toBe('the token is [REDACTED:mcp-token] end');
    expect(ctx.counts['mcp-token']).toBe(1);
  });

  it('redacts a truncated hola_mcp_ run', () => {
    const { out } = redacted('copied hola_mcp_abcdefghijkl_AAAA then stopped');
    expect(out).not.toContain('AAAA');
    expect(out).toContain('[REDACTED:mcp-token]');
    expect(redacted('prefix hola_mcp_ only').out).toContain('[REDACTED:mcp-token]');
  });

  it('redacts the token inside an X-API-Key header', () => {
    const { out, ctx } = redacted(`X-API-Key: ${token}`);
    expect(out).toBe('X-API-Key: [REDACTED:mcp-token]');
    expect(ctx.counts['mcp-token']).toBe(1);
  });

  it('redacts the token inside JSON and with percent-encoded underscores', () => {
    expect(redacted(JSON.stringify({ header: { 'x-api-key': token } })).out).not.toContain(secret);
    const encoded = redacted(`?k=hola%5Fmcp%5Fabcdefghijkl%5F${secret}`).out;
    expect(encoded).not.toContain(secret);
    expect(encoded).toContain('[REDACTED:mcp-token]');
  });

  it('redacts the token after a percent-escape or an underscore (no word boundary there)', () => {
    for (const text of [
      `GET /x?auth=Bearer%20${token}`,
      `next=%2Fcb%3Fk%3D${token}`,
      `body=%22${token}%22`,
      `x_${token}`,
      `1${token}`,
    ]) {
      const out = redacted(text).out;
      expect(out).not.toContain(secret);
      expect(out).toContain('[REDACTED:mcp-token]');
    }
  });

  it('is idempotent and leaves ordinary text alone', () => {
    const once = redacted(`a ${token} b`).out;
    expect(redacted(once).out).toBe(once);
    expect(redacted('mcp is not a token; hola_mcp-gateway is a name').out).toContain('mcp is not a token');
  });
});
