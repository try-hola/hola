/**
 * Spec 023: the grandfather list is frozen data. From the first Hola release that
 * ships it, this hash must never change: no entry can ever be added.
 *
 * Until that release the list is provisional and is regenerated once, after the
 * catalog's attesting publish workflow is merged, updating this hash in the same
 * commit.
 */

import { describe, expect, test } from 'bun:test';
import { createHash } from 'crypto';
import { GRANDFATHERED_OFFICIAL_BUNDLES } from '@hola/shared';
import { OFFICIAL_NAMESPACE } from '../../config/official-trust';

const PINNED = '8be2a4caf8be4280791d0cdf4234550a4383c56529704ee7af3c1bf57f8ac90f';

describe('grandfathered official bundles', () => {
  test('the list is the pinned one', () => {
    const canonical = GRANDFATHERED_OFFICIAL_BUNDLES.map((e) => ({ ref: e.ref, version: e.version, digest: e.digest }));
    expect(createHash('sha256').update(JSON.stringify(canonical)).digest('hex')).toBe(PINNED);
  });

  test('every entry is an official, digest-pinned, unique reference tagged with its version', () => {
    expect(GRANDFATHERED_OFFICIAL_BUNDLES.length).toBeGreaterThan(0);
    for (const e of GRANDFATHERED_OFFICIAL_BUNDLES) {
      expect(e.ref.startsWith(OFFICIAL_NAMESPACE)).toBe(true);
      expect(e.ref.endsWith(`:${e.version}`)).toBe(true);
      expect(e.digest).toMatch(/^sha256:[0-9a-f]{64}$/);
      expect(Object.keys(e)).toEqual(['ref', 'version', 'digest']);
    }
    const refs = GRANDFATHERED_OFFICIAL_BUNDLES.map((e) => e.ref);
    expect(new Set(refs).size).toBe(refs.length);
  });
});
