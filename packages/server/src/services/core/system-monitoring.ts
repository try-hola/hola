/**
 * System monitoring service for resource and dependency monitoring
 *
 * Provides real-time system status including disk usage, memory consumption,
 * external tool availability (ORAS, Docker), and system health monitoring.
 */

import { exec } from 'child_process';
import { promisify } from 'util';
import { statSync, readFileSync } from 'fs';
import { readFile, statfs } from 'fs/promises';
import { join } from 'path';
import { getLogger } from '../../lib/logger';
import { getHolaDataDir } from '../../config/paths';
import { authConfig } from '../../config/auth';
import type { ServiceHealth, HealthCheckable } from './types';
// Note: avoid static import of getDockerService to prevent circular deps; use dynamic import where needed
import type { SystemStatus } from '@hola/shared';
import { resolveIsolationMode } from './platform-attachments';
import type { DockerInfo } from './docker';

const execAsync = promisify(exec);

/**
 * The running Hola version. Prefer HOLA_VERSION (the image tag the deploy
 * scripts export from the bundle's VERSION file), falling back to the server
 * package.json version for source checkouts. Never a hardcoded placeholder.
 */
const HOLA_VERSION: string = (() => {
  const env = process.env.HOLA_VERSION?.trim();
  if (env) return env;
  try {
    const pkgPath = join(import.meta.dir, '../../../package.json');
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as { version?: string };
    return pkg.version ?? 'unknown';
  } catch {
    return 'unknown';
  }
})();

/** The running Hola version (see HOLA_VERSION above). Shared with the update-check service. */
export function getHolaVersion(): string {
  return HOLA_VERSION;
}

export interface DiskUsage {
  freeBytes: number;
  totalBytes: number;
  usedBytes: number;
  percentUsed: number;
}

export interface MemoryUsage {
  totalBytes: number;
  freeBytes: number;
  usedBytes: number;
  percentUsed: number;
  buffersCacheBytes: number;
}

export interface SystemResource {
  disk: DiskUsage;
  memory: MemoryUsage;
}

export interface ExternalTool {
  name: string;
  available: boolean;
  version?: string;
  path?: string;
  error?: string;
}

export interface SystemMonitoringService {
  // System resource monitoring
  getDiskUsage(path?: string): Promise<DiskUsage>;
  getMemoryUsage(): Promise<MemoryUsage>;
  getSystemResources(): Promise<SystemResource>;

  // External tool checking
  checkDocker(): Promise<ExternalTool>;
  checkOras(): Promise<ExternalTool>;
  checkAuthentik(): Promise<ExternalTool>;
  getAllExternalTools(): Promise<ExternalTool[]>;

  // Unified system status
  getSystemStatus(): Promise<SystemStatus>;

  // Health checking
  healthCheck(): Promise<ServiceHealth>;

  // Real-time monitoring (for SSE)
  startMonitoring(callback: (status: SystemStatus) => void, interval?: number): { stop: () => void };
}

/**
 * The probes the real service runs, injectable for tests (#892). The defaults
 * read `/proc/meminfo` and `statfs` directly, so only the tool versions and the
 * Docker check start a process.
 */
export interface SystemProbes {
  /** Run a command line (a tool's version, say) and return its stdout. */
  exec(command: string): Promise<{ stdout: string }>;
  readFile(path: string): Promise<string>;
  statfs(path: string): Promise<{ blocks: number; bfree: number; bavail: number; bsize: number; frsize?: number }>;
  /** The Docker daemon's availability and version. */
  dockerInfo(): Promise<DockerInfo>;
  /** Probe an HTTP endpoint (Authentik). */
  fetch(url: string, init: RequestInit): Promise<{ status: number }>;
  now(): number;
}

export interface SystemMonitoringOptions {
  probes?: Partial<SystemProbes>;
  /**
   * How long a disk, memory or health reading (and a failed version lookup) is
   * reused, in milliseconds. A successful version lookup is kept for the
   * process lifetime: the server's own tools change only with an update, which
   * restarts it.
   */
  probeTtlMs?: number;
}

/** The default {@link SystemMonitoringOptions.probeTtlMs}. */
export const SYSTEM_PROBE_TTL_MS = 5_000;

const defaultProbes: SystemProbes = {
  exec: (command) => execAsync(command),
  readFile: (path) => readFile(path, 'utf8'),
  statfs: (path) => statfs(path),
  dockerInfo: async () => {
    // Lazy import to avoid circular dependency with factory
    const { getServices } = await import('../simple-factory');
    return getServices().docker.getDockerInfo();
  },
  fetch: (url, init) => fetch(url, init),
  now: () => Date.now(),
};

