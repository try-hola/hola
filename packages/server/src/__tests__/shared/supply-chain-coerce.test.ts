import { describe, expect, test } from 'bun:test';
import { coerceScanSummary } from '@hola/shared';
import { APP_REF, hexDigest, scanSummary, summaryImage } from '../bundles/fixtures/supply-chain';

const DIGEST = hexDigest('b');
const image = () => summaryImage('app', APP_REF, 'linux/amd64');
const withImage = (over: Record<string, unknown>) => scanSummary(DIGEST, { images: [{ ...image(), ...over }] });

describe('coerceScanSummary', () => {
  test('keeps a valid summary, without the schema, bundle and gate', () => {
    const view = coerceScanSummary(scanSummary(DIGEST))!;
    expect(Object.keys(view)).toEqual(['scanner', 'db', 'scannedAt', 'images', 'waivers']);
    expect(view.images[0]!.fixableIds).toEqual({ critical: [], high: ['CVE-2026-0001'] });
  });

  const without = (key: string) => {
    const i: Record<string, unknown> = image();
    delete i[key];
    return scanSummary(DIGEST, { images: [i] });
  };

  test.each([
    ['fixable exceeds the count', withImage({ fixable: { critical: 1, high: 1 } })],
    ['ids without a fixable finding', withImage({ fixableIds: { critical: ['CVE-2026-9'], high: ['CVE-2026-1'] } })],
    ['a fixable finding without ids', withImage({ fixableIds: { critical: [], high: [] } })],
    ['a negative count', withImage({ counts: { critical: -1, high: 2, medium: 0, low: 0, unknown: 0 } })],
    ['a missing image field', without('platform')],
    ['free text where an id belongs', withImage({ fixableIds: { critical: [], high: ['A remote attacker can…'] } })],
    ['an extra advisory description', withImage({ description: 'details' })],
    ['a wrong schema id', scanSummary(DIGEST, { schema: 'https://example.test/v2' })],
    ['a failing gate', scanSummary(DIGEST, { gate: { result: 'fail', blocking: [] } })],
    ['not an object', 'text'],
  ])('drops the whole summary: %s', (_label, raw) => {
    expect(coerceScanSummary(raw)).toBeUndefined();
  });
});

// Contract amendment A1 (scan-summary.md): an applied waiver may carry the
// reviewed reason and tracking issue. Optional; malformed drops the summary.
describe('coerceScanSummary: waiver reason and issue', () => {
  const REASON = 'Upstream fix is pending in the next minor release.';
  const ISSUE = 'https://github.com/try-hola/apps/issues/281';
  const base = { id: 'CVE-2026-0002', repository: 'ghcr.io/example/app', expires: '2027-01-21' };
  const withWaiver = (over: Record<string, unknown>) => scanSummary(DIGEST, { waivers: [{ ...base, ...over }] });

  test('a summary without them (every summary attested before the amendment) is kept as before', () => {
    const view = coerceScanSummary(scanSummary(DIGEST))!;
    expect(view.waivers).toEqual([base]);
    expect(Object.keys(view.waivers[0]!)).toEqual(['id', 'repository', 'expires']);
  });

  test('a summary with them keeps both', () => {
    expect(coerceScanSummary(withWaiver({ reason: REASON, issue: ISSUE }))!.waivers).toEqual([
      { ...base, reason: REASON, issue: ISSUE },
    ]);
    expect(coerceScanSummary(withWaiver({ reason: REASON }))!.waivers).toEqual([{ ...base, reason: REASON }]);
    expect(coerceScanSummary(withWaiver({ issue: ISSUE }))!.waivers).toEqual([{ ...base, issue: ISSUE }]);
    // The bounds are the waiver schema's: 20 and 500 characters (code points).
    expect(coerceScanSummary(withWaiver({ reason: 'x'.repeat(20) }))).toBeDefined();
    expect(coerceScanSummary(withWaiver({ reason: '\u{1F512}'.repeat(500) }))).toBeDefined();
  });

  test.each([
    ['a reason over 500 characters', { reason: 'x'.repeat(501) }],
    ['a reason under 20 characters', { reason: 'too short' }],
    ['a reason that is not a string', { reason: 42 }],
    ['a null reason', { reason: null }],
    ['a reason with a newline', { reason: `${REASON}\nsecond line` }],
    ['a reason with a terminal escape', { reason: `${REASON}\u001b[2J` }],
    ['an issue outside try-hola', { issue: 'https://github.com/someone-else/apps/issues/1' }],
    ['an issue on another host', { issue: 'https://github.com.example.test/try-hola/apps/issues/1' }],
    ['an issue over http', { issue: 'http://github.com/try-hola/apps/issues/1' }],
    ['a javascript: issue', { issue: 'javascript:alert(1)//https://github.com/try-hola/' }],
    ['an issue with whitespace', { issue: `${ISSUE} x` }],
    ['an issue over 200 characters', { issue: `${ISSUE}#${'x'.repeat(200)}` }],
    ['an issue that is not a string', { issue: ['https://github.com/try-hola/apps/issues/1'] }],
    ['another extra waiver key', { owner: '@someone' }],
  ])('drops the whole summary: %s', (_label, over) => {
    expect(coerceScanSummary(withWaiver(over))).toBeUndefined();
  });
});

