/**
 * Profiles, grants, bindings and tokens over HTTP (spec 002, slice 05, D05-8..D05-12; O4, O5): a token value
 * leaves the server once, errors name an action and never echo input.
 */
import { afterEach, describe, expect, test } from 'bun:test';

import { controlWorld, type ControlWorld } from './control-harness';

let world: ControlWorld | undefined;
afterEach(async () => {
  await world?.restore();
  world = undefined;
});

const consent = { id: 'dep1', mcpConsents: [{ endpointId: 'notes', targetId: 'abcdefghij' }] };
const grant = (tools: unknown) => ({ deploymentId: 'dep1', endpointId: 'notes', targetId: 'abcdefghij', tools });
const BINDING_UUID = '3f1c2d4e-5a6b-4c7d-8e9f-0a1b2c3d4e5f';

async function setup(opts: Parameters<typeof controlWorld>[0] = {}): Promise<ControlWorld> {
  const w = await controlWorld({ realAccess: true, ...opts });
  w.rt.bindDeployments({ getDeployment: async () => consent } as never);
  return w;
}

describe('profiles', () => {
  test('create → list → rename → delete', async () => {
    world = await setup();
    const created = await world.call('POST', '/api/mcp/profiles', { id: 'dev', name: 'Developers' });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ id: 'dev', name: 'Developers' });
    expect((await world.call('GET', '/api/mcp/profiles')).body.map((p: { id: string }) => p.id)).toEqual(['dev']);
    expect((await world.call('PATCH', '/api/mcp/profiles/dev', { name: 'Devs' })).body.name).toBe('Devs');
    expect((await world.call('DELETE', '/api/mcp/profiles/dev')).status).toBe(204);
    expect((await world.call('GET', '/api/mcp/profiles')).body).toEqual([]);
  });

  test('a duplicate id is a conflict, an invalid id or name is a validation error that never echoes the input', async () => {
    world = await setup();
    await world.call('POST', '/api/mcp/profiles', { id: 'dev', name: 'Developers' });
    const dup = await world.call('POST', '/api/mcp/profiles', { id: 'dev', name: 'Again' });
    expect(dup.status).toBe(409);
    const bad = await world.call('POST', '/api/mcp/profiles', { id: 'Bad Id/../secret-input', name: 'x' });
    expect(bad.status).toBe(400);
    expect(bad.text).not.toContain('secret-input');
    const noName = await world.call('POST', '/api/mcp/profiles', { id: 'ok', name: '' });
    expect(noName.status).toBe(400);
    expect(noName.body.error.code).toBe('VALIDATION_ERROR');
  });

  test('a missing profile is 404 with a code', async () => {
    world = await setup();
    const res = await world.call('PATCH', '/api/mcp/profiles/nope', { name: 'x' });
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBeTruthy();
  });
});

describe('grants', () => {
  test('an exact tool list is stored; all-tools needs an acknowledgement timestamp and records who acknowledged', async () => {
    world = await setup();
    await world.call('POST', '/api/mcp/profiles', { id: 'dev', name: 'Dev' });
    const exact = await world.call('PUT', '/api/mcp/profiles/dev/grants', { grants: [grant({ kind: 'tools', names: ['search', 'read'] })] });
    expect(exact.status).toBe(200);
    expect(exact.body.grants[0].tools).toEqual({ kind: 'tools', names: ['search', 'read'] });
    const refused = await world.call('PUT', '/api/mcp/profiles/dev/grants', { grants: [grant({ kind: 'all' })] });
    expect(refused.status).toBe(400);
    expect(refused.body.error.code).toBe('MCP_ALL_TOOLS_UNACKNOWLEDGED');
    expect(refused.body.error.action).toBeTruthy();
    const all = await world.call('PUT', '/api/mcp/profiles/dev/grants', { grants: [grant({ kind: 'all', acknowledgedAt: '2026-12-19T10:00:00Z' })] });
    expect(all.status).toBe(200);
    expect(all.body.grants[0].tools).toMatchObject({ kind: 'all', acknowledgedAt: '2026-12-19T10:00:00Z' });
  });

  test('every malformed shape is a validation error naming the field, with no echo', async () => {
    world = await setup();
    await world.call('POST', '/api/mcp/profiles', { id: 'dev', name: 'Dev' });
    const bodies: unknown[] = [
      {},
      { grants: 'x' },
      { grants: ['x'] },
      { grants: [{ deploymentId: '', endpointId: 'a', targetId: 'b', tools: { kind: 'tools', names: [] } }] },
      { grants: [grant(null)] },
      { grants: [grant({ kind: 'tools', names: 'search' })] },
      { grants: [grant({ kind: 'tools', names: ['bad name with spaces secret-name'] })] },
      { grants: [grant({ kind: 'tools', names: ['a', 'a'] })] },
      { grants: [grant({ kind: 'some-secret-kind' })] },
    ];
    for (const body of bodies) {
      const res = await world.call('PUT', '/api/mcp/profiles/dev/grants', body);
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
      expect(res.text).not.toContain('secret-name');
      expect(res.text).not.toContain('some-secret-kind');
    }
  });

  test('a grant on a target the deployment has not consented to is refused', async () => {
    world = await setup();
    world.rt.bindDeployments({ getDeployment: async () => ({ id: 'dep1', mcpConsents: [] }) } as never);
    await world.call('POST', '/api/mcp/profiles', { id: 'dev', name: 'Dev' });
    const res = await world.call('PUT', '/api/mcp/profiles/dev/grants', { grants: [grant({ kind: 'tools', names: ['search'] })] });
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.status).toBeLessThan(500);
    expect(res.body.error.code).toBeTruthy();
  });
});