interface CacheEntry<T> {
  value: Promise<T>;
  expiresAt: number;
}

/**
 * Real system monitoring service implementation
 */
export class RealSystemMonitoringService implements SystemMonitoringService, HealthCheckable {
  private logger = getLogger().child({ service: 'SystemMonitoringService' });
  private holaDataPath: string;
  private probes: SystemProbes;
  private probeTtlMs: number;
  private cache = new Map<string, CacheEntry<unknown>>();

  // The one monitoring loop shared by every subscriber (#892).
  private subscribers = new Set<{ callback: (status: SystemStatus) => void }>();
  private monitoringTimer: ReturnType<typeof setInterval> | undefined;
  private tickInFlight = false;

  constructor(holaDataPath?: string, options: SystemMonitoringOptions = {}) {
    this.holaDataPath = holaDataPath || getHolaDataDir();
    this.probes = { ...defaultProbes, ...options.probes };
    this.probeTtlMs = options.probeTtlMs ?? SYSTEM_PROBE_TTL_MS;
  }

  /**
   * Reuse one probe's answer. Concurrent callers share the in-flight promise;
   * a settled answer is kept for the TTL, or for the process lifetime when
   * `keepForever` says so.
   */
  private cached<T>(key: string, load: () => Promise<T>, keepForever: (value: T) => boolean = () => false): Promise<T> {
    const now = this.probes.now();
    const hit = this.cache.get(key) as CacheEntry<T> | undefined;
    if (hit && hit.expiresAt > now) return hit.value;
    const entry: CacheEntry<T> = { value: load(), expiresAt: Number.POSITIVE_INFINITY };
    this.cache.set(key, entry);
    entry.value.then(
      (value) => {
        entry.expiresAt = keepForever(value) ? Number.POSITIVE_INFINITY : this.probes.now() + this.probeTtlMs;
      },
      () => {
        if (this.cache.get(key) === entry) this.cache.delete(key);
      },
    );
    return entry.value;
  }

  getDiskUsage(path?: string): Promise<DiskUsage> {
    const targetPath = path || this.holaDataPath;
    return this.cached(`disk:${targetPath}`, () => this.readDiskUsage(targetPath));
  }

  private async readDiskUsage(targetPath: string): Promise<DiskUsage> {
    try {
      this.logger.debug('Getting disk usage', { path: targetPath });

      // statfs(2) directly, the numbers `df -P -B1` prints: total is every
      // block, used is every block not free, and free is what an unprivileged
      // process may still write (the blocks reserved for root excluded).
      const stats = await this.probes.statfs(targetPath);
      const blockSize = stats.frsize || stats.bsize;
      const totalBytes = stats.blocks * blockSize;
      const usedBytes = (stats.blocks - stats.bfree) * blockSize;
      const freeBytes = stats.bavail * blockSize;
      // Guard against a zero/NaN total (e.g. a pseudo-filesystem) so percentUsed
      // never becomes NaN/Infinity — mirrors getMemoryUsage.
      const percentUsed = totalBytes > 0 ? Math.round((usedBytes / totalBytes) * 100) : 0;

      this.logger.debug('Disk usage retrieved', {
        path: targetPath,
        totalBytes,
        usedBytes,
        freeBytes,
        percentUsed,
      });

      return {
        totalBytes,
        usedBytes,
        freeBytes,
        percentUsed,
      };
    } catch (error) {
      this.logger.error('Failed to get disk usage', error instanceof Error ? error : undefined, {
        path: targetPath,
      });

      // Fallback: try to get stats from the directory itself
      try {
        statSync(targetPath); // Just verify the path exists
        // This is a very rough estimate, as we can't get actual disk usage from fs.stat
        const estimatedTotal = 100 * 1024 * 1024 * 1024; // 100GB estimate
        const estimatedUsed = estimatedTotal * 0.5; // Assume 50% used
        const estimatedFree = estimatedTotal - estimatedUsed;

        return {
          totalBytes: estimatedTotal,
          usedBytes: estimatedUsed,
          freeBytes: estimatedFree,
          percentUsed: 50,
        };
      } catch (fallbackError) {
        this.logger.error('Fallback disk usage failed', fallbackError instanceof Error ? fallbackError : undefined);

        // Last resort: return default values
        const defaultTotal = 100 * 1024 * 1024 * 1024; // 100GB
        return {
          totalBytes: defaultTotal,
          usedBytes: defaultTotal * 0.8,
          freeBytes: defaultTotal * 0.2,
          percentUsed: 80,
        };
      }
    }
  }

  getMemoryUsage(): Promise<MemoryUsage> {
    return this.cached('memory', () => this.readMemoryUsage());
  }

