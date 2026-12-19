/**
 * `GET /api/mcp/audit` (spec 002, slice 05, D05-11): the control-plane events newest first, and the adapter's
 * own decision lines reduced to the whitelisted fields. Whatever the log holds beyond them is not read.
 */
import { afterEach, describe, expect, test } from 'bun:test';

import { authorizeRequest, getRequiredCapability, principalHasCapability } from '../../middleware/auth';
import { READONLY_CAPABILITIES } from '../../services/auth/oidc-provider';
import { MockDockerService } from '../../services/core/docker';
import { controlWorld, type ControlWorld } from './control-harness';

let world: ControlWorld | undefined;
afterEach(async () => {
  await world?.restore();
  world = undefined;
});

const PLANTED = `hola_mcp_aaaaaaaaaaaa_${'Z'.repeat(43)}`;
const line = (over: Record<string, unknown> = {}) =>
  JSON.stringify({ time: '2026-12-19T10:00:00.000Z', event: 'decision', correlationId: '0123456789abcdef', status: 200, reason: 'allowed', profile: 'dev', principal: 'token:aaaaaaaaaaaa', tokenId: 'aaaaaaaaaaaa', via: 'hola-token', revision: 4, latencyMs: 3, ...over });

function docker(w: ControlWorld): MockDockerService {
  const d = new MockDockerService();
  (w.rt.deps as { docker: unknown }).docker = d;
  return d;
}

describe('source=control', () => {
  test('pages the events newest first with limit and before', async () => {
    world = await controlWorld({ realAccess: true });
    for (const id of ['a1', 'a2', 'a3', 'a4', 'a5']) await world.call('POST', '/api/mcp/profiles', { id, name: id });
    const first = await world.call('GET', '/api/mcp/audit?source=control&limit=2');
    expect(first.status).toBe(200);
    expect(first.body.source).toBe('control');
    expect(first.body.events.map((e: { target: string }) => e.target)).toEqual(['a5', 'a4']);
    expect(first.body.truncated).toBe(true);
    const next = await world.call('GET', `/api/mcp/audit?source=control&limit=2&before=${encodeURIComponent(first.body.events[1].at)}`);
    expect(next.body.events.map((e: { target: string }) => e.target)).toEqual(['a3', 'a2']);
  });

  test('control is the default source', async () => {
    world = await controlWorld({ realAccess: true });
    await world.call('POST', '/api/mcp/profiles', { id: 'dev', name: 'Dev' });
    const res = await world.call('GET', '/api/mcp/audit');
    expect(res.body.source).toBe('control');
    expect(res.body.events).toHaveLength(1);
  });

  test('limit is 1..500, default 100; anything else is a validation error that echoes nothing', async () => {
    world = await controlWorld();
    for (const q of ['limit=0', 'limit=501', 'limit=abc-secret', 'source=elsewhere-secret', 'before=not-a-time-secret', 'extra=1']) {
      const res = await world.call('GET', `/api/mcp/audit?${q}`);
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
      expect(res.text).not.toContain('secret');
    }
    expect((await world.call('GET', '/api/mcp/audit?limit=500')).status).toBe(200);
  });

  test('an unreadable audit file is MCP_AUDIT_UNAVAILABLE (503), not an empty page', async () => {
    world = await controlWorld();
    world.rt.audit.page = async () => {
      const { McpAccessError } = await import('../../services/core/mcp/access-store');
      throw new McpAccessError('MCP_AUDIT_UNAVAILABLE', 'The MCP audit log cannot be read.', 503, undefined, { action: 'See the mcp-provider check of `hola doctor`' });
    };
    const res = await world.call('GET', '/api/mcp/audit');
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('MCP_AUDIT_UNAVAILABLE');
  });
});

