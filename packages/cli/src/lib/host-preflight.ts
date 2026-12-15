// Host requirements preflight (spec 016, US1 / readiness task 16).
//
// One remote probe reports key=value lines; a pure evaluator turns them into
// checks that each carry the action an operator should take. A `fail` stops
// `hola bootstrap` before it changes anything on the host; `hola doctor --host`
// reuses the same probe and evaluator so the two can never disagree.
//
// Values the probe could not measure come back as `unknown` and are reported as
// a warning that says so — never as a pass.

import type { CheckResult } from '../install/checks';

/** Minimum and recommended memory, by auth mode (GiB). Documented in docs/GETTING_STARTED.md. */
export const MIN_RAM_GIB = { sso: 3, none: 2 } as const;
export const REC_RAM_GIB = { sso: 6, none: 4 } as const;
/** Minimum and recommended free disk for the install dir's filesystem (GiB). */
export const MIN_DISK_GIB = 10;
export const REC_DISK_GIB = 20;

const KIB_PER_GIB = 1024 * 1024;

/**
 * Remote probe for the new measurements. Appended to bootstrap's existing
 * probe (docker/compose/curl/tar/permissions/existing install). Every line
 * degrades to `unknown` rather than failing the probe.
 * `dir` must already be shell-quoted.
 */
export function hostRequirementsProbe(qdir: string, ports: readonly number[] = [80, 443]): string {
  // Only integers reach the shell (they come from .env, which is operator text).
  const portList = ports.filter((p) => Number.isInteger(p) && p > 0 && p < 65536).join(' ') || '80 443';
  return [
    "m=$(awk '/^MemTotal:/{print $2}' /proc/meminfo 2>/dev/null); echo \"mem_kb=${m:-unknown}\"",
    // Free space on the nearest existing ancestor of the install dir.
    `d=${qdir}; while [ ! -d "$d" ] && [ "$d" != / ]; do d=$(dirname "$d"); done; ` +
      "f=$(df -Pk \"$d\" 2>/dev/null | awk 'NR==2{print $4}'); echo \"disk_kb=${f:-unknown}\"",
    'echo "arch=$(uname -m 2>/dev/null || echo unknown)"',
    "o=$(. /etc/os-release 2>/dev/null && echo \"$ID-$VERSION_ID\"); echo \"os=${o:-unknown}\"",
    `for p in ${portList}; do if command -v ss >/dev/null 2>&1; then ` +
      "if [ -n \"$(ss -Hltn \"sport = :$p\" 2>/dev/null)\" ]; then echo \"port$p=busy\"; else echo \"port$p=free\"; fi; " +
      'else echo "port$p=unknown"; fi; done',
    "i=$(hostname -I 2>/dev/null | awk '{print $1}'); echo \"ip=${i:-unknown}\"",
  ].join('; ');
}

export type HostProbe = Record<string, string>;

export function parseHostProbe(stdout: string): HostProbe {
  const out: HostProbe = {};
  for (const line of stdout.split('\n')) {
    const t = line.trim();
    const eq = t.indexOf('=');
    if (eq > 0) out[t.slice(0, eq)] = t.slice(eq + 1);
  }
  return out;
}

export interface HostPreflightOptions {
  /** `sso` when the install uses Authentik (HOLA_AUTH_MODE=authentik). */
  authMode: 'sso' | 'none';
  /** Fresh install: ports 80/443 must be free. An existing install holds them itself. */
  freshInstall: boolean;
  /** Install dir, for messages. */
  dir: string;
  /**
   * Host ports the proxy will publish (TRAEFIK_HTTP_PORT / TRAEFIK_HTTPS_PORT,
   * default 80/443). Only these must be free.
   */
  ports?: { http: number; https: number };
}

/** The host ports a config publishes the proxy on (docker-compose.yml defaults 80/443). */
export function publishedPorts(config: Record<string, string | undefined>): { http: number; https: number } {
  const port = (v: string | undefined, dflt: number) => {
    const t = v?.trim();
    if (!t || !/^\d+$/.test(t)) return dflt;
    const n = Number(t);
    return n > 0 && n < 65536 ? n : dflt;
  };
  return { http: port(config.TRAEFIK_HTTP_PORT, 80), https: port(config.TRAEFIK_HTTPS_PORT, 443) };
}

