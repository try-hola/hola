/**
 * Carry-forward merge for the promote (upgrade) path — `mergeUpgradeAppEnv`.
 *
 * The route (server.ts, POST /api/deployments/:id/promote) builds a draft for
 * the target version and then merges the deployment's current config onto it.
 * This pins what that merge does with each class of key, in particular the one
 * that broke real upgrades (#458): a generated secret the NEW version
 * introduces.
 */

import { describe, test, expect } from 'bun:test';
import type { AppEnvVar } from '@hola/shared';

import {
  autoDetectedSeedValues,
  isUntouchedAutoDetected,
  mergeUpgradeAppEnv,
  splitRestoreEnvRecord,
} from '../../services/core/upgrade-env';

const env = (over: Partial<AppEnvVar> & { key: string }): AppEnvVar => ({
  value: '',
  isSecret: false,
  ...over,
});

describe('mergeUpgradeAppEnv', () => {
  test("the operator's existing value wins over the new version's default", () => {
    const merged = mergeUpgradeAppEnv([env({ key: 'TZ', value: 'UTC' })], { TZ: 'America/New_York' });
    expect(merged[0].value).toBe('America/New_York');
  });

  test("an empty carried value is still the operator's choice, not a gap to fill", () => {
    const merged = mergeUpgradeAppEnv([env({ key: 'MOTD', value: 'hello' })], { MOTD: '' });
    expect(merged[0].value).toBe('');
  });

  test('a generated secret the new version introduces is minted, not refused (#458)', () => {
    // calibre-web 1.2.x added OPDS_BYPASS_PASSWORD (isSecret + generate) to a
    // package whose installs predate the key. Before this, every existing
    // install failed to upgrade with "OPDS/Kobo access password is required".
    const merged = mergeUpgradeAppEnv(
      [env({ key: 'OPDS_BYPASS_PASSWORD', isSecret: true, generate: { kind: 'hex', length: 16 } })],
      { TZ: 'UTC' },
    );
    expect(merged[0].value).toMatch(/^[0-9a-f]{32}$/);
  });

  test('a carried generated secret is NOT re-minted — rotating it silently would break readers', () => {
    const merged = mergeUpgradeAppEnv(
      [env({ key: 'OPDS_BYPASS_PASSWORD', isSecret: true, generate: { kind: 'hex', length: 16 } })],
      { OPDS_BYPASS_PASSWORD: 'the-existing-one' },
    );
    expect(merged[0].value).toBe('the-existing-one');
  });

  test('two generated keys get two different values', () => {
    const merged = mergeUpgradeAppEnv(
      [
        env({ key: 'A', isSecret: true, generate: { kind: 'hex', length: 16 } }),
        env({ key: 'B', isSecret: true, generate: { kind: 'hex', length: 16 } }),
      ],
      {},
    );
    expect(merged[0].value).not.toBe(merged[1].value);
  });

  test('a new version default the deployment has never seen rides through untouched', () => {
    const merged = mergeUpgradeAppEnv([env({ key: 'NEW_FLAG', value: 'on' })], {});
    expect(merged[0].value).toBe('on');
  });

  test('a required key with real-world meaning is still left empty for finalize to reject', () => {
    // No `generate` recipe: an API token or an email address must not be
    // fabricated, so the upgrade must still stop and name it.
    const merged = mergeUpgradeAppEnv([env({ key: 'SMTP_FROM', isSecret: false })], {});
    expect(merged[0].value).toBe('');
  });

  test('every other field of the entry is preserved', () => {
    const merged = mergeUpgradeAppEnv(
      [env({ key: 'PW', isSecret: true, label: 'Password', description: 'why', generate: { kind: 'hex', length: 8 } })],
      {},
    );
    expect(merged[0]).toMatchObject({ key: 'PW', isSecret: true, label: 'Password', description: 'why' });
  });

  // Slice 06 (Owner Decisions Pending 12, option (A)): `upgradeValue`.
  test('upgradeValue: a key the running release did not declare gets it instead of the default', () => {
    const merged = mergeUpgradeAppEnv([env({ key: 'MODE', value: 'gateway-only', upgradeValue: 'direct' })], {
      OTHER: 'x',
    });
    expect(merged[0].value).toBe('direct');
  });

  test('upgradeValue: a key the running release declared keeps its own value, even empty', () => {
    expect(
      mergeUpgradeAppEnv([env({ key: 'MODE', value: 'gateway-only', upgradeValue: 'direct' })], {
        MODE: 'gateway-only',
      })[0].value,
    ).toBe('gateway-only');
    expect(
      mergeUpgradeAppEnv([env({ key: 'MODE', value: 'gateway-only', upgradeValue: 'direct' })], { MODE: '' })[0].value,
    ).toBe('');
  });

  test('upgradeValue: a key without the field behaves exactly as before (default rides through)', () => {
    expect(mergeUpgradeAppEnv([env({ key: 'MODE', value: 'gateway-only' })], {})[0].value).toBe('gateway-only');
  });

  test('upgradeValue: only the keys that declare it change; a sibling default does not', () => {
    const merged = mergeUpgradeAppEnv(
      [env({ key: 'A', value: 'closed', upgradeValue: 'open' }), env({ key: 'B', value: 'closed' })],
      {},
    );
    expect(merged.map((m) => m.value)).toEqual(['open', 'closed']);
  });

  test('upgradeValue: an empty string is a value the owner of the bundle can choose', () => {
    expect(mergeUpgradeAppEnv([env({ key: 'A', value: 'x', upgradeValue: '' })], {})[0].value).toBe('');
  });
});

