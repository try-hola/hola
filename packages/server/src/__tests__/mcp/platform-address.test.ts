/**
 * `readPlatformAddress` (spec 002 foundation, FR-059): the address of one
 * platform container on `hola`, read from Docker's own record of its endpoint,
 * failing closed on anything but exactly one running match. Never a name.
 */
import { describe, test, expect } from 'bun:test';

import { MockDockerService } from '../../services/core/docker';
import { readPlatformAddress } from '../../services/core/mcp/platform-address';

type Entry = ReturnType<MockDockerService['existingNetworks']['get']> extends infer T ? (T extends Array<infer E> ? E : never) : never;

const target = { network: 'hola', container: 'hola-mcp-auth', project: 'hola', service: 'mcp-auth' };
const good = (over: Partial<Entry> = {}): Entry => ({ id: 'a'.repeat(64), name: 'hola-mcp-auth', project: 'hola', service: 'mcp-auth', state: 'running', ipv4Address: '172.20.0.9', ...over }) as Entry;

function docker(entries: Entry[]): MockDockerService {
  const d = new MockDockerService();
  d.existingNetworks.set('hola', entries);
  return d;
}

describe('readPlatformAddress', () => {
  test('exactly one running endpoint with that name, project and service → ok with its IPv4', async () => {
    const r = await readPlatformAddress(docker([good(), good({ id: 'b'.repeat(64), name: 'traefik', service: 'traefik', ipv4Address: '172.20.0.2' })]), target);
    expect(r).toEqual({ ok: true, ip: '172.20.0.9' });
  });

  const failing: Array<[string, Entry[], RegExp]> = [
    ['zero endpoints', [], /not-found/],
    ['no endpoint with that name', [good({ name: 'other' })], /not-found/],
    ['two endpoints with that name', [good(), good({ id: 'c'.repeat(64) })], /ambiguous/],
    ['stopped', [good({ state: 'exited' })], /not-running/],
    ['restarting', [good({ state: 'restarting' })], /not-running/],
    ['wrong Compose project', [good({ project: 'someone-else' })], /identity/],
    ['wrong Compose service', [good({ service: 'impostor' })], /identity/],
    ['no Compose labels at all', [good({ project: '', service: '' })], /identity/],
    ['empty IPv4', [good({ ipv4Address: '' })], /no-address/],
    ['an address that is not IPv4', [good({ ipv4Address: 'hola-mcp-auth' })], /no-address/],
    ['an IPv6-looking address', [good({ ipv4Address: 'fd00::5' })], /no-address/],
  ];
  for (const [name, entries, reason] of failing) {
    test(`fails closed: ${name}`, async () => {
      const r = await readPlatformAddress(docker(entries), target);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.reason).toMatch(reason);
    });
  }

  test('a running match is not shadowed by a stopped container of the same name elsewhere in the list', async () => {
    // Two records with the container name is ambiguity, whatever their state.
    const r = await readPlatformAddress(docker([good(), good({ id: 'd'.repeat(64), state: 'exited' })]), target);
    expect(r.ok).toBe(false);
  });

  test('a Docker failure is a failure to read, never an address', async () => {
    const d = docker([good()]);
    d.failEndpointInspect = true;
    const r = await readPlatformAddress(d, target);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toMatch(/unreadable/);
  });

  test('the address is read on every call (no cache): a recreated container is seen', async () => {
    const d = docker([good()]);
    expect(await readPlatformAddress(d, target)).toEqual({ ok: true, ip: '172.20.0.9' });
    d.existingNetworks.set('hola', [good({ ipv4Address: '172.20.0.33' })]);
    expect(await readPlatformAddress(d, target)).toEqual({ ok: true, ip: '172.20.0.33' });
  });

  test('never returns a name: on success the value is a dotted quad', async () => {
    const r = await readPlatformAddress(docker([good()]), target);
    expect(r.ok && /^\d{1,3}(\.\d{1,3}){3}$/.test(r.ip)).toBe(true);
  });
});
