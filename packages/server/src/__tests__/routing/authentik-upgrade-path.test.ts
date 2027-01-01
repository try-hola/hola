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
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYAML } from 'yaml';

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

const compose = parseYAML(readFileSync(join(COMPOSE_DIR, 'docker-compose.yml'), 'utf8')) as {
  services: Record<string, { image?: string }>;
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
  // The Compose file may still name the line (`2025.10@sha256:…`, the form before #862)
  // or the full patch (`2025.10.4@sha256:…`); either way it is the last step's image.
  test.each([
    ['authentik-server', 'server'],
    ['authentik-worker', 'server'],
    ['authentik-ldap', 'ldap'],
  ] as const)('%s', (service, key) => {
    const composed = split(pin(service));
    const step = split(last[key]);
    expect(composed.repo).toBe(step.repo);
    expect(composed.digest).toBe(step.digest);
    expect([last.version, last.line]).toContain(composed.tag);
  });

  test('the server, the worker and the LDAP outpost run the same Authentik version', () => {
    expect(pin('authentik-worker')).toBe(pin('authentik-server'));
    expect(split(pin('authentik-ldap')).tag).toBe(split(pin('authentik-server')).tag);
  });
});