// hola#770: a value remembered from an earlier release (the key was dropped by a rollback or an
// upgrade to a release that did not declare it) outranks `upgradeValue` and the fresh default.
describe('mergeUpgradeAppEnv — remembered values (#770)', () => {
  const MODE = env({
    key: 'OMNIGRAPH_MCP_DIRECT_ROUTE',
    type: 'enum',
    value: 'gateway-only',
    upgradeValue: 'direct',
    options: [{ value: 'gateway-only' }, { value: 'direct' }],
  });

  test('a remembered value wins over upgradeValue', () => {
    const merged = mergeUpgradeAppEnv([MODE], { TZ: 'UTC' }, { OMNIGRAPH_MCP_DIRECT_ROUTE: 'gateway-only' });
    expect(merged[0].value).toBe('gateway-only');
  });

  test('a remembered value wins over the fresh default', () => {
    const merged = mergeUpgradeAppEnv([env({ key: 'TZ', value: 'UTC' })], {}, { TZ: 'Europe/Paris' });
    expect(merged[0].value).toBe('Europe/Paris');
  });

  test('a remembered value that no longer validates falls back to upgradeValue', () => {
    const merged = mergeUpgradeAppEnv([MODE], {}, { OMNIGRAPH_MCP_DIRECT_ROUTE: 'closed' });
    expect(merged[0].value).toBe('direct');
  });

  test('an invalid remembered value on a key without upgradeValue falls back to the default', () => {
    const merged = mergeUpgradeAppEnv(
      [env({ key: 'PORTISH', type: 'integer', value: '8080', min: 1, max: 9999 })],
      {},
      { PORTISH: '70000' },
    );
    expect(merged[0].value).toBe('8080');
  });

  test('an empty remembered value for a required key does not validate and falls back', () => {
    const merged = mergeUpgradeAppEnv(
      [env({ key: 'SMTP_FROM', value: 'a@b.c', required: true })],
      {},
      { SMTP_FROM: '' },
    );
    expect(merged[0].value).toBe('a@b.c');
  });

  test('no remembered value → upgradeValue, as before', () => {
    expect(mergeUpgradeAppEnv([MODE], { TZ: 'UTC' }, {})[0].value).toBe('direct');
    expect(mergeUpgradeAppEnv([MODE], { TZ: 'UTC' })[0].value).toBe('direct');
  });

  test("the running release's own value still wins over a remembered one", () => {
    const merged = mergeUpgradeAppEnv(
      [MODE],
      { OMNIGRAPH_MCP_DIRECT_ROUTE: 'direct' },
      { OMNIGRAPH_MCP_DIRECT_ROUTE: 'gateway-only' },
    );
    expect(merged[0].value).toBe('direct');
  });

  test('a remembered generated secret is reused, not re-minted', () => {
    const merged = mergeUpgradeAppEnv(
      [env({ key: 'TOKEN', isSecret: true, generate: { kind: 'hex', length: 16 } })],
      {},
      { TOKEN: 'the-earlier-one' },
    );
    expect(merged[0].value).toBe('the-earlier-one');
  });

  test('a remembered value for a key the new release does not declare is not emitted', () => {
    const merged = mergeUpgradeAppEnv(
      [env({ key: 'TZ', value: 'UTC' })],
      {},
      { OMNIGRAPH_MCP_DIRECT_ROUTE: 'gateway-only' },
    );
    expect(merged.map((m) => m.key)).toEqual(['TZ']);
  });
});