  private async readMemoryUsage(): Promise<MemoryUsage> {
    try {
      this.logger.debug('Getting memory usage');

      // Read /proc/meminfo for detailed memory information
      const memInfo = this.parseMemInfo(await this.probes.readFile('/proc/meminfo'));

      const totalBytes = memInfo.MemTotal || 0;
      const freeBytes = memInfo.MemFree || 0;
      const buffersCacheBytes = (memInfo.Buffers || 0) + (memInfo.Cached || 0);
      const usedBytes = totalBytes - freeBytes - buffersCacheBytes;
      const percentUsed = totalBytes > 0 ? Math.round((usedBytes / totalBytes) * 100) : 0;

      this.logger.debug('Memory usage retrieved', {
        totalBytes,
        freeBytes,
        usedBytes,
        buffersCacheBytes,
        percentUsed,
      });

      return {
        totalBytes,
        freeBytes,
        usedBytes,
        percentUsed,
        buffersCacheBytes,
      };
    } catch (error) {
      this.logger.error('Failed to get memory usage', error instanceof Error ? error : undefined);

      // Fallback: use Node.js process memory usage as a rough estimate
      const processMemory = process.memoryUsage();
      const estimatedTotal = processMemory.rss * 10; // Rough system memory estimate

      return {
        totalBytes: estimatedTotal,
        freeBytes: estimatedTotal - processMemory.rss,
        usedBytes: processMemory.rss,
        percentUsed: 10, // Conservative estimate
        buffersCacheBytes: 0,
      };
    }
  }

  async getSystemResources(): Promise<SystemResource> {
    const [disk, memory] = await Promise.all([this.getDiskUsage(), this.getMemoryUsage()]);

    return { disk, memory };
  }

  /**
   * Docker's availability is health, not a version: whether the daemon answers
   * changes while the server runs, so it is reused for the TTL only.
   */
  checkDocker(): Promise<ExternalTool> {
    return this.cached('docker', () => this.readDocker());
  }

  private async readDocker(): Promise<ExternalTool> {
    try {
      this.logger.debug('Checking Docker via DockerService');
      const info = await this.probes.dockerInfo();

      // Prefer server version if available, else client version
      const version = info.serverVersion || info.version;

      const result: ExternalTool = {
        name: 'docker',
        available: !!info.available,
        ...(version ? { version } : {}),
        ...(info.error ? { error: info.error } : {}),
      };

      if (result.available) {
        this.logger.debug('Docker is available', { version: result.version });
      } else {
        this.logger.debug('Docker reported unavailable', { error: result.error, version: result.version });
      }
      return result;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.debug('Docker check failed', { error: message });
      return { name: 'docker', available: false, error: message };
    }
  }

  /** The ORAS version, kept for the process lifetime once found. */
  checkOras(): Promise<ExternalTool> {
    return this.cached(
      'oras',
      () => this.readOras(),
      (tool) => tool.available,
    );
  }