// Contract amendment A2 (spec 024): an applied waiver may say the finding cannot
// affect the app, and the summary may carry a KEV record. Optional; malformed drops it.
describe('coerceScanSummary: notAffected and the KEV record', () => {
  const base = { id: 'CVE-2026-0002', repository: 'ghcr.io/example/app', expires: '2027-01-21' };
  const KEV = {
    catalogVersion: '2026.12.22',
    dateReleased: '2026-12-22T17:01:55.6349Z',
    sha256: 'a'.repeat(64),
    exploited: ['CVE-2026-0002'],
  };

  test('summaries without them are kept exactly as before', () => {
    const view = coerceScanSummary(scanSummary(DIGEST))!;
    expect('kev' in view).toBe(false);
    expect(Object.keys(view.waivers[0]!)).toEqual(['id', 'repository', 'expires']);
  });

  test('a summary with them keeps both', () => {
    const view = coerceScanSummary(
      scanSummary(DIGEST, { waivers: [{ ...base, notAffected: 'vulnerable_code_not_in_execute_path' }], kev: KEV }),
    )!;
    expect(view.waivers[0]!.notAffected).toBe('vulnerable_code_not_in_execute_path');
    expect(view.kev).toEqual(KEV);
    expect(coerceScanSummary(scanSummary(DIGEST, { kev: { ...KEV, exploited: [] } }))!.kev!.exploited).toEqual([]);
    expect(coerceScanSummary(scanSummary(DIGEST, { kev: { ...KEV, dateReleased: '2026-12-22' } }))).toBeDefined();
  });

  test.each([
    ['an unknown justification', { waivers: [{ ...base, notAffected: 'not_relevant' }] }],
    ['a justification that is not a string', { waivers: [{ ...base, notAffected: true }] }],
    ['a KEV record that is not an object', { kev: 'yes' }],
    ['a KEV record with a bad digest', { kev: { ...KEV, sha256: 'xyz' } }],
    ['a KEV record with free text as an id', { kev: { ...KEV, exploited: ['A remote attacker…'] } }],
    ['a KEV record with a duplicate id', { kev: { ...KEV, exploited: ['CVE-1', 'CVE-1'] } }],
    ['a KEV record whose ids are not a list', { kev: { ...KEV, exploited: 'CVE-1' } }],
    ['a KEV record with an extra key', { kev: { ...KEV, note: 'details' } }],
    ['a KEV record missing its date', { kev: { ...KEV, dateReleased: undefined } }],
    ['a KEV record with a date that is not one', { kev: { ...KEV, dateReleased: 'yesterday' } }],
    ['a KEV record with a bad catalog version', { kev: { ...KEV, catalogVersion: 'v 1' } }],
  ])('drops the whole summary: %s', (_label, over) => {
    expect(coerceScanSummary(scanSummary(DIGEST, over))).toBeUndefined();
  });
});