describe('isUntouchedAutoDetected (#781)', () => {
  const compose = [
    'services:',
    '  app:',
    '    image: example/app:1.0.0',
    '    environment:',
    '      TOKENS_JSON: \'{"admin":"${TOKEN}"}\'',
    "      PUBLIC_URL: 'https://files.${HOLA_BASE_DOMAIN}'",
    '',
  ].join('\n');
  const seeded = autoDetectedSeedValues(compose, 'example.test');

  test("a harvested row still at its bundle value is the bundle's", () => {
    expect(
      isUntouchedAutoDetected(env({ key: 'TOKENS_JSON', value: '{"admin":"${TOKEN}"}', autoDetected: true }), seeded),
    ).toBe(true);
  });

  test('a harvested row the operator changed is theirs', () => {
    expect(
      isUntouchedAutoDetected(env({ key: 'TOKENS_JSON', value: '{"admin":"x"}', autoDetected: true }), seeded),
    ).toBe(false);
  });

  test("a manifest-declared row is never the bundle's, even at the same value", () => {
    expect(isUntouchedAutoDetected(env({ key: 'TOKENS_JSON', value: '{"admin":"${TOKEN}"}' }), seeded)).toBe(false);
  });

  test('a harvested row the operator set is theirs, even at the bundle value (hola#781 provenance)', () => {
    expect(
      isUntouchedAutoDetected(
        env({ key: 'TOKENS_JSON', value: '{"admin":"${TOKEN}"}', autoDetected: true, operatorSet: true }),
        seeded,
      ),
    ).toBe(false);
  });

  test('the base domain counts both as harvested and as a draft resolves it', () => {
    const row = (value: string) => env({ key: 'PUBLIC_URL', value, autoDetected: true });
    expect(isUntouchedAutoDetected(row('https://files.${HOLA_BASE_DOMAIN}'), seeded)).toBe(true);
    expect(isUntouchedAutoDetected(row('https://files.example.test'), seeded)).toBe(true);
    expect(isUntouchedAutoDetected(row('https://files.other.test'), seeded)).toBe(false);
  });
});

describe('mergeUpgradeAppEnv — untouched harvested values (#781)', () => {
  const harvested = { DB_PASSWORD: 'changeme' };

  test('a key the new release declares keeps the running harvested value instead of a minted secret', () => {
    const entry: AppEnvVar = {
      key: 'DB_PASSWORD',
      value: '',
      isSecret: true,
      required: true,
      generate: { kind: 'hex', length: 32 },
    };
    expect(mergeUpgradeAppEnv([entry], {}, {}, harvested)[0]?.value).toBe('changeme');
  });

  test('a key the new release still harvests takes the new bundle value', () => {
    const entry: AppEnvVar = { key: 'DB_PASSWORD', value: 'changed', isSecret: true, autoDetected: true };
    expect(mergeUpgradeAppEnv([entry], {}, {}, harvested)[0]?.value).toBe('changed');
  });

  test('a running value the new spec refuses falls through to the usual cases', () => {
    const entry: AppEnvVar = {
      key: 'DB_PASSWORD',
      value: '',
      isSecret: true,
      upgradeValue: 'abcdefgh1',
      pattern: '^[a-z0-9]{9,}$',
    };
    expect(mergeUpgradeAppEnv([entry], {}, {}, harvested)[0]?.value).toBe('abcdefgh1');
  });

  test("the operator's carried value still wins", () => {
    const entry: AppEnvVar = { key: 'DB_PASSWORD', value: '', isSecret: true };
    expect(mergeUpgradeAppEnv([entry], { DB_PASSWORD: 'mine' }, {}, harvested)[0]?.value).toBe('mine');
  });
});