  private async readOras(): Promise<ExternalTool> {
    try {
      this.logger.debug('Checking ORAS availability');

      const { stdout } = await this.probes.exec('oras version');
      const versionMatch = stdout.match(/oras ([^\s]+)/);
      const version = versionMatch ? versionMatch[1] : stdout.trim();

      this.logger.debug('ORAS is available', { version });
      return {
        name: 'oras',
        available: true,
        version,
      };
    } catch (error) {
      this.logger.debug('ORAS not available', {
        error: error instanceof Error ? error.message : String(error),
      });

      return {
        name: 'oras',
        available: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  checkAuthentik(): Promise<ExternalTool> {
    return this.cached('authentik', () => this.readAuthentik());
  }

  private async readAuthentik(): Promise<ExternalTool> {
    // Only meaningful when SSO is enabled; probe the real Authentik URL the
    // server itself uses (the same one the provisioner reaches), rather than a
    // hardcoded localhost placeholder that can never resolve from this container.
    const base = authConfig.authentikPublicUrl || authConfig.authentikUrl;
    if (authConfig.mode !== 'authentik' || !base) {
      return { name: 'authentik', available: false, error: 'not configured' };
    }
    try {
      this.logger.debug('Checking Authentik availability', { base });
      // Any HTTP response (login page, redirect, auth challenge) proves Authentik
      // is serving; only a network error or 5xx counts as down.
      const res = await this.probes.fetch(base, { redirect: 'manual', signal: AbortSignal.timeout(5000) });
      if (res.status > 0 && res.status < 500) {
        return { name: 'authentik', available: true };
      }
      return { name: 'authentik', available: false, error: `HTTP ${res.status}` };
    } catch (error) {
      this.logger.debug('Authentik check failed', {
        error: error instanceof Error ? error.message : String(error),
      });
      return {
        name: 'authentik',
        available: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  async getAllExternalTools(): Promise<ExternalTool[]> {
    const [docker, oras, authentik] = await Promise.all([this.checkDocker(), this.checkOras(), this.checkAuthentik()]);

    return [docker, oras, authentik];
  }

  async getSystemStatus(): Promise<SystemStatus> {
    this.logger.debug('Getting comprehensive system status');

    const [resources, tools, composeVersion] = await Promise.all([
      this.getSystemResources(),
      this.getAllExternalTools(),
      // Client-side; doesn't require the daemon.
      this.getComposeVersion(),
    ]);

    // Convert our detailed tool information to SystemStatus format
    const docker = tools.find((t) => t.name === 'docker');
    const oras = tools.find((t) => t.name === 'oras');
    const authentik = tools.find((t) => t.name === 'authentik');

    const status: SystemStatus = {
      docker: {
        ok: docker?.available || false,
        version: docker?.version,
      },
      disk: {
        freeBytes: resources.disk.freeBytes,
        totalBytes: resources.disk.totalBytes,
      },
      version: {
        hola: HOLA_VERSION,
        compose: composeVersion || 'unknown',
      },
      // Spec 012: whether apps are isolated (`enforce`) or on the shared network (`legacy`).
      networkIsolation: { mode: resolveIsolationMode().mode },
    };

    // Add optional fields if tools are available
    if (oras) {
      status.oras = {
        ok: oras.available,
        version: oras.version,
      };
    }

    if (authentik) {
      status.authentik = {
        ok: authentik.available,
      };
    }

    this.logger.debug('System status retrieved', {
      dockerOk: status.docker.ok,
      diskFreeGB: Math.round(status.disk.freeBytes / (1024 * 1024 * 1024)),
      orasOk: status.oras?.ok,
      authentikOk: status.authentik?.ok,
    });

    return status;
  }

  /** The Compose version, kept for the process lifetime once found. */
  private getComposeVersion(): Promise<string | undefined> {
    return this.cached(
      'compose',
      () => this.readComposeVersion(),
      (version) => version !== undefined,
    );
  }

  private async readComposeVersion(): Promise<string | undefined> {
    try {
      const { stdout } = await this.probes.exec('docker compose version --short');
      const v = stdout.trim();
      return v || undefined;
    } catch {
      // Fallback: try legacy docker-compose
      try {
        const { stdout } = await this.probes.exec('docker-compose --version');
        const match = stdout.match(/docker-compose\s+version\s+([^,\s]+)/i);
        return match ? match[1] : undefined;
      } catch {
        return undefined;
      }
    }
  }

  /**
   * Subscribe to periodic status updates (the SSE stream).
   *
   * Every subscriber shares ONE loop (#892): the first subscriber starts it at
   * its `interval`, later ones join it, and it stops when the last one leaves.
   * Each tick reads the status once and hands the same value to everyone. A new
   * subscriber gets an immediate reading of its own, from the cache when warm.
   */
  startMonitoring(callback: (status: SystemStatus) => void, interval = 30000): { stop: () => void } {
    const subscription = { callback };
    this.subscribers.add(subscription);

    this.getSystemStatus()
      .then((status) => {
        if (this.subscribers.has(subscription)) this.deliver(subscription, status);
      })
      .catch((error) => {
        this.logger.error('Failed to get initial system status', error instanceof Error ? error : undefined);
      });

    if (!this.monitoringTimer) {
      this.logger.info('Starting system monitoring', { interval });
      this.monitoringTimer = setInterval(() => void this.monitoringTick(), interval);
    }

    return {
      stop: () => {
        if (!this.subscribers.delete(subscription)) return;
        if (this.subscribers.size === 0 && this.monitoringTimer) {
          clearInterval(this.monitoringTimer);
          this.monitoringTimer = undefined;
          this.logger.info('System monitoring stopped');
        }
      },
    };
  }

  /** The number of shared monitoring loops running: 0 or 1. Exported for tests. */
  monitoringLoopCount(): number {
    return this.monitoringTimer ? 1 : 0;
  }

  private async monitoringTick(): Promise<void> {
    // A slow probe never stacks ticks on top of each other.
    if (this.tickInFlight) return;
    this.tickInFlight = true;
    try {
      const status = await this.getSystemStatus();
      for (const subscription of [...this.subscribers]) this.deliver(subscription, status);
    } catch (error) {
      this.logger.error('Failed to get system status during monitoring', error instanceof Error ? error : undefined);
    } finally {
      this.tickInFlight = false;
    }
  }

  private deliver(subscription: { callback: (status: SystemStatus) => void }, status: SystemStatus): void {
    try {
      subscription.callback(status);
    } catch (error) {
      this.logger.error('A system status subscriber failed', error instanceof Error ? error : undefined);
    }
  }

  async healthCheck(): Promise<ServiceHealth> {
    try {
      // Test core functionality
      await this.getDiskUsage();
      await this.getMemoryUsage();

      return {
        healthy: true,
        lastCheck: new Date(),
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      this.logger.error('System monitoring health check failed', error instanceof Error ? error : undefined);

      return {
        healthy: false,
        lastCheck: new Date(),
        error: errorMessage,
      };
    }
  }

  // Helper methods
  private parseMemInfo(memInfoContent: string): Record<string, number> {
    const result: Record<string, number> = {};
    const lines = memInfoContent.split('\n');

    for (const line of lines) {
      const match = line.match(/^(\w+):\s*(\d+)\s*kB/);
      if (match) {
        const [, key, value] = match;
        result[key] = parseInt(value, 10) * 1024; // Convert kB to bytes
      }
    }

    return result;
  }
}

/**
 * Mock system monitoring service for testing
 */
export class MockSystemMonitoringService implements SystemMonitoringService {
  private logger = getLogger().child({ service: 'MockSystemMonitoringService' });
  private listeners = new Set<(status: SystemStatus) => void>();
  private overrideStatus: SystemStatus | null = null;

  async getDiskUsage(): Promise<DiskUsage> {
    this.logger.debug('Mock disk usage requested');
    return {
      totalBytes: 100 * 1024 * 1024 * 1024, // 100GB
      usedBytes: 60 * 1024 * 1024 * 1024, // 60GB
      freeBytes: 40 * 1024 * 1024 * 1024, // 40GB
      percentUsed: 60,
    };
  }

  async getMemoryUsage(): Promise<MemoryUsage> {
    this.logger.debug('Mock memory usage requested');
    return {
      totalBytes: 8 * 1024 * 1024 * 1024, // 8GB
      usedBytes: 4 * 1024 * 1024 * 1024, // 4GB
      freeBytes: 4 * 1024 * 1024 * 1024, // 4GB
      percentUsed: 50,
      buffersCacheBytes: 1 * 1024 * 1024 * 1024, // 1GB
    };
  }

  async getSystemResources(): Promise<SystemResource> {
    const [disk, memory] = await Promise.all([this.getDiskUsage(), this.getMemoryUsage()]);
    return { disk, memory };
  }

  async checkDocker(): Promise<ExternalTool> {
    this.logger.debug('Mock Docker check requested');
    return {
      name: 'docker',
      available: true,
      version: '24.0.7',
    };
  }

  async checkOras(): Promise<ExternalTool> {
    this.logger.debug('Mock ORAS check requested');
    return {
      name: 'oras',
      available: true,
      version: '1.1.0',
    };
  }

  async checkAuthentik(): Promise<ExternalTool> {
    this.logger.debug('Mock Authentik check requested');
    return {
      name: 'authentik',
      available: true,
    };
  }

  async getAllExternalTools(): Promise<ExternalTool[]> {
    const [docker, oras, authentik] = await Promise.all([this.checkDocker(), this.checkOras(), this.checkAuthentik()]);
    return [docker, oras, authentik];
  }

  async getSystemStatus(): Promise<SystemStatus> {
    if (this.overrideStatus) {
      return this.overrideStatus;
    }
    this.logger.debug('Mock system status requested');
    return {
      docker: { ok: true, version: '24.0.7' },
      disk: {
        freeBytes: 40 * 1024 * 1024 * 1024, // 40GB
        totalBytes: 100 * 1024 * 1024 * 1024, // 100GB
      },
      version: { hola: '1.0.0', compose: '2.23.3' },
      oras: { ok: true, version: '1.1.0' },
      authentik: { ok: true },
    };
  }

  startMonitoring(callback: (status: SystemStatus) => void): { stop: () => void } {
    this.logger.debug('Mock system monitoring started');
    this.listeners.add(callback);

    this.getSystemStatus().then((status) => callback(status));

    return {
      stop: () => {
        this.logger.debug('Mock system monitoring stopped');
        this.listeners.delete(callback);
      },
    };
  }

  async healthCheck(): Promise<ServiceHealth> {
    return {
      healthy: true,
      lastCheck: new Date(),
    };
  }

  emitTestStatus(status: SystemStatus): void {
    this.overrideStatus = status;
    for (const listener of this.listeners) {
      listener(status);
    }
  }
}