function kib(v: string | undefined): number | null {
  if (v == null || v === '' || v === 'unknown') return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

function gib(k: number): string {
  return `${(k / KIB_PER_GIB).toFixed(1)} GiB`;
}

const SUPPORTED_ARCH = new Set(['x86_64', 'amd64', 'aarch64', 'arm64']);

/** Turn a probe into checks with actions. Pure: no I/O. */
export function evaluateHostPreflight(probe: HostProbe, opts: HostPreflightOptions): CheckResult[] {
  const results: CheckResult[] = [];

  // Docker + Compose + permissions + tools (the existing bootstrap rules).
  if (probe.docker !== 'ok' || probe.compose !== 'ok') {
    results.push({
      name: 'Docker + Compose v2',
      status: 'fail',
      detail: probe.docker !== 'ok' ? 'docker is not installed' : 'the Compose v2 plugin is missing',
      action: 'Install Docker Engine with the Compose plugin: curl -fsSL https://get.docker.com | sh',
    });
  } else {
    results.push({ name: 'Docker + Compose v2', status: 'pass' });
  }
  if (probe.docker === 'ok') {
    results.push(
      probe.dockerperm === 'ok'
        ? { name: 'Docker permission', status: 'pass' }
        : {
            name: 'Docker permission',
            status: 'fail',
            detail: "this SSH user can't run docker",
            action: 'sudo usermod -aG docker $USER, then reconnect',
          },
    );
  }
  if (probe.curl !== 'ok' || probe.tar !== 'ok') {
    results.push({
      name: 'curl + tar',
      status: 'fail',
      detail: `missing: ${[probe.curl !== 'ok' && 'curl', probe.tar !== 'ok' && 'tar'].filter(Boolean).join(', ')}`,
      action: 'Install them, e.g. sudo apt-get install -y curl tar',
    });
  }

  // Memory.
  const mem = kib(probe.mem_kb);
  const minRam = MIN_RAM_GIB[opts.authMode];
  const recRam = REC_RAM_GIB[opts.authMode];
  const modeLabel = opts.authMode === 'sso' ? 'with SSO' : 'without SSO';
  if (mem == null) {
    results.push({
      name: 'Memory',
      status: 'warn',
      detail: 'could not be measured (unknown)',
      action: `Make sure the host has at least ${minRam} GiB of RAM (${recRam} GiB recommended) ${modeLabel}`,
    });
  } else if (mem < minRam * KIB_PER_GIB) {
    results.push({
      name: 'Memory',
      status: 'fail',
      detail: `${gib(mem)} — Hola ${modeLabel} needs at least ${minRam} GiB`,
      action: `Give the host at least ${minRam} GiB of RAM (${recRam} GiB recommended)`,
    });
  } else if (mem < recRam * KIB_PER_GIB) {
    results.push({
      name: 'Memory',
      status: 'warn',
      detail: `${gib(mem)} — below the ${recRam} GiB recommended ${modeLabel}`,
      action: `Apps may be slow or killed under memory pressure; ${recRam} GiB is recommended`,
    });
  } else {
    results.push({ name: 'Memory', status: 'pass', detail: gib(mem) });
  }

  // Disk.
  const disk = kib(probe.disk_kb);
  if (disk == null) {
    results.push({
      name: 'Disk space',
      status: 'warn',
      detail: `free space for ${opts.dir} could not be measured (unknown)`,
      action: `Make sure at least ${MIN_DISK_GIB} GiB is free (${REC_DISK_GIB} GiB recommended)`,
    });
  } else if (disk < MIN_DISK_GIB * KIB_PER_GIB) {
    results.push({
      name: 'Disk space',
      status: 'fail',
      detail: `${gib(disk)} free for ${opts.dir} — at least ${MIN_DISK_GIB} GiB is needed`,
      action: `Free or add space (images, volumes and backups live there); ${REC_DISK_GIB} GiB recommended`,
    });
  } else if (disk < REC_DISK_GIB * KIB_PER_GIB) {
    results.push({
      name: 'Disk space',
      status: 'warn',
      detail: `${gib(disk)} free — below the ${REC_DISK_GIB} GiB recommended`,
      action: 'Each app adds its images and data; plan for more space',
    });
  } else {
    results.push({ name: 'Disk space', status: 'pass', detail: `${gib(disk)} free` });
  }

  // Architecture.
  const arch = probe.arch;
  if (!arch || arch === 'unknown') {
    results.push({ name: 'CPU architecture', status: 'warn', detail: 'unknown', action: 'Hola images are published for x86_64 and arm64' });
  } else if (!SUPPORTED_ARCH.has(arch)) {
    results.push({
      name: 'CPU architecture',
      status: 'fail',
      detail: `${arch} is not supported`,
      action: 'Use an x86_64 or arm64 host',
    });
  } else {
    results.push({ name: 'CPU architecture', status: 'pass', detail: arch });
  }

  // The proxy's host ports (fresh install only; 80/443 unless configured).
  if (opts.freshInstall) {
    const ports = opts.ports ?? { http: 80, https: 443 };
    for (const port of [...new Set([ports.http, ports.https])]) {
      const v = probe[`port${port}`];
      if (v === 'busy') {
        results.push({
          name: `Port ${port}`,
          status: 'fail',
          detail: 'already in use on the host',
          action: `Stop whatever listens on ${port} (sudo ss -ltnp 'sport = :${port}' shows it), or publish Hola's proxy on another port with TRAEFIK_HTTP_PORT / TRAEFIK_HTTPS_PORT`,
        });
      } else if (v === 'free') {
        results.push({ name: `Port ${port}`, status: 'pass' });
      } else {
        results.push({
          name: `Port ${port}`,
          status: 'warn',
          detail: 'could not be checked (unknown)',
          action: `Make sure nothing else listens on ${port}`,
        });
      }
    }
  }

  return results;
}

/** Render non-pass checks as lines, each followed by its action. */
export function formatCheckProblems(results: CheckResult[]): string[] {
  const lines: string[] = [];
  for (const r of results) {
    if (r.status === 'pass') continue;
    lines.push(`  ${r.status === 'fail' ? 'FAIL' : 'WARN'}  ${r.name}${r.detail ? `: ${r.detail}` : ''}`);
    if (r.action) lines.push(`        → ${r.action}`);
  }
  return lines;
}
