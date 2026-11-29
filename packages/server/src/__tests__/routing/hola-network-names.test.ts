/**
 * Names an app puts on the shared `hola` network, and their collisions (#622).
 *
 * Docker adds the compose service name (and `container_name`) as a DNS alias on
 * every network a container joins; Hola cannot suppress it, so which names are
 * visible on `hola` follows from which services get attached. These tests pin
 * `holaNetworkNames` to the real attach helpers, then the collision rules.
 */
import { describe, test, expect } from 'bun:test';
import { parse } from 'yaml';

import { attachToHolaNetwork, attachContractServicesToHolaNetwork } from '../../services/core/compose-network';
import {
  holaNetworkNames,
  findHolaAliasCollisions,
  describeAliasCollision,
} from '../../services/core/hola-network-names';

const COMPOSE = [
  'services:',
  '  web:',
  '    image: app:1',
  '  omnigraph:',
  '    image: graph:1',
  '    container_name: graph-store',
  '  worker:',
  '    image: worker:1',
  '',
].join('\n');

/** The services that actually carry `hola` after running the real helpers. */
function actuallyOnHola(yaml: string): string[] {
  const doc = parse(yaml) as { services: Record<string, { networks?: Record<string, unknown> }> };
  return Object.entries(doc.services)
    .filter(([, s]) => s.networks && 'hola' in s.networks)
    .map(([n]) => n)
    .sort();
}

describe('holaNetworkNames', () => {
  test('ingress only: the ingress service is attached, siblings are internal', () => {
    const n = holaNetworkNames(COMPOSE, { ingressService: 'web', ingressAttached: true, providerAttached: false });
    expect(n.attached).toEqual(['web']);
    expect(n.internal.sort()).toEqual(['graph-store', 'omnigraph', 'worker']);
  });

  test('container_name is a name too, on whichever side its service is', () => {
    const n = holaNetworkNames(COMPOSE, { ingressService: 'omnigraph', ingressAttached: true, providerAttached: false });
    expect(n.attached.sort()).toEqual(['graph-store', 'omnigraph']);
  });

  test('provider: every service is attached except the skipped one', () => {
    const n = holaNetworkNames(COMPOSE, {
      ingressService: 'web', ingressAttached: true, providerAttached: true, skipServices: ['worker'],
    });
    expect(n.attached.sort()).toEqual(['graph-store', 'omnigraph', 'web']);
    expect(n.internal).toEqual(['worker']);
  });

  test('tailscale-only (no route) and not a provider: nothing is attached', () => {
    const n = holaNetworkNames(COMPOSE, { ingressService: 'web', ingressAttached: false, providerAttached: false });
    expect(n.attached).toEqual([]);
  });

  test('an unknown ingress service falls back to the first service, as the attach helper does', () => {
    const n = holaNetworkNames(COMPOSE, { ingressService: 'nope', ingressAttached: true, providerAttached: false });
    expect(n.attached).toEqual(['web']);
  });

  test('agrees with the real attach helpers (ingress, and ingress + provider)', () => {
    const ingressOnly = attachToHolaNetwork(COMPOSE, { alias: 'x-1', ingressService: 'omnigraph' });
    const names = holaNetworkNames(COMPOSE, { ingressService: 'omnigraph', ingressAttached: true, providerAttached: false });
    expect(actuallyOnHola(ingressOnly)).toEqual(['omnigraph']);
    expect(names.attached).toContain('omnigraph');

    const both = attachContractServicesToHolaNetwork(ingressOnly, { skipServices: ['worker'] });
    const provider = holaNetworkNames(COMPOSE, {
      ingressService: 'omnigraph', ingressAttached: true, providerAttached: true, skipServices: ['worker'],
    });
    expect(actuallyOnHola(both)).toEqual(['omnigraph', 'web']);
    expect(provider.attached).toContain('web');
    expect(provider.internal).not.toContain('web');
    expect(provider.internal).toContain('worker');
  });

  test('a document with no services yields nothing', () => {
    expect(holaNetworkNames('services: {}\n', { ingressAttached: true, providerAttached: true })).toEqual({
      attached: [], internal: [],
    });
  });
});

describe('findHolaAliasCollisions', () => {
  const other = (id: string, attached: string[], internal: string[]) => ({
    id, name: `${id}-name`, names: { attached, internal },
  });

  test('the reported case: a new app whose ingress is named like another app\'s internal sibling is refused', () => {
    const found = findHolaAliasCollisions(
      { attached: ['omnigraph'], internal: ['db'] },
      [other('pkg-1', ['web'], ['omnigraph'])],
    );
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ name: 'omnigraph', kind: 'shadows-internal', severity: 'refuse' });
  });

  test('the other direction: a new app\'s internal sibling named like an installed ingress is refused', () => {
    const found = findHolaAliasCollisions(
      { attached: ['web'], internal: ['omnigraph'] },
      [other('catalog-1', ['omnigraph'], ['omnigraph-init'])],
    );
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ name: 'omnigraph', kind: 'internal-shadowed', severity: 'refuse' });
    expect(found[0].with).toEqual({ type: 'deployment', id: 'catalog-1', name: 'catalog-1-name' });
  });

  test('two front doors with the same service name only warn', () => {
    const found = findHolaAliasCollisions({ attached: ['app'], internal: [] }, [other('a-1', ['app'], [])]);
    expect(found).toEqual([expect.objectContaining({ kind: 'both-attached', severity: 'warn' })]);
  });

  test('an app with nothing on hola (private ingress only) is neither a victim nor a source', () => {
    expect(
      findHolaAliasCollisions({ attached: ['app'], internal: ['x'] }, [other('ts-1', [], ['app', 'x'])]),
    ).toEqual([]);
  });

  test('internal-vs-internal names never collide on hola (db, redis, postgres stay free)', () => {
    const found = findHolaAliasCollisions(
      { attached: ['web'], internal: ['db', 'redis'] },
      [other('a-1', ['app'], ['db', 'redis'])],
    );
    expect(found).toEqual([]);
  });

  test.each(['hola-server', 'hola-web', 'traefik', 'authentik-postgres', 'authentik-server', 'authentik-worker', 'authentik-ldap'])(
    'platform name %s is refused whether attached or internal',
    (name) => {
      expect(findHolaAliasCollisions({ attached: [name], internal: [] }, [])).toEqual([
        expect.objectContaining({ name, severity: 'refuse', with: { type: 'platform' } }),
      ]);
      expect(findHolaAliasCollisions({ attached: ['web'], internal: [name] }, [])).toEqual([
        expect.objectContaining({ name, severity: 'refuse', with: { type: 'platform' } }),
      ]);
    },
  );

  test('the generic platform names server/web only warn, and only for an internal sibling', () => {
    expect(findHolaAliasCollisions({ attached: ['app'], internal: ['server'] }, [])).toEqual([
      expect.objectContaining({ name: 'server', kind: 'internal-shadowed', severity: 'warn' }),
    ]);
    expect(findHolaAliasCollisions({ attached: ['web'], internal: [] }, [])).toEqual([]);
  });

  test('the message names the colliding name and both parties', () => {
    const [c] = findHolaAliasCollisions(
      { attached: ['omnigraph'], internal: [] },
      [other('pkg-1', ['web'], ['omnigraph'])],
    );
    const msg = describeAliasCollision(c, "'new-app'");
    expect(msg).toContain("'omnigraph'");
    expect(msg).toContain('pkg-1');
    expect(msg).toContain("'new-app'");
  });
});
