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
