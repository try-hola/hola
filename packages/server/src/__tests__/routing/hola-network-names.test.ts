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
  releaseRefusals,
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
      attached: [], internal: [], provider: true, exposed: false,
    });
  });

  test('names are lowercased: Docker DNS is case-insensitive', () => {
    const n = holaNetworkNames('services:\n  Web:\n    image: a:1\n    container_name: Store\n  DB:\n    image: b:1\n', {
      ingressService: 'Web', ingressAttached: true, providerAttached: false,
    });
    expect(n.attached.sort()).toEqual(['store', 'web']);
    expect(n.internal).toEqual(['db']);
  });

  test('aliases count: those on hola are attached, those on other networks are internal names', () => {
    const yaml = [
      'services:',
      '  web:',
      '    image: a:1',
      '    networks:',
      '      default:',
      '        aliases: [Backend-Alias]',
      '      hola:',
      '        aliases: [front-door]',
      '  db:',
      '    image: b:1',
      '    networks:',
      '      default:',
      '        aliases: [database]',
      '',
    ].join('\n');
    const n = holaNetworkNames(yaml, { ingressService: 'web', ingressAttached: true, providerAttached: false });
    expect(n.attached.sort()).toEqual(['front-door', 'web']);
    expect(n.internal.sort()).toEqual(['backend-alias', 'database', 'db']);
  });

  test('an explicit hola membership attaches a service the helpers would leave internal (list or map form)', () => {
    const list = holaNetworkNames('services:\n  web:\n    image: a:1\n  api:\n    image: b:1\n    networks: [default, hola]\n', {
      ingressService: 'web', ingressAttached: true, providerAttached: false,
    });
    expect(list.attached.sort()).toEqual(['api', 'web']);
    const map = holaNetworkNames('services:\n  web:\n    image: a:1\n  api:\n    image: b:1\n    networks:\n      hola: {}\n', {
      ingressService: 'web', ingressAttached: false, providerAttached: false,
    });
    expect(map.attached).toEqual(['api']);
  });

  test('the routing alias is reported only when the ingress is attached', () => {
    const on = holaNetworkNames(COMPOSE, { ingressService: 'web', ingressAttached: true, providerAttached: false, routingAlias: 'App-1a2b3c4d' });
    const off = holaNetworkNames(COMPOSE, { ingressService: 'web', ingressAttached: false, providerAttached: false, routingAlias: 'App-1a2b3c4d' });
    expect(on.routingAlias).toBe('app-1a2b3c4d');
    expect(off.routingAlias).toBeUndefined();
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

  test('two plain front doors with the same service name only warn', () => {
    const found = findHolaAliasCollisions({ attached: ['app'], internal: [] }, [other('a-1', ['app'], [])]);
    expect(found).toEqual([expect.objectContaining({ kind: 'both-attached', severity: 'warn' })]);
  });

  test('the same attached name is refused when either side is a contract provider', () => {
    const asCandidate = findHolaAliasCollisions(
      { attached: ['api', 'worker'], internal: [], provider: true },
      [other('a-1', ['api'], [])],
    );
    expect(asCandidate).toEqual([expect.objectContaining({ name: 'api', kind: 'both-attached', severity: 'refuse' })]);
    const asOther = findHolaAliasCollisions(
      { attached: ['api'], internal: [] },
      [{ id: 'p-1', name: 'p', names: { attached: ['api', 'worker'], internal: [], provider: true } }],
    );
    expect(asOther).toEqual([expect.objectContaining({ name: 'api', kind: 'both-attached', severity: 'refuse' })]);
    expect(describeAliasCollision(asOther[0], "'new'")).toContain('contract provider');
  });

  test('once the harmed app has moved to renamed networks, name collisions are warnings; reserved names and deployment ids still refuse', () => {
    const moved = (attached: string[], internal: string[], provider = false) =>
      ({ id: 'o-1', name: 'o', names: { attached, internal, provider, exposed: false, routingAlias: 'o-1' } });
    // candidate attached vs other's internal: harms the OTHER app.
    expect(findHolaAliasCollisions({ attached: ['db'], internal: [], exposed: false }, [moved(['web'], ['db'])])).toEqual([
      expect.objectContaining({ kind: 'shadows-internal', severity: 'warn' }),
    ]);
    expect(findHolaAliasCollisions({ attached: ['db'], internal: [], exposed: false }, [{ ...moved(['web'], ['db']), names: { attached: ['web'], internal: ['db'], exposed: true } }])).toEqual([
      expect.objectContaining({ kind: 'shadows-internal', severity: 'refuse' }),
    ]);
    // candidate internal vs other's attached: harms the CANDIDATE.
    expect(findHolaAliasCollisions({ attached: ['web'], internal: ['api'], exposed: false }, [moved(['api'], [])])).toEqual([
      expect.objectContaining({ kind: 'internal-shadowed', severity: 'warn' }),
    ]);
    expect(findHolaAliasCollisions({ attached: ['web'], internal: ['api'], exposed: true }, [moved(['api'], [])])).toEqual([
      expect.objectContaining({ kind: 'internal-shadowed', severity: 'refuse' }),
    ]);
    // provider both-attached: refuse only if an EXPOSED provider is involved.
    expect(findHolaAliasCollisions({ attached: ['api'], internal: [], provider: true, exposed: false }, [moved(['api'], [])])).toEqual([
      expect.objectContaining({ kind: 'both-attached', severity: 'warn' }),
    ]);
    expect(findHolaAliasCollisions({ attached: ['api'], internal: [], provider: true, exposed: true }, [moved(['api'], [])])).toEqual([
      expect.objectContaining({ kind: 'both-attached', severity: 'refuse' }),
    ]);
    expect(findHolaAliasCollisions({ attached: ['api'], internal: [], exposed: false }, [moved(['api'], [], true)])).toEqual([
      expect.objectContaining({ kind: 'both-attached', severity: 'warn' }),
    ]);
    expect(findHolaAliasCollisions({ attached: ['api'], internal: [], exposed: false }, [{ ...moved(['api'], [], true), names: { attached: ['api'], internal: [], provider: true, exposed: true } }])).toEqual([
      expect.objectContaining({ kind: 'both-attached', severity: 'refuse' }),
    ]);
    // never downgraded
    expect(findHolaAliasCollisions({ attached: ['traefik'], internal: [], exposed: false }, [])).toEqual([expect.objectContaining({ severity: 'refuse' })]);
    expect(findHolaAliasCollisions({ attached: ['o-1'], internal: [], exposed: false }, [moved(['web'], [])])).toEqual([expect.objectContaining({ kind: 'deployment-id', severity: 'refuse' })]);
  });

  test('exposed: a network Hola does not rename (external, package-named, ipam-pinned) or a legacy network', () => {
    const base = 'services:\n  web:\n    image: a:1\n';
    const o = { ingressService: 'web', ingressAttached: true, providerAttached: false };
    expect(holaNetworkNames(base, o).exposed).toBe(false);
    expect(holaNetworkNames(base, { ...o, onLegacyNetwork: true }).exposed).toBe(true);
    expect(holaNetworkNames(`${base}networks:\n  a:\n    external: true\n`, o).exposed).toBe(true);
    expect(holaNetworkNames(`${base}networks:\n  a:\n    name: mine\n`, o).exposed).toBe(true);
    expect(holaNetworkNames(`${base}networks:\n  a:\n    ipam:\n      config:\n        - subnet: 10.9.0.0/24\n`, o).exposed).toBe(true);
    expect(holaNetworkNames(`${base}networks:\n  a:\n    driver: bridge\n`, o).exposed).toBe(false);
  });

  test('names compare case-insensitively, whatever the casing of the caller\'s sets', () => {
    expect(findHolaAliasCollisions({ attached: ['OmniGraph'], internal: [] }, [other('pkg-1', ['web'], ['omnigraph'])])).toEqual([
      expect.objectContaining({ name: 'omnigraph', kind: 'shadows-internal', severity: 'refuse' }),
    ]);
    expect(findHolaAliasCollisions({ attached: ['Hola-Server'], internal: [] }, [])).toEqual([
      expect.objectContaining({ severity: 'refuse', with: { type: 'platform' } }),
    ]);
  });

  test("a name equal to another deployment's id (the Traefik routing alias) is refused, attached or internal", () => {
    const owner = { id: 'app-1a2b3c4d', name: 'o', names: { attached: ['web'], internal: [], routingAlias: 'app-1a2b3c4d' } };
    expect(findHolaAliasCollisions({ attached: ['App-1a2b3c4d'], internal: [] }, [owner])).toEqual([
      expect.objectContaining({ name: 'app-1a2b3c4d', kind: 'deployment-id', severity: 'refuse' }),
    ]);
    expect(findHolaAliasCollisions({ attached: ['front'], internal: ['app-1a2b3c4d'] }, [owner])).toEqual([
      expect.objectContaining({ name: 'app-1a2b3c4d', kind: 'deployment-id', severity: 'refuse' }),
    ]);
    expect(describeAliasCollision(findHolaAliasCollisions({ attached: ['app-1a2b3c4d'], internal: [] }, [owner])[0], "'n'")).toContain('routing alias');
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

describe('hostname is a name too', () => {
  const yaml = (hostname: string) => `services:\n  web:\n    image: a:1\n  side:\n    image: b:1\n    hostname: ${hostname}\n`;

  test('a sibling hostname is an internal name; an ingress hostname is attached', () => {
    const n = holaNetworkNames(yaml('Cache-Box'), { ingressService: 'web', ingressAttached: true, providerAttached: false });
    expect(n.attached).toEqual(['web']);
    expect(n.internal.sort()).toEqual(['cache-box', 'side']);
    const ingress = holaNetworkNames(yaml('front-box'), { ingressService: 'side', ingressAttached: true, providerAttached: false });
    expect(ingress.attached.sort()).toEqual(['front-box', 'side']);
  });

  test.each(['authentik-server', 'hola-web', 'hola-api', 'authentik-postgres'])('a hostname %s is a platform refusal', (name) => {
    const n = holaNetworkNames(yaml(name), { ingressService: 'web', ingressAttached: true, providerAttached: false });
    expect(releaseRefusals(findHolaAliasCollisions(n, []))).toEqual([
      expect.objectContaining({ name, severity: 'refuse', with: { type: 'platform' } }),
    ]);
  });

  test("a hostname equal to another deployment's id is a routing refusal, in any case", () => {
    const n = holaNetworkNames(yaml('Gitea-3F9A2C7B'), { ingressService: 'web', ingressAttached: true, providerAttached: false });
    const owner = { id: 'gitea-3f9a2c7b', name: 'gitea', names: { attached: ['gitea'], internal: [], routingAlias: 'gitea-3f9a2c7b' } };
    expect(releaseRefusals(findHolaAliasCollisions(n, [owner]))).toEqual([
      expect.objectContaining({ name: 'gitea-3f9a2c7b', kind: 'deployment-id', severity: 'refuse' }),
    ]);
  });
});

describe('releaseRefusals', () => {
  test('keeps platform and routing-name refusals, drops shared-network kinds and warnings', () => {
    const owner = { id: 'gitea-3f9a2c7b', name: 'gitea', names: { attached: ['web'], internal: ['db'], routingAlias: 'gitea-3f9a2c7b', exposed: true } };
    const all = findHolaAliasCollisions({ attached: ['db', 'traefik', 'gitea-3f9a2c7b'], internal: ['server'] }, [owner]);
    expect(all.map((c) => c.kind).sort()).toEqual(['deployment-id', 'internal-shadowed', 'shadows-internal', 'shadows-internal']);
    expect(releaseRefusals(all).map((c) => c.name).sort()).toEqual(['gitea-3f9a2c7b', 'traefik']);
  });
});
