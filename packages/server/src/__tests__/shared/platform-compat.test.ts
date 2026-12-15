/**
 * Platform compatibility (spec 015, hola#417): the pure verdict in
 * `@hola/shared` and the server's running-version resolution + refusal.
 */
import { describe, test, expect, afterEach } from 'bun:test';

import { checkPlatformCompat, isValidHolaVersion } from '@hola/shared';

import {
  assertPlatformCompat,
  packageVersionReadsForTests,
  runningHolaVersion,
  setRunningHolaVersionForTests,
  platformCompatFor,
} from '../../services/core/platform-compat';
import { ValidationError } from '../../middleware/error-mapping';

describe('checkPlatformCompat', () => {
  test('no floor is always compatible — existing bundles are untouched', () => {
    expect(checkPlatformCompat('0.1.0', undefined)).toEqual({ ok: true });
    expect(checkPlatformCompat('unknown', undefined)).toEqual({ ok: true });
    expect(checkPlatformCompat('0.1.0', '')).toEqual({ ok: true });
  });

  test('equal and newer hosts pass; older hosts are refused', () => {
    expect(checkPlatformCompat('0.11.0', '0.11.0').ok).toBe(true);
    expect(checkPlatformCompat('0.12.1', '0.11.0').ok).toBe(true);
    const r = checkPlatformCompat('0.10.9', '0.11.0');
    expect(r.ok).toBe(false);
    if (r.ok) throw new Error('unreachable');
    expect(r.code).toBe('hola-version-too-old');
    expect(r.required).toBe('0.11.0');
    expect(r.running).toBe('0.10.9');
    expect(r.message).toContain('0.11.0');
    expect(r.message).toContain('0.10.9');
  });

  test('a prerelease host is OLDER than the release it precedes', () => {
    expect(checkPlatformCompat('0.11.0-rc.18', '0.11.0').ok).toBe(false);
    expect(checkPlatformCompat('0.11.0-rc.18', '0.11.0-rc.18').ok).toBe(true);
    // Numeric prerelease identifiers compare numerically.
    expect(checkPlatformCompat('0.11.0-rc.10', '0.11.0-rc.9').ok).toBe(true);
    expect(checkPlatformCompat('0.11.0-rc.9', '0.11.0-rc.10').ok).toBe(false);
  });

  test('a hyphen inside the prerelease is part of it, not a truncation point', () => {
    // HOLA_VERSION_PATTERN admits `-` in the prerelease; the whole identifier
    // must be compared, or rc-1 and rc-2 read as equal.
    expect(checkPlatformCompat('0.12.0-rc-1', '0.12.0-rc-2').ok).toBe(false);
    expect(checkPlatformCompat('0.12.0-rc-2', '0.12.0-rc-1').ok).toBe(true);
    expect(checkPlatformCompat('0.12.0-rc-2', '0.12.0-rc-2').ok).toBe(true);
  });

  test('a leading v is accepted on either side', () => {
    expect(checkPlatformCompat('v0.11.0', '0.11.0').ok).toBe(true);
    expect(checkPlatformCompat('0.11.0', 'v0.11.0').ok).toBe(true);
  });

  test('a malformed floor fails CLOSED, never reads as "no floor"', () => {
    for (const bad of ['latest', '0.11', '>=0.11.0', '0.11.0 || 0.12.0', 'eleven']) {
      const r = checkPlatformCompat('9.9.9', bad);
      expect(r.ok).toBe(false);
      if (r.ok) throw new Error('unreachable');
      expect(r.code).toBe('min-hola-version-malformed');
      expect(r.required).toBe(bad);
    }
  });

  test('an unknown or non-version running version fails CLOSED for a floored bundle', () => {
    for (const running of ['unknown', 'latest', '', undefined]) {
      const r = checkPlatformCompat(running, '0.11.0');
      expect(r.ok).toBe(false);
      if (r.ok) throw new Error('unreachable');
      expect(r.code).toBe('hola-version-unknown');
    }
  });

  test('isValidHolaVersion', () => {
    expect(isValidHolaVersion('0.11.0')).toBe(true);
    expect(isValidHolaVersion('v1.2.3-rc.1')).toBe(true);
    expect(isValidHolaVersion('1.2')).toBe(false);
    expect(isValidHolaVersion(11)).toBe(false);
  });
});

describe('runningHolaVersion', () => {
  afterEach(() => setRunningHolaVersionForTests(undefined));

  test('uses HOLA_VERSION when it is a version', () => {
    expect(runningHolaVersion({ HOLA_VERSION: '0.12.0' } as NodeJS.ProcessEnv)).toBe('0.12.0');
  });

  test('an image TAG that is not a version (latest) falls back to the package version', () => {
    const v = runningHolaVersion({ HOLA_VERSION: 'latest' } as NodeJS.ProcessEnv);
    expect(v).not.toBe('latest');
    expect(isValidHolaVersion(v)).toBe(true);
  });

  test('package.json is read at most once, however often the version is asked for (#649)', () => {
    const latest = { HOLA_VERSION: 'latest' } as NodeJS.ProcessEnv;
    const first = runningHolaVersion(latest);
    const reads = packageVersionReadsForTests();
    expect(reads).toBeLessThanOrEqual(1);
    for (let i = 0; i < 50; i++) expect(runningHolaVersion(latest)).toBe(first);
    expect(packageVersionReadsForTests()).toBe(reads);
  });

  test('the test override wins', () => {
    setRunningHolaVersionForTests('0.1.0');
    expect(runningHolaVersion({ HOLA_VERSION: '9.9.9' } as NodeJS.ProcessEnv)).toBe('0.1.0');
    expect(platformCompatFor('0.2.0').ok).toBe(false);
  });
});

describe('assertPlatformCompat', () => {
  function codeOf(fn: () => void): unknown {
    try {
      fn();
    } catch (err) {
      expect(err).toBeInstanceOf(ValidationError);
      return (err as ValidationError).details;
    }
    throw new Error('expected a refusal');
  }

  test('passes silently when compatible or unfloored', () => {
    expect(() => assertPlatformCompat(undefined, { running: '0.1.0' })).not.toThrow();
    expect(() => assertPlatformCompat('0.1.0', { running: '0.1.0' })).not.toThrow();
  });

  test('maps each verdict to a stable details.code with required/running', () => {
    expect(codeOf(() => assertPlatformCompat('0.12.0', { running: '0.11.0' }))).toEqual({
      code: 'HOLA_VERSION_TOO_OLD', required: '0.12.0', running: '0.11.0',
    });
    expect(codeOf(() => assertPlatformCompat('nope', { running: '0.11.0' }))).toMatchObject({ code: 'MIN_HOLA_VERSION_MALFORMED' });
    expect(codeOf(() => assertPlatformCompat('0.1.0', { running: 'unknown' }))).toMatchObject({ code: 'HOLA_VERSION_UNKNOWN' });
  });

  test('names the newest compatible version when the caller knows one', () => {
    const details = codeOf(() => assertPlatformCompat('0.12.0', { running: '0.11.0', newestCompatible: '1.0.0' }));
    expect(details).toMatchObject({ newestCompatible: '1.0.0' });
  });
});
