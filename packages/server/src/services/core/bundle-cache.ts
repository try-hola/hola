import { existsSync, rmSync, statSync, readdirSync, utimesSync } from 'fs';
import { readdir, rm, stat, utimes } from 'fs/promises';
import { join } from 'path';
import { getLogger } from '../../lib/logger';
import { getHolaDataDir } from '../../config/paths';
import { catalogConfig } from '../../config/catalog';
import { VERIFICATION_DIR_NAME } from './bundle-verification-store';

export interface CacheEntry {
  appId: string;
  version: string;
  localPath: string;
  lastAccessed: Date;
  sizeBytes: number;
  inUse: boolean;
}

export interface CacheStats {
  totalEntries: number;
  totalSizeBytes: number;
  inUseEntries: number;
  inUseSizeBytes: number;
  oldestEntry?: Date;
  newestEntry?: Date;
}

/**
 * Bundle cache manager with LRU eviction and retention policies
 *
 * Policies:
 * - Never evict in-use bundles
 * - Keep 2 prior versions per app in addition to current
 * - Enforce 1GB soft cap with LRU eviction for non-protected bundles
 */
export class BundleCacheManager {
  private logger = getLogger().child({ service: 'BundleCacheManager' });
  private inUseBundles = new Set<string>(); // appId:version keys

  constructor(private baseCache = join(getHolaDataDir(), 'cache', 'bundles')) {}

  /**
   * Mark a bundle as in-use (protected from eviction)
   */
  markInUse(appId: string, version: string): void {
    const key = `${appId}:${version}`;
    this.inUseBundles.add(key);
    this.logger.debug('Bundle marked as in-use', { appId, version });
  }

  /**
   * Mark a bundle as no longer in-use
   */
  markNotInUse(appId: string, version: string): void {
    const key = `${appId}:${version}`;
    this.inUseBundles.delete(key);
    this.logger.debug('Bundle marked as not in-use', { appId, version });
  }

  /**
   * Check if a bundle is marked as in-use
   */
  isInUse(appId: string, version: string): boolean {
    const key = `${appId}:${version}`;
    return this.inUseBundles.has(key);
  }

  /**
   * Get cache statistics
   */
  getStats(): CacheStats {
    return statsOf(this.getAllEntries());
  }

  /** {@link getStats} without blocking the event loop (#894). */
  async getStatsAsync(): Promise<CacheStats> {
    return statsOf(await this.getAllEntriesAsync());
  }

