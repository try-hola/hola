/**
 * The Authentik upgrade path (#862) and the Compose pins must agree: `scripts/install.sh`
 * steps an existing database through every release line in `authentik-upgrade-path.json`
 * before `up.sh` starts the pinned images, so a pin that moves without a matching last
 * step would jump lines, which Authentik does not support. The outpost must run the
 * server's version, so the LDAP pin moves with it.
 *
 * The script reads the file without jq or python, one step per line in a fixed key
 * order, so the file's form is checked here as well as its content.
 */
import { describe, test, expect } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYAML } from 'yaml';

import { AUTHENTIK_LDAP_IMAGE, AUTHENTIK_SERVER_IMAGE, authentikRunFlags } from '../helpers/authentik-image';

const COMPOSE_DIR = join(import.meta.dir, '../../../../compose');
const RAW = readFileSync(join(COMPOSE_DIR, 'authentik-upgrade-path.json'), 'utf8');

/** Upstream release lines, oldest first. A new line is appended here when the bump PR adds its step. */
const UPSTREAM_LINES = ['2025.10', '2025.12', '2026.2', '2026.5', '2026.8', '2026.11'];
const KEYS = ['line', 'version', 'server', 'ldap'];

interface Step {
  line: string;
  version: string;
  server: string;
  ldap: string;
}
const path = JSON.parse(RAW) as { format: number; steps: Step[] };
const last = path.steps[path.steps.length - 1]!;

interface ComposeService {
  image?: string;
  environment?: Record<string, string>;
  volumes?: string[];
  shm_size?: string;
}
const compose = parseYAML(readFileSync(join(COMPOSE_DIR, 'docker-compose.yml'), 'utf8')) as {
  services: Record<string, ComposeService>;
};
const pin = (service: string): string => {
  const image = compose.services[service]?.image;
  if (!image) throw new Error(`docker-compose.yml has no image for ${service}`);
  return image;
};

/** `repo:tag@sha256:digest` → its parts. */
function split(ref: string): { repo: string; tag: string; digest: string } {
  const m = /^([a-z0-9./_-]+):([A-Za-z0-9._-]+)@(sha256:[0-9a-f]{64})$/.exec(ref);
  if (!m) throw new Error(`not a tag@digest reference: ${ref}`);
  return { repo: m[1]!, tag: m[2]!, digest: m[3]! };
}

describe('authentik-upgrade-path.json', () => {
  test('is format 1 with at least one step', () => {
    expect(path.format).toBe(1);
    expect(path.steps.length).toBeGreaterThan(0);
  });

  test('every step is on one line, keys in order, as the script parses it', () => {
    const stepLines = RAW.split('\n')
      .filter((l) => l.includes('"version"'))
      .map((l) => l.trim().replace(/,$/, ''));
    expect(stepLines).toEqual(
      path.steps.map((s) => {
        expect(Object.keys(s)).toEqual(KEYS);
        return `{${KEYS.map((k) => `"${k}": "${s[k as keyof Step]}"`).join(', ')}}`;
      }),
    );
    expect(RAW).toMatch(/^\s*"format": 1,\s*$/m);
  });

  test('the steps are consecutive upstream release lines, each at a patch of its line', () => {
    const lines = path.steps.map((s) => s.line);
    const start = UPSTREAM_LINES.indexOf(lines[0]!);
    expect(start).toBeGreaterThanOrEqual(0);
    expect(lines).toEqual(UPSTREAM_LINES.slice(start, start + lines.length));
    for (const s of path.steps) expect(s.version).toMatch(new RegExp(`^${s.line.replace('.', '\\.')}\\.\\d+$`));
  });

  test('every image is pinned by the step version and a digest', () => {
    for (const s of path.steps) {
      for (const [key, repo] of [
        ['server', 'ghcr.io/goauthentik/server'],
        ['ldap', 'ghcr.io/goauthentik/ldap'],
      ] as const) {
        const ref = split(s[key]);
        expect({ step: s.version, repo: ref.repo, tag: ref.tag }).toEqual({ step: s.version, repo, tag: s.version });
      }
    }
  });
});

describe('the Compose Authentik pins equal the last step', () => {
  // The full patch tag, never the floating line (`2025.10@sha256:…` let pre-0.11 installs
  // drift across patches, and it hides a patch bump from Dependabot).
  test.each([
    ['authentik-server', 'server'],
    ['authentik-worker', 'server'],
    ['authentik-ldap', 'ldap'],
  ] as const)('%s', (service, key) => {
    expect(pin(service)).toBe(last[key]);
  });

  test('the server, the worker and the LDAP outpost run the same Authentik version', () => {
    expect(pin('authentik-worker')).toBe(pin('authentik-server'));
    expect(split(pin('authentik-ldap')).tag).toBe(split(pin('authentik-server')).tag);
  });
});

