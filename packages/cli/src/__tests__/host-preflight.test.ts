import { describe, expect, it } from 'vitest';

import {
  evaluateHostPreflight,
  formatCheckProblems,
  hostRequirementsProbe,
  parseHostProbe,
  publishedPorts,
} from '../lib/host-preflight';

const GIB = 1024 * 1024;
const GOOD = {
  docker: 'ok', compose: 'ok', dockerperm: 'ok', curl: 'ok', tar: 'ok',
  mem_kb: String(8 * GIB), disk_kb: String(50 * GIB), arch: 'x86_64', os: 'debian-12',
  port80: 'free', port443: 'free', ip: '192.168.1.10',
};
const opts = { authMode: 'sso' as const, freshInstall: true, dir: '/opt/hola' };
const byName = (r: ReturnType<typeof evaluateHostPreflight>, n: string) => r.find((c) => c.name === n);

describe('evaluateHostPreflight (spec 016, US1)', () => {
  it('checks the configured proxy ports, not 80/443 (review of spec 016)', () => {
    const ports = { http: 8080, https: 8443 };
    const ok = evaluateHostPreflight({ ...GOOD, port80: 'busy', port443: 'busy', port8080: 'free', port8443: 'free' }, { ...opts, ports });
    expect(ok.every((c) => c.status === 'pass')).toBe(true);
    expect(byName(ok, 'Port 8443')?.status).toBe('pass');
    const busy = evaluateHostPreflight({ ...GOOD, port8080: 'free', port8443: 'busy' }, { ...opts, ports });
    expect(byName(busy, 'Port 8443')?.status).toBe('fail');
    expect(byName(busy, 'Port 8443')?.action).toMatch(/TRAEFIK_HTTPS_PORT/);
  });

  it('reads the published ports from the config; anything but a port number is the default', () => {
    expect(publishedPorts({})).toEqual({ http: 80, https: 443 });
    expect(publishedPorts({ TRAEFIK_HTTP_PORT: ' 8080 ', TRAEFIK_HTTPS_PORT: '8443' })).toEqual({ http: 8080, https: 8443 });
    expect(publishedPorts({ TRAEFIK_HTTP_PORT: '80; rm -rf /', TRAEFIK_HTTPS_PORT: '70000' })).toEqual({ http: 80, https: 443 });
    expect(hostRequirementsProbe("'/opt/hola'", [8080, 8443])).toContain('for p in 8080 8443;');
    expect(hostRequirementsProbe("'/opt/hola'", [Number.NaN, 1.5])).toContain('for p in 80 443;');
  });

  it('passes a host that meets every requirement', () => {
    const r = evaluateHostPreflight(GOOD, opts);
    expect(r.every((c) => c.status === 'pass')).toBe(true);
  });

  it('fails without docker and names the install command', () => {
    const c = byName(evaluateHostPreflight({ ...GOOD, docker: 'missing' }, opts), 'Docker + Compose v2');
    expect(c?.status).toBe('fail');
    expect(c?.action).toMatch(/get\.docker\.com/);
  });

  it('fails without the compose plugin', () => {
    const c = byName(evaluateHostPreflight({ ...GOOD, compose: 'missing' }, opts), 'Docker + Compose v2');
    expect(c?.status).toBe('fail');
    expect(c?.detail).toMatch(/Compose v2/);
  });

  it('fails below the SSO memory minimum and warns below the recommendation', () => {
    expect(byName(evaluateHostPreflight({ ...GOOD, mem_kb: String(2.5 * GIB) }, opts), 'Memory')?.status).toBe('fail');
    expect(byName(evaluateHostPreflight({ ...GOOD, mem_kb: String(4 * GIB) }, opts), 'Memory')?.status).toBe('warn');
  });

  it('uses the lower memory floor without SSO', () => {
    const none = { ...opts, authMode: 'none' as const };
    expect(byName(evaluateHostPreflight({ ...GOOD, mem_kb: String(2.5 * GIB) }, none), 'Memory')?.status).toBe('warn');
    expect(byName(evaluateHostPreflight({ ...GOOD, mem_kb: String(1.5 * GIB) }, none), 'Memory')?.status).toBe('fail');
  });

  it('fails on low disk and warns below the recommendation', () => {
    const fail = byName(evaluateHostPreflight({ ...GOOD, disk_kb: String(5 * GIB) }, opts), 'Disk space');
    expect(fail?.status).toBe('fail');
    expect(fail?.detail).toContain('/opt/hola');
    expect(byName(evaluateHostPreflight({ ...GOOD, disk_kb: String(15 * GIB) }, opts), 'Disk space')?.status).toBe('warn');
  });

  it('fails when 80 or 443 is busy on a fresh install, ignores ports otherwise', () => {
    const r = evaluateHostPreflight({ ...GOOD, port443: 'busy' }, opts);
    expect(byName(r, 'Port 443')?.status).toBe('fail');
    expect(byName(r, 'Port 443')?.action).toMatch(/ss -ltnp/);
    const upd = evaluateHostPreflight({ ...GOOD, port443: 'busy' }, { ...opts, freshInstall: false });
    expect(byName(upd, 'Port 443')).toBeUndefined();
  });

  it('reports unmeasured values as warnings that say unknown — never a pass', () => {
    const r = evaluateHostPreflight(
      { ...GOOD, mem_kb: 'unknown', disk_kb: 'unknown', arch: 'unknown', port80: 'unknown', port443: 'unknown' },
      opts,
    );
    for (const n of ['Memory', 'Disk space', 'CPU architecture', 'Port 80', 'Port 443']) {
      const c = byName(r, n);
      expect(c?.status, n).toBe('warn');
      expect(`${c?.detail}`, n).toMatch(/unknown/);
    }
  });

  it('rejects an unsupported architecture', () => {
    expect(byName(evaluateHostPreflight({ ...GOOD, arch: 'armv7l' }, opts), 'CPU architecture')?.status).toBe('fail');
  });

  it('every non-pass check carries an action and the formatter prints it', () => {
    const r = evaluateHostPreflight(
      { docker: 'ok', compose: 'ok', dockerperm: 'fail', curl: 'missing', tar: 'ok', mem_kb: '1', disk_kb: '1', arch: 'x86_64', port80: 'busy', port443: 'free' },
      opts,
    );
    const bad = r.filter((c) => c.status !== 'pass');
    expect(bad.length).toBeGreaterThan(3);
    for (const c of bad) expect(c.action, c.name).toBeTruthy();
    const lines = formatCheckProblems(r).join('\n');
    expect(lines).toContain('FAIL  Memory');
    expect(lines).toContain('→ ');
  });
});

describe('host probe', () => {
  it('parses key=value lines', () => {
    expect(parseHostProbe('mem_kb=123\n disk_kb=unknown \nnoise\nport80=free')).toEqual({
      mem_kb: '123', disk_kb: 'unknown', port80: 'free',
    });
  });

  it('runs under sh and emits every key (local smoke)', async () => {
    const { systemRunner } = await import('../lib/runner');
    const r = await systemRunner().local('sh', ['-c', hostRequirementsProbe("'/nonexistent/hola-dir'")], { timeoutMs: 10_000 });
    expect(r.code).toBe(0);
    const p = parseHostProbe(r.stdout);
    for (const k of ['mem_kb', 'disk_kb', 'arch', 'os', 'port80', 'port443', 'ip']) expect(p[k], k).toBeTruthy();
    expect(Number(p.disk_kb)).toBeGreaterThan(0);
  });
});
