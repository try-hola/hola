/**
 * Basic metrics collection for observability
 *
 * Provides counters, timers, and gauges for monitoring system health
 * and performance. Extensible for OpenTelemetry integration later.
 */

import { metricMethodFor, metricRouteFor } from './route-patterns';

export interface MetricLabels {
  [key: string]: string | number;
}

export interface Counter {
  increment(labels?: MetricLabels): void;
  get(labels?: MetricLabels): number;
}

export interface Timer {
  start(): () => void; // Returns function to end timer
  record(duration: number, labels?: MetricLabels): void;
  getStats(labels?: MetricLabels): { count: number; sum: number; avg: number };
}

export interface Gauge {
  set(value: number, labels?: MetricLabels): void;
  get(labels?: MetricLabels): number;
}

export interface Metrics {
  counter(name: string): Counter;
  timer(name: string): Timer;
  gauge(name: string): Gauge;
  getAll(): Record<string, unknown>;
  reset(): void;
}

class InMemoryMetrics implements Metrics {
  private counters = new Map<string, Map<string, number>>();
  private timers = new Map<string, Map<string, { count: number; sum: number }>>();
  private gauges = new Map<string, Map<string, number>>();

  private getLabelKey(labels?: MetricLabels): string {
    if (!labels) return '_default';
    return JSON.stringify(labels);
  }

  counter(name: string): Counter {
    if (!this.counters.has(name)) {
      this.counters.set(name, new Map());
    }

    const counterMap = this.counters.get(name)!;

    return {
      increment: (labels?: MetricLabels) => {
        const key = this.getLabelKey(labels);
        const current = counterMap.get(key) || 0;
        counterMap.set(key, current + 1);
      },
      get: (labels?: MetricLabels) => {
        const key = this.getLabelKey(labels);
        return counterMap.get(key) || 0;
      },
    };
  }

  timer(name: string): Timer {
    if (!this.timers.has(name)) {
      this.timers.set(name, new Map());
    }

    const timerMap = this.timers.get(name)!;

    return {
      start: () => {
        const startTime = Date.now();
        return () => {
          const duration = Date.now() - startTime;
          this.timer(name).record(duration);
        };
      },
      record: (duration: number, labels?: MetricLabels) => {
        const key = this.getLabelKey(labels);
        const current = timerMap.get(key) || { count: 0, sum: 0 };
        timerMap.set(key, {
          count: current.count + 1,
          sum: current.sum + duration,
        });
      },
      getStats: (labels?: MetricLabels) => {
        const key = this.getLabelKey(labels);
        const stats = timerMap.get(key) || { count: 0, sum: 0 };
        return {
          ...stats,
          avg: stats.count > 0 ? stats.sum / stats.count : 0,
        };
      },
    };
  }

  gauge(name: string): Gauge {
    if (!this.gauges.has(name)) {
      this.gauges.set(name, new Map());
    }

    const gaugeMap = this.gauges.get(name)!;

    return {
      set: (value: number, labels?: MetricLabels) => {
        const key = this.getLabelKey(labels);
        gaugeMap.set(key, value);
      },
      get: (labels?: MetricLabels) => {
        const key = this.getLabelKey(labels);
        return gaugeMap.get(key) || 0;
      },
    };
  }

  getAll(): Record<string, unknown> {
    const result: Record<string, unknown> = {};

    // Export counters with parsed labels
    for (const [name, counterMap] of this.counters) {
      const counterData: Record<string, unknown> = {};
      for (const [key, value] of counterMap) {
        const labelKey = key === '_default' ? 'total' : key;
        try {
          // Try to parse JSON labels back to readable format
          const labels = JSON.parse(labelKey);
          const readableKey = Object.entries(labels)
            .map(([k, v]) => `${k}=${v}`)
            .join(',');
          counterData[readableKey] = value;
        } catch {
          // If not JSON, use the key as-is
          counterData[labelKey] = value;
        }
      }
      result[name] = counterData;
    }

    // Export timers with parsed labels
    for (const [name, timerMap] of this.timers) {
      const timerData: Record<string, unknown> = {};
      for (const [key, value] of timerMap) {
        const labelKey = key === '_default' ? 'total' : key;
        try {
          // Try to parse JSON labels back to readable format
          const labels = JSON.parse(labelKey);
          const readableKey = Object.entries(labels)
            .map(([k, v]) => `${k}=${v}`)
            .join(',');
          timerData[readableKey] = {
            ...value,
            avg: value.count > 0 ? value.sum / value.count : 0,
          };
        } catch {
          // If not JSON, use the key as-is
          timerData[labelKey] = {
            ...value,
            avg: value.count > 0 ? value.sum / value.count : 0,
          };
        }
      }
      result[name] = timerData;
    }

    // Export gauges with parsed labels
    for (const [name, gaugeMap] of this.gauges) {
      const gaugeData: Record<string, unknown> = {};
      for (const [key, value] of gaugeMap) {
        const labelKey = key === '_default' ? 'current' : key;
        try {
          // Try to parse JSON labels back to readable format
          const labels = JSON.parse(labelKey);
          const readableKey = Object.entries(labels)
            .map(([k, v]) => `${k}=${v}`)
            .join(',');
          gaugeData[readableKey] = value;
          // Also export simplified keys when labels contain a single 'type'
          if (labels && typeof labels === 'object' && 'type' in labels && Object.keys(labels).length === 1) {
            const simpleKey = `type=${(labels as Record<string, unknown>).type}`;
            gaugeData[simpleKey] = value;
          }
        } catch {
          // If not JSON, use the key as-is
          gaugeData[labelKey] = value;
        }
      }
      result[name] = gaugeData;
    }

    return result;
  }