describe('source=decisions', () => {
  test('keeps only decision lines and only the whitelisted fields; drops and counts what does not parse', async () => {
    world = await controlWorld();
    const d = docker(world);
    d.containerLogMessages.set('hola-mcp-auth', [
      line(),
      line({ time: '2026-12-19T10:00:01.000Z', correlationId: 'fedcba9876543210', status: 401, reason: 'token-revoked', tokenId: undefined, principal: 'oauth:0123456789ab', via: 'oauth', extra: 'not-a-field', authorization: `Bearer ${PLANTED}`, sub: 'user-subject' }),
      JSON.stringify({ time: '2026-12-19T10:00:02.000Z', event: 'listening', reason: 'started' }),
      'this is not json',
      '{"half":',
      JSON.stringify({ event: 'decision', status: 'abc' }),
    ]);
    const res = await world.call('GET', '/api/mcp/audit?source=decisions');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ source: 'decisions', adapter: 'read', dropped: 3, truncated: false });
    expect(res.body.entries.map((e: { status: number }) => e.status)).toEqual([401, 200]);
    expect(Object.keys(res.body.entries[0]).sort()).toEqual(['correlationId', 'latencyMs', 'principal', 'reason', 'revision', 'status', 'time', 'via', 'profile'].sort());
    for (const forbidden of ['extra', 'authorization', 'user-subject', PLANTED, 'listening']) expect(res.text).not.toContain(forbidden);
  });

  test('a planted token in a whitelisted field is masked again on the way out', async () => {
    world = await controlWorld();
    docker(world).containerLogMessages.set('hola-mcp-auth', [line({ via: `x ${PLANTED}`, profile: `p ${PLANTED}` })]);
    const res = await world.call('GET', '/api/mcp/audit?source=decisions');
    expect(res.text).not.toContain(PLANTED);
    expect(res.text).not.toContain('hola_mcp_');
  });

  test('newest first, limited, and paged by before', async () => {
    world = await controlWorld();
    docker(world).containerLogMessages.set(
      'hola-mcp-auth',
      [1, 2, 3, 4, 5].map((n) => line({ time: `2026-12-19T10:00:0${n}.000Z`, correlationId: `000000000000000${n}`, latencyMs: n })),
    );
    const first = await world.call('GET', '/api/mcp/audit?source=decisions&limit=2');
    expect(first.body.entries.map((e: { latencyMs: number }) => e.latencyMs)).toEqual([5, 4]);
    expect(first.body.truncated).toBe(true);
    const next = await world.call('GET', `/api/mcp/audit?source=decisions&limit=2&before=${encodeURIComponent('2026-12-19T10:00:04.000Z')}`);
    expect(next.body.entries.map((e: { latencyMs: number }) => e.latencyMs)).toEqual([3, 2]);
  });

  test('an adapter container that is not there reads absent with no entries', async () => {
    world = await controlWorld();
    const d = docker(world);
    d.absentContainers.add('hola-mcp-auth');
    const res = await world.call('GET', '/api/mcp/audit?source=decisions');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ source: 'decisions', adapter: 'absent', entries: [], dropped: 0, truncated: false });
  });

  test('Docker that cannot answer reads unreadable, never an empty healthy page', async () => {
    world = await controlWorld();
    const d = docker(world);
    d.containerRunState = async () => {
      throw new Error('Cannot connect to the Docker daemon');
    };
    const res = await world.call('GET', '/api/mcp/audit?source=decisions');
    expect(res.body).toMatchObject({ adapter: 'unreadable', entries: [] });
  });

  test('works while MCP is switched off (the log is history)', async () => {
    world = await controlWorld();
    docker(world).containerLogMessages.set('hola-mcp-auth', [line()]);
    await world.rt.providerSwitch.set({ enabled: false });
    expect((await world.call('GET', '/api/mcp/audit?source=decisions')).body.entries).toHaveLength(1);
  });
});

describe('capability', () => {
  test('needs manage:grants', () => {
    const readonly = { id: 'u', type: 'user' as const, name: 'Viewer', roles: ['user'], capabilities: [...READONLY_CAPABILITIES] };
    expect(getRequiredCapability('/api/mcp/audit', 'GET')).toBe('manage:grants');
    expect(authorizeRequest(readonly, getRequiredCapability('/api/mcp/audit', 'GET'), (p, c) => principalHasCapability(p, c))).toBe('missing-capability');
  });
});
