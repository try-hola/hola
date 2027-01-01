/**
 * Static and hermetic checks of the MCP part of the platform compose stack
 * (spec 002 foundation, contracts/gateway-config.md § Secret file layout): the
 * five named volumes, the server's mounts and environment passthrough, and the
 * `mcp-init` one-shot that sets owners and modes and writes the bootstrap
 * gateway configuration only when none exists.
 */
import { describe, test, expect, beforeEach, afterEach } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse as parseYAML } from 'yaml';

import { MCP_VOLUMES } from '../../services/core/mcp/types';
import { composeDoc, mcpInitBootstrapText, mcpInitScript } from './compose-helpers';

const MOUNTS = {
  gateway: '/data/runtime/mcp/gateway',
  secrets: '/data/runtime/mcp/secrets',
  adapter: '/data/runtime/mcp/adapter',
  usage: '/data/runtime/mcp/usage',
  sockets: '/data/runtime/mcp/sockets',
} as const;

const ENV_KEYS = [
  'HOLA_MCP_ENABLED',
  'HOLA_MCP_DOMAIN',
  'HOLA_MCP_EXPOSURE',
  'HOLA_MCP_PRIVATE_SOURCES',
  'HOLA_MCP_RATE_LIMIT_PER_MINUTE',
  'HOLA_MCP_RESPONSE_IDLE_TIMEOUT_SECONDS',
  'HOLA_MCP_MAX_IN_FLIGHT',
  'HOLA_MCP_GATEWAY_CONTAINER',
  'HOLA_MCP_AUTH_CONTAINER',
  'HOLA_MCP_GATEWAY_IMAGE',
];

describe('compose: MCP volumes', () => {
  test('the five volumes are declared with explicit, fixed names', () => {
    const { volumes } = composeDoc();
    for (const [key, name] of Object.entries(MCP_VOLUMES)) {
      expect(volumes[name], `volume ${name} (${key}) is not declared`).toBeDefined();
      expect(volumes[name]?.name, `volume ${name} must carry an explicit name:`).toBe(name);
    }
  });

  test('no MCP volume is hola-data, and hola-data is not renamed', () => {
    const { volumes } = composeDoc();
    for (const name of Object.values(MCP_VOLUMES)) expect(name).not.toBe('hola-data');
    expect(Object.keys(volumes)).toContain('hola-data');
    expect(volumes['hola-data']?.name).toBeUndefined();
  });
});

describe('compose: server mounts and environment', () => {
  test('the server mounts each volume under /data/runtime/mcp/, and the usage volume read-only', () => {
    const mounts = composeDoc().services.server!.volumes as string[];
    for (const key of ['gateway', 'secrets', 'adapter', 'sockets'] as const) {
      expect(mounts).toContain(`${MCP_VOLUMES[key]}:${MOUNTS[key]}`);
    }
    expect(mounts).toContain(`${MCP_VOLUMES.usage}:${MOUNTS.usage}:ro`);
    // hola-data is still mounted whole, and the MCP mounts are nested paths of it.
    expect(mounts).toContain('hola-data:/data');
  });

  test('the server passes through the nine HOLA_MCP_* keys, defaulting the switch off', () => {
    const env = composeDoc().services.server!.environment as string[];
    for (const key of ENV_KEYS)
      expect(
        env.some((e) => e.startsWith(`${key}=`)),
        `${key} is not passed through`,
      ).toBe(true);
    expect(env).toContain('HOLA_MCP_ENABLED=${HOLA_MCP_ENABLED:-false}');
    // Everything else defaults to blank (unset): no behavior is configured by the foundation.
    for (const key of ENV_KEYS.filter((k) => k !== 'HOLA_MCP_ENABLED')) expect(env).toContain(`${key}=\${${key}:-}`);
  });
});

