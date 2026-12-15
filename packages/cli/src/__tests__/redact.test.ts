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
});
