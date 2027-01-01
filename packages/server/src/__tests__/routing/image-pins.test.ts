/**
 * What the platform runs is fixed by the repository, not by what a registry or an
 * apt repository serves on the day (#891): every third-party image in every
 * shipped Compose file is `tag@sha256:<digest>`, and the server image installs
 * exact Docker CLI and Compose plugin versions.
 */
import { describe, test, expect } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYAML } from 'yaml';

const COMPOSE_DIR = join(import.meta.dir, '../../../../compose');
const PINNED = /^[a-z0-9./_-]+:[A-Za-z0-9._-]+@sha256:[0-9a-f]{64}$/;
/** Hola's own images: the release's IMAGES file supplies their digests at install time. */
const OWN = /^\$\{HOLA_(SERVER|WEB)_IMAGE:-ghcr\.io\/try-hola\/(server|web):\$\{HOLA_VERSION:-latest\}\}$/;

const images = readdirSync(COMPOSE_DIR)
  .filter((f) => /^docker-compose.*\.yml$/.test(f))
  .flatMap((file) => {
    const doc = parseYAML(readFileSync(join(COMPOSE_DIR, file), 'utf8')) as {
      services: Record<string, { image?: string }>;
    };
    return Object.entries(doc.services).flatMap(([service, { image }]) =>
      image ? [{ at: `${file} ${service}`, image }] : [],
    );
  });

describe('platform image pins', () => {
  test('every third-party image carries a tag and a digest', () => {
    const thirdParty = images.filter(({ image }) => !OWN.test(image));
    expect(thirdParty.map((i) => i.at)).toContain('docker-compose.yml authentik-server');
    expect(thirdParty.filter(({ image }) => !PINNED.test(image))).toEqual([]);
  });

  test('a repeated image has one digest everywhere', () => {
    const byTag = new Map<string, Set<string>>();
    for (const { image } of images.filter(({ image }) => !OWN.test(image))) {
      const [ref, digest] = image.split('@') as [string, string];
      byTag.set(ref, (byTag.get(ref) ?? new Set()).add(digest));
    }
    expect([...byTag].filter(([, digests]) => digests.size > 1)).toEqual([]);
  });
});

describe('server image apt pins', () => {
  const dockerfile = readFileSync(join(import.meta.dir, '../../../Dockerfile'), 'utf8');

  test.each([
    ['docker-ce-cli', 'DOCKER_CE_CLI_VERSION'],
    ['docker-compose-plugin', 'DOCKER_COMPOSE_PLUGIN_VERSION'],
  ])('%s is installed at an exact version', (pkg, arg) => {
    expect(dockerfile).toMatch(new RegExp(`^ARG ${arg}=(\\d+:)?\\d+\\.\\d+\\.\\d+-\\d+~debian\\.\\d+~[a-z]+$`, 'm'));
    expect(dockerfile).toContain(`"${pkg}=\${${arg}}"`);
  });
});