describe('the Compose Authentik services carry what the pinned release needs', () => {
  const both = ['authentik-server', 'authentik-worker'] as const;

  // 2025.12 moved local file storage to /data. The volume keeps its name and its
  // contents (the old /media tree), so it goes at /data/media; at /data every stored
  // file would move one level up.
  test.each(both)('%s mounts authentik-media at /data/media, and nothing at /media or /data', (service) => {
    const targets = (compose.services[service]?.volumes ?? []).map((v) => v.split(':'));
    expect(targets.filter(([, target]) => ['/media', '/data', '/data/media'].includes(target!))).toEqual([
      ['authentik-media', '/data/media'],
    ]);
  });

  // 2026.11 does not start without a Base URL; install.sh always writes HOLA_AUTHENTIK_PUBLIC_URL.
  test.each(both)('%s sets AUTHENTIK_WEB__BASE_URL from HOLA_AUTHENTIK_PUBLIC_URL', (service) => {
    expect(compose.services[service]?.environment?.AUTHENTIK_WEB__BASE_URL).toBe('${HOLA_AUTHENTIK_PUBLIC_URL:-}');
  });

  test("the server and the worker have the same shm_size, upstream's 512mb", () => {
    expect(both.map((s) => compose.services[s]?.shm_size)).toEqual(['512mb', '512mb']);
  });
});

describe('the integration suites run the pinned Authentik', () => {
  test('the shared helper reads the Compose pins', () => {
    expect(AUTHENTIK_SERVER_IMAGE).toBe(last.server);
    expect(AUTHENTIK_LDAP_IMAGE).toBe(last.ldap);
    expect(authentikRunFlags('http://127.0.0.1:1')).toEqual([
      '--shm-size',
      '512mb',
      '-e',
      'AUTHENTIK_WEB__BASE_URL=http://127.0.0.1:1',
    ]);
  });

  // A suite that named its own image drifted from the pin before (a floating `2025.10` tag).
  test('no suite names an Authentik image itself', () => {
    const dir = join(import.meta.dir, '../integration');
    const offenders = readdirSync(dir)
      .filter((f) => f.endsWith('.ts'))
      .filter((f) => /goauthentik\/(server|ldap)/.test(readFileSync(join(dir, f), 'utf8')));
    expect(offenders).toEqual([]);
  });
});

describe('the upgrade walk runs once, in its own workflow', () => {
  const SERVER_DIR = join(import.meta.dir, '../../..');
  const REPO = join(SERVER_DIR, '../..');
  const scripts = (
    JSON.parse(readFileSync(join(SERVER_DIR, 'package.json'), 'utf8')) as { scripts: Record<string, string> }
  ).scripts;
  const itScripts = Object.entries(scripts).filter(
    ([name]) => name.startsWith('test:integration') || name === 'test:traefik',
  );

  test('every *.it.ts is named by exactly one integration script', () => {
    const files = readdirSync(join(import.meta.dir, '../integration')).filter((f) => f.endsWith('.it.ts'));
    const counts = files.map((f) => ({
      f,
      scripts: itScripts
        .filter(([, cmd]) => cmd.split(/\s+/).includes(`./src/__tests__/integration/${f}`))
        .map(([n]) => n),
    }));
    expect(counts.filter((c) => c.scripts.length !== 1)).toEqual([]);
  });

  test('authentik-upgrade.it.ts runs only in authentik-upgrade.yml, never in the Integration job', () => {
    expect(scripts['test:integration:authentik-upgrade']).toBe(
      'bun test ./src/__tests__/integration/authentik-upgrade.it.ts',
    );
    const walk = readFileSync(join(REPO, '.github/workflows/authentik-upgrade.yml'), 'utf8');
    const integration = readFileSync(join(REPO, '.github/workflows/integration.yml'), 'utf8');
    expect(walk).toContain('bun run test:integration:authentik-upgrade');
    expect(integration).not.toContain('authentik-upgrade');
    // It starts whenever something the walk runs changes.
    for (const path of [
      'packages/compose/authentik-upgrade-path.json',
      'packages/compose/scripts/authentik-upgrade.sh',
      'packages/compose/docker-compose.yml',
      'packages/server/src/services/core/provisioner.ts',
      'packages/server/src/__tests__/integration/authentik-upgrade.it.ts',
      '.github/workflows/authentik-upgrade.yml',
    ]) {
      expect({ path, listed: walk.split(`- ${path}\n`).length - 1 }).toEqual({ path, listed: 2 });
    }
    expect(walk).toMatch(/^ {2}workflow_dispatch:\s*$/m);
  });
});
