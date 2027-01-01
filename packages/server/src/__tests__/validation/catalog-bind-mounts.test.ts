/**
 * The published catalog against the bind-source rules (NESTED_BIND_SOURCE).
 *
 * `catalog-bind-mounts.json` records the `volumes` of every service in every
 * try-hola/apps bundle (and the sample bundle contributors copy), taken from
 * the catalog commit its `source` names. Each app is rebuilt here as a Compose
 * document with those volumes and a placeholder image, so the bind-source rules
 * are the only ones that can object. Re-record the fixture when a bundle's
 * mounts change.
 */

import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { validateComposeObject } from '@hola/shared/compose-validate';

interface CatalogBindMounts {
  source: string;
  recorded: string;
  apps: Record<string, Record<string, unknown[]>>;
}

const catalog = JSON.parse(
  readFileSync(join(import.meta.dir, '..', 'fixtures', 'catalog-bind-mounts.json'), 'utf8'),
) as CatalogBindMounts;

const composeFor = (services: Record<string, unknown[]>) => ({
  services: Object.fromEntries(
    Object.entries(services).map(([name, volumes]) => [name, { image: 'nginx:1.27', volumes }]),
  ),
});

describe('catalog bind mounts', () => {
  test('the fixture records the whole catalog', () => {
    expect(Object.keys(catalog.apps).length).toBeGreaterThanOrEqual(30);
    expect(catalog.apps.homepage).toBeDefined();
    expect(catalog.apps.immich).toBeDefined();
  });

  test.each(Object.keys(catalog.apps))('%s validates with no issue', (app) => {
    expect(validateComposeObject(composeFor(catalog.apps[app]))).toEqual([]);
  });

  test('no bundle mounts the data root itself', () => {
    const rootMounts = Object.entries(catalog.apps).flatMap(([app, services]) =>
      Object.entries(services).flatMap(([service, volumes]) =>
        volumes
          .filter((v) => typeof v === 'string' && /^\$\{HOLA_APP_DATA\}\/?:/.test(v))
          .map(() => `${app}/${service}`),
      ),
    );
    expect(rootMounts).toEqual([]);
  });

  /**
   * The two shapes the catalog carried before its sidecars were narrowed: each
   * mounted the whole data root beside the app's own sub-directories. Pinned
   * so the rule keeps refusing them.
   */
  describe('the pre-fix sidecar shapes are refused', () => {
    const refusedPaths = (services: Record<string, unknown[]>) =>
      validateComposeObject(composeFor(services))
        .filter((i) => i.code === 'NESTED_BIND_SOURCE')
        .map((i) => i.path);

    test('homepage 1.4.4', () => {
      expect(
        refusedPaths({
          homepage: ['${HOLA_APP_DATA}/config:/app/config'],
          'homepage-registry': ['${HOLA_APP_DATA}:/data'],
        }),
      ).toEqual(['services.homepage.volumes[0]']);
    });

    test('immich 2.1.6', () => {
      expect(
        refusedPaths({
          'immich-server': ['${HOLA_APP_DATA}/library:/data', '${HOLA_APP_DATA}/config:/config'],
          'immich-oidc-init': ['${HOLA_APP_DATA}:/data'],
          'immich-machine-learning': ['${HOLA_APP_DATA}/model-cache:/cache'],
          'immich-redis': ['${HOLA_APP_DATA}/redis:/data'],
          'immich-postgres': [
            '${HOLA_APP_DATA}/postgres:/var/lib/postgresql/data',
            '${HOLA_APP_DATA}/backups:/backups',
          ],
        }),
      ).toEqual([
        'services.immich-server.volumes[0]',
        'services.immich-server.volumes[1]',
        'services.immich-machine-learning.volumes[0]',
        'services.immich-redis.volumes[0]',
        'services.immich-postgres.volumes[0]',
        'services.immich-postgres.volumes[1]',
      ]);
    });
  });
});
