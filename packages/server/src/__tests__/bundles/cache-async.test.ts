/**
 * #894: the bundle cache can be walked, cleaned and touched on `fs/promises`,
 * with the same entries and the same eviction decisions as the sync walk.
 */
import { describe, test, expect, beforeEach, afterEach } from 'bun:test';
import { mkdir, mkdtemp, readdir, rm, stat, utimes, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';

import { BundleCacheManager, type CacheEntry, type CacheStats } from '../../services/core/bundle-cache';
import { catalogConfig } from '../../config/catalog';
import { VERIFICATION_DIR_NAME } from '../../services/core/bundle-verification-store';

const DAY = 24 * 60 * 60 * 1000;

describe('BundleCacheManager async walk (#894)', () => {
  let base: string;
  const savedCap = catalogConfig.cacheSoftCapBytes;
  const savedRetain = catalogConfig.retainPriorVersions;

  beforeEach(async () => {
    base = await mkdtemp(join(tmpdir(), 'hola-bundle-cache-'));
    catalogConfig.retainPriorVersions = 2;
  });
  afterEach(async () => {
    catalogConfig.cacheSoftCapBytes = savedCap;
    catalogConfig.retainPriorVersions = savedRetain;
    await rm(base, { recursive: true, force: true });
  });

  /** A bundle dir holding `bytes` across a nested file, last accessed `ageDays` ago. */
  async function bundle(appId: string, version: string, bytes: number, ageDays: number): Promise<void> {
    const dir = join(base, appId, version);
    await mkdir(join(dir, 'nested'), { recursive: true });
    await writeFile(join(dir, 'compose.yaml'), 'x'.repeat(bytes - 10));
    await writeFile(join(dir, 'nested', 'manifest.json'), 'y'.repeat(10));
    const at = new Date(Date.now() - ageDays * DAY);
    await utimes(dir, at, at);
  }

  const byKey = (e: { appId: string; version: string }) => `${e.appId}@${e.version}`;

  test('a missing cache directory has no entries', async () => {
    const m = new BundleCacheManager(join(base, 'absent'));
    expect(await m.getAllEntriesAsync()).toEqual([]);
    expect((await m.getStatsAsync()).totalEntries).toBe(0);
  });

  test('the async walk and cleanup leave the verification records alone', async () => {
    await bundle('a', '1.0.0', 100, 30);
    const records = join(base, VERIFICATION_DIR_NAME, 'digests');
    await mkdir(records, { recursive: true });
    await writeFile(join(records, 'record.json'), '{}');
    catalogConfig.retainPriorVersions = 0;
    catalogConfig.cacheSoftCapBytes = 0;
    const m = new BundleCacheManager(base);
    expect((await m.getAllEntriesAsync()).map(byKey)).toEqual(['a@1.0.0']);
    await m.cleanupAsync();
    expect(await readdir(join(base, VERIFICATION_DIR_NAME))).toEqual(['digests']);
    expect(await readdir(records)).toEqual(['record.json']);
  });

  test('the async walk reports exactly what the sync walk does', async () => {
    await bundle('a', '1.0.0', 100, 3);
    await bundle('a', '1.1.0', 200, 2);
    await bundle('b', '2.0.0', 300, 1);
    const m = new BundleCacheManager(base);
    m.markInUse('b', '2.0.0');
    // Without `lastAccessed`: listing a directory can itself move its atime
    // (relatime), so the second walk may read a later one than the first.
    const comparable = (xs: CacheEntry[]) =>
      xs.map((e) => ({ ...e, lastAccessed: undefined })).sort((x, y) => byKey(x).localeCompare(byKey(y)));
    const asyncEntries = comparable(await m.getAllEntriesAsync());
    expect(asyncEntries).toEqual(comparable(m.getAllEntries()));
    expect(asyncEntries.map((e) => [byKey(e), e.sizeBytes, e.inUse])).toEqual([
      ['a@1.0.0', 100, false],
      ['a@1.1.0', 200, false],
      ['b@2.0.0', 300, true],
    ]);
    const counts = (st: CacheStats) => ({ ...st, oldestEntry: undefined, newestEntry: undefined });
    const asyncStats = counts(await m.getStatsAsync());
    const syncStats = counts(m.getStats());
    expect(asyncStats).toEqual(syncStats);
    expect(asyncStats).toMatchObject({ totalEntries: 3, totalSizeBytes: 600, inUseEntries: 1, inUseSizeBytes: 300 });
  });

  test('retention keeps in-use plus the two most recent others, per app', async () => {
    for (const [v, age] of [
      ['1', 5],
      ['2', 4],
      ['3', 3],
      ['4', 2],
      ['5', 1],
    ] as const)
      await bundle('app', v, 50, age);
    const m = new BundleCacheManager(base);
    m.markInUse('app', '1'); // the oldest, but in use
    const result = await m.cleanupAsync();
    expect(result.retention).toEqual({ evicted: 2, freedBytes: 100 });
    expect(result.size).toEqual({ evicted: 0, freedBytes: 0 });
    expect((await readdir(join(base, 'app'))).sort()).toEqual(['1', '4', '5']);
  });

  test('the size policy evicts least recently used first, never an in-use bundle, down to the cap', async () => {
    catalogConfig.retainPriorVersions = 10;
    catalogConfig.cacheSoftCapBytes = 250;
    await bundle('old', '1', 100, 9); // in use: protected though oldest
    await bundle('a', '1', 100, 8);
    await bundle('b', '1', 100, 7);
    await bundle('c', '1', 100, 1);
    const m = new BundleCacheManager(base);
    m.markInUse('old', '1');
    const result = await m.cleanupAsync();
    expect(result.size).toEqual({ evicted: 2, freedBytes: 200 });
    expect((await readdir(base)).sort()).toEqual(['a', 'b', 'c', 'old']);
    expect(await readdir(join(base, 'a'))).toEqual([]);
    expect(await readdir(join(base, 'b'))).toEqual([]);
    expect((await m.getStatsAsync()).totalSizeBytes).toBe(200);
  });

  test('the sync and async cleanups decide the same evictions', async () => {
    catalogConfig.cacheSoftCapBytes = 250;
    const layout = async () => {
      for (const [v, age] of [
        ['1', 6],
        ['2', 5],
        ['3', 4],
      ] as const)
        await bundle('x', v, 100, age);
      await bundle('y', '1', 100, 3);
    };
    await layout();
    const syncResult = new BundleCacheManager(base).cleanup();
    const syncLeft = (await new BundleCacheManager(base).getAllEntriesAsync()).map(byKey).sort();
    await rm(base, { recursive: true, force: true });
    await layout();
    const asyncResult = await new BundleCacheManager(base).cleanupAsync();
    const asyncLeft = (await new BundleCacheManager(base).getAllEntriesAsync()).map(byKey).sort();
    expect(asyncResult).toEqual(syncResult);
    expect(asyncLeft).toEqual(syncLeft);
    expect(asyncLeft).toEqual(['x@3', 'y@1']);
  });

  test('touchAsync moves the access time forward; a missing bundle is not an error', async () => {
    await bundle('a', '1', 100, 5);
    const m = new BundleCacheManager(base);
    const before = (await stat(join(base, 'a', '1'))).atimeMs;
    await m.touchAsync('a', '1');
    expect((await stat(join(base, 'a', '1'))).atimeMs).toBeGreaterThan(before + DAY);
    await m.touchAsync('absent', '1');
  });
});