  /**
   * Get all cache entries with metadata
   */
  getAllEntries(): CacheEntry[] {
    if (!existsSync(this.baseCache)) {
      return [];
    }

    const entries: CacheEntry[] = [];

    try {
      const appDirs = readdirSync(this.baseCache, { withFileTypes: true })
        // The verification root holds server-owned records, not a bundle.
        .filter((dirent) => dirent.isDirectory() && dirent.name !== VERIFICATION_DIR_NAME)
        .map((dirent) => dirent.name);

      for (const appId of appDirs) {
        const appPath = join(this.baseCache, appId);
        try {
          const versionDirs = readdirSync(appPath, { withFileTypes: true })
            .filter((dirent) => dirent.isDirectory())
            .map((dirent) => dirent.name);

          for (const version of versionDirs) {
            const versionPath = join(appPath, version);
            try {
              const stats = statSync(versionPath);
              const sizeBytes = this.getDirSize(versionPath);

              entries.push({
                appId,
                version,
                localPath: versionPath,
                lastAccessed: stats.atime,
                sizeBytes,
                inUse: this.isInUse(appId, version),
              });
            } catch (error) {
              this.logger.warn('Failed to stat bundle directory', {
                appId,
                version,
                error: error instanceof Error ? error.message : String(error),
              });
            }
          }
        } catch (error) {
          this.logger.warn('Failed to read app directory', {
            appId,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
    } catch (error) {
      this.logger.warn('Failed to read cache directory', {
        error: error instanceof Error ? error.message : String(error),
      });
    }

    return entries;
  }

  /**
   * {@link getAllEntries} on `fs/promises` (#894): the same entries, without
   * blocking the event loop while the cache is walked.
   */
  async getAllEntriesAsync(): Promise<CacheEntry[]> {
    let appDirs: string[];
    try {
      appDirs = (await readdir(this.baseCache, { withFileTypes: true }))
        // The verification root holds server-owned records, not a bundle.
        .filter((dirent) => dirent.isDirectory() && dirent.name !== VERIFICATION_DIR_NAME)
        .map((dirent) => dirent.name);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      this.logger.warn('Failed to read cache directory', {
        error: error instanceof Error ? error.message : String(error),
      });
      return [];
    }

    const entries: CacheEntry[] = [];
    for (const appId of appDirs) {
      const appPath = join(this.baseCache, appId);
      let versionDirs: string[];
      try {
        versionDirs = (await readdir(appPath, { withFileTypes: true }))
          .filter((dirent) => dirent.isDirectory())
          .map((dirent) => dirent.name);
      } catch (error) {
        this.logger.warn('Failed to read app directory', {
          appId,
          error: error instanceof Error ? error.message : String(error),
        });
        continue;
      }
      for (const version of versionDirs) {
        const versionPath = join(appPath, version);
        try {
          const stats = await stat(versionPath);
          entries.push({
            appId,
            version,
            localPath: versionPath,
            lastAccessed: stats.atime,
            sizeBytes: await dirSizeAsync(versionPath),
            inUse: this.isInUse(appId, version),
          });
        } catch (error) {
          this.logger.warn('Failed to stat bundle directory', {
            appId,
            version,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
    }
    return entries;
  }

  /**
   * Apply retention policy: keep in-use + N prior versions per app
   */
  applyRetentionPolicy(): { evicted: number; freedBytes: number } {
    return this.evictSync(planRetention(this.getAllEntries()), 'retention policy').result;
  }

  /**
   * Apply cache size policy: LRU eviction for non-protected bundles
   */
  applySizePolicy(): { evicted: number; freedBytes: number } {
    return this.evictSync(this.planSize(this.getAllEntries()), 'size policy').result;
  }

  /**
   * Run full cache cleanup (retention + size policies)
   */
  cleanup(): { retention: { evicted: number; freedBytes: number }; size: { evicted: number; freedBytes: number } } {
    this.logger.info('Starting cache cleanup');
    // One walk: the size policy plans over what retention left behind.
    const entries = this.getAllEntries();
    const retention = this.evictSync(planRetention(entries), 'retention policy');
    const size = this.evictSync(this.planSize(entries.filter((e) => !retention.removed.has(e))), 'size policy');
    return this.logCleanup(retention.result, size.result);
  }

  /** {@link applyRetentionPolicy} on async I/O (#894). */
  async applyRetentionPolicyAsync(): Promise<{ evicted: number; freedBytes: number }> {
    return (await this.evictAsync(planRetention(await this.getAllEntriesAsync()), 'retention policy')).result;
  }

  /** {@link applySizePolicy} on async I/O (#894). */
  async applySizePolicyAsync(): Promise<{ evicted: number; freedBytes: number }> {
    return (await this.evictAsync(this.planSize(await this.getAllEntriesAsync()), 'size policy')).result;
  }

  /** {@link cleanup} on async I/O (#894): the same policies, one async walk. */
  async cleanupAsync(): Promise<{
    retention: { evicted: number; freedBytes: number };
    size: { evicted: number; freedBytes: number };
  }> {
    this.logger.info('Starting cache cleanup');
    const entries = await this.getAllEntriesAsync();
    const retention = await this.evictAsync(planRetention(entries), 'retention policy');
    const size = await this.evictAsync(this.planSize(entries.filter((e) => !retention.removed.has(e))), 'size policy');
    return this.logCleanup(retention.result, size.result);
  }

  /** The LRU candidates to evict to bring `entries` under the soft cap (oldest first, never in use). */
  private planSize(entries: CacheEntry[]): CacheEntry[] {
    const totalSizeBytes = statsOf(entries).totalSizeBytes;
    if (totalSizeBytes <= catalogConfig.cacheSoftCapBytes) return [];
    this.logger.info('Cache size exceeds soft cap, applying LRU eviction', {
      currentSize: totalSizeBytes,
      softCap: catalogConfig.cacheSoftCapBytes,
      excess: totalSizeBytes - catalogConfig.cacheSoftCapBytes,
    });
    const candidates = entries
      .filter((e) => !e.inUse)
      .sort((a, b) => a.lastAccessed.getTime() - b.lastAccessed.getTime()); // Oldest first
    const plan: CacheEntry[] = [];
    let currentSize = totalSizeBytes;
    for (const entry of candidates) {
      if (currentSize <= catalogConfig.cacheSoftCapBytes) break;
      plan.push(entry);
      currentSize -= entry.sizeBytes;
    }
    return plan;
  }

  private evictSync(plan: CacheEntry[], policy: string): Eviction {
    const eviction = newEviction();
    for (const entry of plan) {
      try {
        rmSync(entry.localPath, { recursive: true, force: true });
        this.recordEviction(eviction, entry, policy);
      } catch (error) {
        this.logEvictionFailure(entry, error);
      }
    }
    return eviction;
  }

  private async evictAsync(plan: CacheEntry[], policy: string): Promise<Eviction> {
    const eviction = newEviction();
    for (const entry of plan) {
      try {
        await rm(entry.localPath, { recursive: true, force: true });
        this.recordEviction(eviction, entry, policy);
      } catch (error) {
        this.logEvictionFailure(entry, error);
      }
    }
    return eviction;
  }

  private recordEviction(eviction: Eviction, entry: CacheEntry, policy: string): void {
    eviction.removed.add(entry);
    eviction.result.evicted++;
    eviction.result.freedBytes += entry.sizeBytes;
    this.logger.info(`Evicted bundle by ${policy}`, {
      appId: entry.appId,
      version: entry.version,
      sizeBytes: entry.sizeBytes,
    });
  }

  private logEvictionFailure(entry: CacheEntry, error: unknown): void {
    this.logger.warn('Failed to evict bundle', {
      appId: entry.appId,
      version: entry.version,
      error: error instanceof Error ? error.message : String(error),
    });
  }

  private logCleanup(
    retention: { evicted: number; freedBytes: number },
    size: { evicted: number; freedBytes: number },
  ): { retention: { evicted: number; freedBytes: number }; size: { evicted: number; freedBytes: number } } {
    this.logger.info('Cache cleanup completed', {
      retention,
      size,
      totalEvicted: retention.evicted + size.evicted,
      totalFreed: retention.freedBytes + size.freedBytes,
    });
    return { retention, size };
  }

  /**
   * Get directory size recursively
   */
  private getDirSize(dirPath: string): number {
    if (!existsSync(dirPath)) return 0;

    let size = 0;
    try {
      const items = readdirSync(dirPath, { withFileTypes: true });
      for (const item of items) {
        const itemPath = join(dirPath, item.name);
        if (item.isDirectory()) {
          size += this.getDirSize(itemPath);
        } else {
          try {
            const stats = statSync(itemPath);
            size += stats.size;
          } catch {
            // Skip files that can't be statted
          }
        }
      }
    } catch {
      // Skip directories that can't be read
    }

    return size;
  }

  /**
   * Touch a bundle to update its last accessed time
   */
  touch(appId: string, version: string): void {
    const bundlePath = join(this.baseCache, this.sanitize(appId), this.sanitize(version));
    if (existsSync(bundlePath)) {
      try {
        const now = new Date();
        // Touch a marker file to update access time
        const markerPath = join(bundlePath, '.accessed');
        try {
          utimesSync(markerPath, now, now);
        } catch {
          // If marker doesn't exist, touch the directory itself
          utimesSync(bundlePath, now, now);
        }
      } catch (error) {
        this.logger.debug('Failed to touch bundle', {
          appId,
          version,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }

  /** {@link touch} on `fs/promises` (#894). */
  async touchAsync(appId: string, version: string): Promise<void> {
    const bundlePath = join(this.baseCache, this.sanitize(appId), this.sanitize(version));
    const now = new Date();
    try {
      // Touch a marker file to update access time
      await utimes(join(bundlePath, '.accessed'), now, now);
      return;
    } catch {
      // If marker doesn't exist, touch the directory itself
    }
    try {
      await utimes(bundlePath, now, now);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
      this.logger.debug('Failed to touch bundle', {
        appId,
        version,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private sanitize(s: string): string {
    return s.replace(/[^a-zA-Z0-9._-]/g, '_');
  }
}

interface Eviction {
  result: { evicted: number; freedBytes: number };
  /** The entries actually removed (a failed removal is not in here). */
  removed: Set<CacheEntry>;
}

function newEviction(): Eviction {
  return { result: { evicted: 0, freedBytes: 0 }, removed: new Set() };
}

function statsOf(entries: CacheEntry[]): CacheStats {
  const inUseEntries = entries.filter((e) => e.inUse);
  return {
    totalEntries: entries.length,
    totalSizeBytes: entries.reduce((sum, e) => sum + e.sizeBytes, 0),
    inUseEntries: inUseEntries.length,
    inUseSizeBytes: inUseEntries.reduce((sum, e) => sum + e.sizeBytes, 0),
    oldestEntry: entries.length > 0 ? new Date(Math.min(...entries.map((e) => e.lastAccessed.getTime()))) : undefined,
    newestEntry: entries.length > 0 ? new Date(Math.max(...entries.map((e) => e.lastAccessed.getTime()))) : undefined,
  };
}

/** Retention: per app, keep every in-use version plus the N most recently accessed others; the rest go. */
function planRetention(entries: CacheEntry[]): CacheEntry[] {
  const retainCount = catalogConfig.retainPriorVersions;
  const byApp = new Map<string, CacheEntry[]>();
  for (const entry of entries) {
    const list = byApp.get(entry.appId) ?? [];
    list.push(entry);
    byApp.set(entry.appId, list);
  }
  const plan: CacheEntry[] = [];
  for (const appEntries of byApp.values()) {
    // Newest first
    const sorted = [...appEntries].sort((a, b) => b.lastAccessed.getTime() - a.lastAccessed.getTime());
    const toKeep = new Set<string>();
    let keptNonInUse = 0;
    for (const entry of sorted) {
      if (entry.inUse) {
        toKeep.add(entry.version);
      } else if (keptNonInUse < retainCount) {
        toKeep.add(entry.version);
        keptNonInUse++;
      }
    }
    for (const entry of sorted) if (!toKeep.has(entry.version)) plan.push(entry);
  }
  return plan;
}

/** Total size of the files under `dirPath` (unreadable parts count as 0, as in the sync walk). */
async function dirSizeAsync(dirPath: string): Promise<number> {
  let items;
  try {
    items = await readdir(dirPath, { withFileTypes: true });
  } catch {
    return 0;
  }
  const sizes = await Promise.all(
    items.map(async (item) => {
      const itemPath = join(dirPath, item.name);
      if (item.isDirectory()) return dirSizeAsync(itemPath);
      try {
        return (await stat(itemPath)).size;
      } catch {
        return 0;
      }
    }),
  );
  return sizes.reduce((sum, n) => sum + n, 0);
}

// Global cache manager instance
let globalCacheManager: BundleCacheManager | undefined;

export function getBundleCacheManager(baseCache?: string): BundleCacheManager {
  if (baseCache) {
    return new BundleCacheManager(baseCache);
  }
  if (!globalCacheManager) {
    globalCacheManager = new BundleCacheManager();
  }
  return globalCacheManager;
}