describe('compose: mcp-init', () => {
  test('is a one-shot in the `mcp` profile on the image traefik-init already uses, with no published port', () => {
    const { services } = composeDoc();
    const init = services['mcp-init']!;
    expect(init.profiles).toEqual(['mcp']);
    expect(init.image).toMatch(/^traefik:v3\.5\.6@sha256:[0-9a-f]{64}$/);
    expect(init.image).toBe(services['traefik-init']!.image);
    expect(init.restart).toBe('no');
    expect(init.ports).toBeUndefined();
  });

  test('mounts the five MCP volumes and nothing else (never hola-data, never the Docker socket)', () => {
    const init = composeDoc().services['mcp-init']!;
    const mounted = (init.volumes as string[]).map((v) => v.split(':')[0]);
    expect(mounted.sort()).toEqual(Object.values(MCP_VOLUMES).sort());
  });

  test("no service other than the server, mcp-init and the slices' own services mounts an MCP volume", () => {
    // Each slice that builds a container lists the volumes that container may mount, and no others.
    // Slice 03's `mcp-gateway` is skipped below (compose-gateway.test.ts pins its volumes).
    // Slice 04: the auth adapter mounts its store read-only and its own usage volume (compose-adapter.test.ts).
    const allowed: Record<string, string[]> = {
      'mcp-auth': [MCP_VOLUMES.adapter, MCP_VOLUMES.usage],
    };
    const { services } = composeDoc();
    for (const [name, svc] of Object.entries(services)) {
      // `mcp-gateway` (slice 03) mounts its own three volumes; compose-gateway.test.ts pins exactly which.
      if (name === 'server' || name === 'mcp-init' || name === 'mcp-gateway') continue;
      for (const v of (svc.volumes ?? []) as string[]) {
        const volume = v.split(':')[0]!;
        if (!Object.values(MCP_VOLUMES).includes(volume as never)) continue;
        expect(allowed[name] ?? [], `${name} mounts ${v}`).toContain(volume);
      }
    }
  });

  test('no MCP-profile service publishes a host port', () => {
    for (const [name, svc] of Object.entries(composeDoc().services)) {
      if ((svc.profiles ?? []).includes('mcp')) expect(svc.ports, `${name} must not publish ports`).toBeUndefined();
    }
  });

  describe('the script, run against a scratch directory', () => {
    const OWNER_LOG = 'owners.log';
    let root: string;

    /** The script with `/mcp/` pointed at a scratch directory and `chown` recorded (a test cannot chown to 64990). */
    function run(): void {
      const script = mcpInitScript().replaceAll('/mcp/', `${root}/mcp/`);
      execFileSync('sh', ['-c', `chown() { echo "chown $*" >> ${join(root, OWNER_LOG)}; }\n${script}`], {
        stdio: 'pipe',
      });
    }

    beforeEach(() => {
      root = mkdtempSync(join(tmpdir(), 'mcp-init-'));
      execFileSync('mkdir', ['-p', join(root, 'mcp')]);
    });
    afterEach(() => rmSync(root, { recursive: true, force: true }));

    const mode = (p: string) => (statSync(join(root, 'mcp', p)).mode & 0o7777).toString(8);
    const owners = () => readFileSync(join(root, OWNER_LOG), 'utf8').trim().split('\n');

    test.skipIf(process.platform === 'win32')('creates each directory with the contract owner and mode', () => {
      run();
      expect(mode('gateway')).toBe('755');
      expect(mode('secrets')).toBe('2750');
      expect(mode('adapter')).toBe('2750');
      expect(mode('usage')).toBe('700');
      expect(mode('sockets')).toBe('700');
      const o = owners().map((l) => l.replace(root, ''));
      expect(o).toContain('chown 0:0 /mcp/gateway');
      expect(o).toContain('chown 0:64990 /mcp/secrets');
      expect(o).toContain('chown 0:64991 /mcp/adapter');
      expect(o).toContain('chown 65533:65533 /mcp/usage');
      expect(o).toContain('chown 65532:65532 /mcp/sockets');
    });

    test.skipIf(process.platform === 'win32')(
      'writes the bootstrap as config.yaml 0644 when none exists, and no temp file remains',
      () => {
        run();
        const file = join(root, 'mcp', 'gateway', 'config.yaml');
        expect(readFileSync(file, 'utf8')).toBe(mcpInitBootstrapText());
        expect((statSync(file).mode & 0o7777).toString(8)).toBe('644');
        expect(existsSync(join(root, 'mcp', 'gateway', '.bootstrap.tmp'))).toBe(false);
      },
    );

    test.skipIf(process.platform === 'win32')(
      'never replaces an existing config.yaml (Hola owns it after the first render)',
      () => {
        run();
        const file = join(root, 'mcp', 'gateway', 'config.yaml');
        writeFileSync(file, '# rendered by Hola, generation 12\n');
        chmodSync(file, 0o644);
        run();
        expect(readFileSync(file, 'utf8')).toBe('# rendered by Hola, generation 12\n');
      },
    );

    test.skipIf(process.platform === 'win32')('is idempotent: a second run changes nothing it already set', () => {
      run();
      const before = readFileSync(join(root, 'mcp', 'gateway', 'config.yaml'), 'utf8');
      run();
      expect(readFileSync(join(root, 'mcp', 'gateway', 'config.yaml'), 'utf8')).toBe(before);
      expect(mode('secrets')).toBe('2750');
    });
  });

  describe('the bootstrap document', () => {
    type Bootstrap = {
      config: unknown;
      gateways?: unknown;
      binds?: unknown;
      frontendPolicies: { networkAuthorization: { rules: unknown } };
      routes: Array<{
        name: string;
        matches: unknown;
        backends?: unknown;
        policies: { directResponse: { status: number } };
      }>;
    };
    const doc = () => parseYAML(mcpInitBootstrapText()) as Bootstrap;

    test('serves nothing: a front rule that allows nothing, and one /mcp route answering 503 with no backend', () => {
      const d = doc();
      expect(d.frontendPolicies.networkAuthorization.rules).toEqual([{ allow: 'false' }]);
      expect(d.routes).toHaveLength(1);
      const route = d.routes[0];
      expect(route.name).toBe('hola-mcp-g0');
      expect(route.matches).toEqual([{ path: { exact: '/mcp' } }]);
      expect(route.policies.directResponse.status).toBe(503);
      expect(route.backends).toBeUndefined();
    });

    test('names no target, no adapter, no credential, and is in the routes form', () => {
      const text = mcpInitBootstrapText();
      expect(text).not.toMatch(/extAuthz|mcpAuthorization|backendAuth|targets:|\.token|binds:|jwks|apiKey/i);
      const d = doc();
      expect(d.gateways).toEqual({ default: { port: 3000 } });
      expect(d.binds).toBeUndefined();
    });

    test('carries the hardened config section: unix-socket admin, stats and readiness, read-only storage, DNS cap, no IPv6', () => {
      expect(doc().config).toEqual({
        enableIpv6: false,
        adminAddr: 'unix:/run/agentgateway/admin.sock',
        statsAddr: 'unix:/run/agentgateway/stats.sock',
        readinessAddr: 'unix:/run/agentgateway/ready.sock',
        storage: { mode: 'readOnly' },
        dns: { maxTtl: '5s' },
      });
    });
  });
});