  reset(): void {
    this.counters.clear();
    this.timers.clear();
    this.gauges.clear();
  }
}

// Global metrics instance
let globalMetrics: Metrics;

// The process-memory sampler started by `initializeMetrics` (#888). Kept so it
// can be stopped on shutdown and replaced, not duplicated, on re-initialisation.
let processSampler: ReturnType<typeof setInterval> | undefined;

/**
 * Initialize the global metrics system
 */
export function initializeMetrics(): void {
  stopMetrics();
  globalMetrics = new InMemoryMetrics();

  // Initialize standard metrics
  const memoryUsage = globalMetrics.gauge('memory_usage');

  // Track process metrics
  processSampler = setInterval(() => {
    const memStats = process.memoryUsage();
    memoryUsage.set(memStats.heapUsed, { type: 'heap_used' });
    memoryUsage.set(memStats.heapTotal, { type: 'heap_total' });
    memoryUsage.set(memStats.external, { type: 'external' });
    memoryUsage.set(memStats.rss, { type: 'rss' });
  }, 10000); // Every 10 seconds
  // A sampler must never be the thing keeping the process alive.
  processSampler.unref?.();
}

/** Stop the process-memory sampler. Called on shutdown; safe to call twice. */
export function stopMetrics(): void {
  if (processSampler !== undefined) {
    clearInterval(processSampler);
    processSampler = undefined;
  }
}

/** Whether the process-memory sampler is running. Exported for tests. */
export function isMetricsSamplerRunning(): boolean {
  return processSampler !== undefined;
}

/**
 * Get the global metrics instance
 */
export function getMetrics(): Metrics {
  if (!globalMetrics) {
    initializeMetrics();
  }
  return globalMetrics;
}

/**
 * Standard metrics for HTTP requests.
 *
 * Both labels that come from the client are bounded (#888): `path` is the
 * matched route pattern or `unmatched` (`metricRouteFor`), and `method` is a
 * known verb or `OTHER`. The series maps are never evicted and requests are
 * recorded before authentication, so an unbounded label would let any client
 * grow them without limit.
 */
export function recordHttpRequest(method: string, path: string, status: number, duration: number): void {
  const metrics = getMetrics();
  const route = metricRouteFor(path);
  const verb = metricMethodFor(method);

  metrics.counter('http_requests').increment({
    method: verb,
    path: route,
    status: status.toString(),
    status_class: `${Math.floor(status / 100)}xx`,
  });

  metrics.timer('http_request_duration').record(duration, {
    method: verb,
    path: route,
    status: status.toString(),
  });
}

/**
 * Health metrics
 */
export function recordHealthCheck(component: string, healthy: boolean): void {
  const metrics = getMetrics();

  metrics.counter('health_checks').increment({
    component,
    status: healthy ? 'healthy' : 'unhealthy',
  });
}

/**
 * Service activation metrics
 */
export function recordServiceActivation(service: string, mode: 'real' | 'mock', success: boolean): void {
  const metrics = getMetrics();

  metrics.counter('service_activations').increment({
    service,
    mode,
    result: success ? 'success' : 'fallback',
  });
}

/**
 * Error metrics
 */
export function recordErrorMetric(errorCode: string, statusCode: number): void {
  const metrics = getMetrics();

  metrics.counter('errors').increment({
    code: errorCode,
    status: statusCode.toString(),
    status_class: `${Math.floor(statusCode / 100)}xx`,
  });
}