describe('mergeUpgradeAppEnv — edit provenance (#781)', () => {
  test('a carried value the operator set keeps its mark; one they did not set stays unmarked', () => {
    const merged = mergeUpgradeAppEnv(
      [env({ key: 'LOG_LEVEL', value: 'debug', autoDetected: true }), env({ key: 'TZ', value: 'UTC' })],
      { LOG_LEVEL: 'info', TZ: 'Europe/Paris' },
      {},
      {},
      new Set(['LOG_LEVEL']),
    );
    expect(merged).toEqual([
      env({ key: 'LOG_LEVEL', value: 'info', autoDetected: true, operatorSet: true }),
      env({ key: 'TZ', value: 'Europe/Paris' }),
    ]);
  });

  test('a remembered value the operator set keeps its mark', () => {
    const merged = mergeUpgradeAppEnv([env({ key: 'MODE', value: 'a' })], {}, { MODE: 'b' }, {}, new Set(['MODE']));
    expect(merged[0]).toEqual(env({ key: 'MODE', value: 'b', operatorSet: true }));
  });

  test("values Hola writes are never marked, whatever the new draft's row claims", () => {
    const merged = mergeUpgradeAppEnv(
      [
        env({ key: 'UP', value: 'fresh', upgradeValue: 'kept', operatorSet: true }),
        env({ key: 'GEN', value: '', isSecret: true, generate: { kind: 'hex', length: 16 } }),
        env({ key: 'DECLARED', value: '', isSecret: true, generate: { kind: 'hex', length: 16 } }),
        env({ key: 'PLAIN', value: 'default', operatorSet: true }),
      ],
      {},
      {},
      { DECLARED: 'running' },
      new Set(['UP', 'GEN', 'DECLARED', 'PLAIN']),
    );
    expect(merged.map((m) => [m.key, m.value, m.operatorSet])).toEqual([
      ['UP', 'kept', undefined],
      ['GEN', merged[1]?.value, undefined],
      ['DECLARED', 'running', undefined],
      ['PLAIN', 'default', undefined],
    ]);
    expect(merged.every((m) => !Object.prototype.hasOwnProperty.call(m, 'operatorSet'))).toBe(true);
  });
});

describe('splitRestoreEnvRecord (#784)', () => {
  const record = { LOG_LEVEL: 'info', CACHE_MODE: 'fifo', DB_PASSWORD: 'changeme', SECRET: 'abc' };
  // The source release's untouched harvested rows (`ActiveConfig.harvestedAppEnv`).
  const sourceHarvested = { LOG_LEVEL: 'info', CACHE_MODE: 'lru', DB_PASSWORD: 'changeme', RETAINED: 'x' };

  test('an unmarked value equal to the source release untouched value is harvested; others are carried', () => {
    expect(splitRestoreEnvRecord(record, new Set(), sourceHarvested)).toEqual({
      carried: { CACHE_MODE: 'fifo', SECRET: 'abc' },
      harvested: { LOG_LEVEL: 'info', DB_PASSWORD: 'changeme' },
    });
  });

  test('a key the record marks is carried, whatever the source release says', () => {
    const { carried, harvested } = splitRestoreEnvRecord(record, new Set(['LOG_LEVEL']), sourceHarvested);
    expect(carried.LOG_LEVEL).toBe('info');
    expect(harvested).not.toHaveProperty('LOG_LEVEL');
  });

  test('with nothing known about the source release, every value is carried', () => {
    expect(splitRestoreEnvRecord(record, new Set())).toEqual({ carried: record, harvested: {} });
  });

  test('through the merge: the new default applies, and a key the new bundle declares keeps the running value', () => {
    const { carried, harvested } = splitRestoreEnvRecord(record, new Set(['CACHE_MODE']), sourceHarvested);
    const merged = mergeUpgradeAppEnv(
      [
        env({ key: 'LOG_LEVEL', value: 'warn', autoDetected: true }),
        env({ key: 'CACHE_MODE', value: 'arc', autoDetected: true }),
        // Bundle N+1 turns the harvested literal into a declared, generated secret (case 1').
        env({ key: 'DB_PASSWORD', isSecret: true, required: true, generate: { kind: 'hex', length: 32 } }),
        env({ key: 'SECRET', isSecret: true, generate: { kind: 'hex' } }),
      ],
      carried,
      {},
      harvested,
      new Set(['CACHE_MODE']),
    );
    expect(merged.map((e) => [e.key, e.value, e.operatorSet])).toEqual([
      ['LOG_LEVEL', 'warn', undefined],
      ['CACHE_MODE', 'fifo', true],
      ['DB_PASSWORD', 'changeme', undefined],
      ['SECRET', 'abc', undefined],
    ]);
  });
});
