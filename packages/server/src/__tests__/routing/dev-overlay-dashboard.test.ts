/**
 * The dev overlay's Traefik dashboard router (hola#689). TRAEFIK_DASHBOARD_DOMAIN
 * is blank by default since hola#546, so a rule built from it alone renders
 * `Host(``)`, which Traefik rejects, and the dev dashboard is gone out of the
 * box. The rule falls back to the dev host the README's /etc/hosts line names.
 */

import { describe, test, expect } from 'bun:test';
import { readFileSync } from 'fs';
import { join } from 'path';
import { parse as parseYAML } from 'yaml';

const COMPOSE_DIR = join(import.meta.dir, '../../../../compose');

describe('dev overlay: Traefik dashboard router', () => {
  const doc = parseYAML(readFileSync(join(COMPOSE_DIR, 'docker-compose.dev.yml'), 'utf8'));
  const rule = String(doc.services.traefik.labels['traefik.http.routers.traefik.rule']);

  test('a blank TRAEFIK_DASHBOARD_DOMAIN falls back to a real host, never Host(``)', () => {
    const m = /^Host\(`\$\{TRAEFIK_DASHBOARD_DOMAIN:-([^}`]+)\}`\)$/.exec(rule);
    expect(m, `rule ${rule} has no non-empty fallback for a blank TRAEFIK_DASHBOARD_DOMAIN`).not.toBeNull();
    expect(m![1]).toBe('traefik.local.hola');
  });

  test("the fallback is a host the README's dev /etc/hosts line names", () => {
    const readme = readFileSync(join(COMPOSE_DIR, 'README.md'), 'utf8');
    const hostsLine = readme.split('\n').find((l) => l.startsWith('127.0.0.1 ')) ?? '';
    expect(hostsLine.split(/\s+/)).toContain('traefik.local.hola');
  });
});