describe('bindings', () => {
  test('bind and unbind require the OAuth path; without it the answer is 4xx/5xx with an action, not a crash', async () => {
    world = await setup();
    await world.call('POST', '/api/mcp/profiles', { id: 'dev', name: 'Dev' });
    const res = await world.call('PUT', `/api/mcp/bindings/${BINDING_UUID}`, { profile: 'dev' });
    expect(res.status).not.toBe(200);
    expect(res.body.error.code).toBeTruthy();
    expect((await world.call('PUT', '/api/mcp/bindings/not-a-uuid', { profile: 'dev' })).status).toBe(400);
    expect((await world.call('PUT', `/api/mcp/bindings/${BINDING_UUID}`, { profile: 'Bad Profile' })).status).toBe(400);
  });

  test('list is readable and carries no subject beyond the binding user uuid', async () => {
    world = await setup();
    const res = await world.call('GET', '/api/mcp/bindings');
    expect(res.status).toBe(200);
    expect(res.body).toEqual([]);
  });
});

describe('tokens', () => {
  test('the value is shown once: create returns it with no-store, list and rotate-old never show it again', async () => {
    world = await setup();
    await world.call('POST', '/api/mcp/profiles', { id: 'dev', name: 'Dev' });
    const created = await world.call('POST', '/api/mcp/tokens', { name: 'laptop', profile: 'dev', expiresInDays: 30 });
    expect(created.status).toBe(201);
    expect(created.headers.get('cache-control')).toContain('no-store');
    const value: string = created.body.token;
    expect(value).toMatch(/^hola_mcp_/);
    const listed = await world.call('GET', '/api/mcp/tokens');
    expect(listed.text).not.toContain(value);
    expect(listed.body[0]).toMatchObject({ id: created.body.id, name: 'laptop', profile: 'dev' });
    expect(JSON.stringify(listed.body[0])).not.toMatch(/token"?:\s*"hola_mcp_|verifier|hash/i);

    const rotated = await world.call('POST', `/api/mcp/tokens/${created.body.id}/rotate`);
    expect(rotated.status).toBe(201);
    expect(rotated.headers.get('cache-control')).toContain('no-store');
    expect(rotated.body.token).toMatch(/^hola_mcp_/);
    expect(rotated.body.token).not.toBe(value);
    const after = await world.call('GET', '/api/mcp/tokens');
    expect(after.text).not.toContain(value);
    expect(after.text).not.toContain(rotated.body.token);
  });

  test('revoke is idempotent and answers 204; an unknown id is 404', async () => {
    world = await setup();
    await world.call('POST', '/api/mcp/profiles', { id: 'dev', name: 'Dev' });
    const { body } = await world.call('POST', '/api/mcp/tokens', { name: 'laptop', profile: 'dev' });
    expect((await world.call('DELETE', `/api/mcp/tokens/${body.id}`)).status).toBe(204);
    expect((await world.call('DELETE', `/api/mcp/tokens/${body.id}`)).status).toBe(204);
    expect((await world.call('DELETE', '/api/mcp/tokens/abcdefghijkl')).status).toBe(404);
    expect((await world.call('DELETE', '/api/mcp/tokens/tok_unknown')).status).toBe(400);
  });

  test('invalid bodies are validation errors; expiry is a whole number of days 1..365', async () => {
    world = await setup();
    await world.call('POST', '/api/mcp/profiles', { id: 'dev', name: 'Dev' });
    for (const body of [{ name: 'x' }, { profile: 'dev' }, { name: 'x', profile: 'dev', expiresInDays: 0 }, { name: 'x', profile: 'dev', expiresInDays: 366 }, { name: 'x', profile: 'dev', expiresInDays: 1.5 }, { name: 'x', profile: 'dev', expiresInDays: '7' }]) {
      const res = await world.call('POST', '/api/mcp/tokens', body);
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    }
  });

  test('the response never reaches a log line: the logged request carries no body', async () => {
    world = await setup();
    await world.call('POST', '/api/mcp/profiles', { id: 'dev', name: 'Dev' });
    const lines: string[] = [];
    const original = console.log;
    console.log = (...args: unknown[]) => void lines.push(args.map(String).join(' '));
    const created = await world.call('POST', '/api/mcp/tokens', { name: 'laptop', profile: 'dev' }).finally(() => {
      console.log = original;
    });
    const value: string = created.body.token;
    expect(value).toMatch(/^hola_mcp_/);
    expect(lines.join('\n')).not.toContain(value);
  });
});

describe('host gate off', () => {
  test('every access route answers MCP_NOT_INSTALLED (409) with an action', async () => {
    world = await controlWorld({ enabled: false });
    for (const [method, path] of [['GET', '/api/mcp/profiles'], ['GET', '/api/mcp/bindings'], ['GET', '/api/mcp/tokens']] as const) {
      const res = await world.call(method, path);
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('MCP_NOT_INSTALLED');
      expect(res.body.error.action).toBeTruthy();
    }
  });
});
