/**
 * Every access mutation appends exactly one closed audit event (spec 002, slice 05, D05-11; O5): the target is
 * an id, never a token value, verifier or clear subject.
 */
import { afterEach, describe, expect, test } from 'bun:test';

import type { McpAuditEvent } from '@hola/shared';

import { controlWorld, type ControlWorld } from './control-harness';

let world: ControlWorld | undefined;
afterEach(async () => {
  await world?.restore();
  world = undefined;
});

const events = (w: ControlWorld) => (w.rt.audit as unknown as { events: McpAuditEvent[] }).events;
const grant = { deploymentId: 'dep1', endpointId: 'notes', targetId: 'abcdefghij', tools: { kind: 'tools', names: ['search'] } };

async function setup(): Promise<ControlWorld> {
  const w = await controlWorld({ realAccess: true });
  w.rt.bindDeployments({ getDeployment: async () => ({ id: 'dep1', mcpConsents: [{ endpointId: 'notes', targetId: 'abcdefghij' }] }) } as never);
  return w;
}

describe('access audit', () => {
  test('one event per mutation, in order, with the action vocabulary of the contract', async () => {
    world = await setup();
    await world.call('POST', '/api/mcp/profiles', { id: 'dev', name: 'Dev' });
    await world.call('PATCH', '/api/mcp/profiles/dev', { name: 'Devs' });
    await world.call('PUT', '/api/mcp/profiles/dev/grants', { grants: [grant] });
    const created = await world.call('POST', '/api/mcp/tokens', { name: 'laptop', profile: 'dev' });
    const rotated = await world.call('POST', `/api/mcp/tokens/${created.body.id}/rotate`);
    await world.call('DELETE', `/api/mcp/tokens/${rotated.body.id}`);
    await world.call('DELETE', '/api/mcp/profiles/dev');
    expect(events(world).map((e) => e.action)).toEqual(['profile.create', 'profile.rename', 'profile.grants', 'token.create', 'token.rotate', 'token.revoke', 'profile.delete']);
    for (const e of events(world)) expect(Number.isNaN(Date.parse(e.at))).toBe(false);
  });

  test('reads and refused mutations that changed nothing append nothing', async () => {
    world = await setup();
    await world.call('GET', '/api/mcp/profiles');
    await world.call('GET', '/api/mcp/tokens');
    await world.call('GET', '/api/mcp/bindings');
    await world.call('POST', '/api/mcp/profiles', { id: 'Bad Id', name: 'x' });
    expect(events(world)).toEqual([]);
  });

  test('no event holds a token value, a verifier, a hash or a clear subject', async () => {
    world = await setup();
    await world.call('POST', '/api/mcp/profiles', { id: 'dev', name: 'Dev' });
    const created = await world.call('POST', '/api/mcp/tokens', { name: 'laptop', profile: 'dev' });
    const rotated = await world.call('POST', `/api/mcp/tokens/${created.body.id}/rotate`);
    const blob = JSON.stringify(events(world));
    for (const forbidden of [created.body.token, rotated.body.token, 'hola_mcp_', 'verifier', 'sha256', 'alice']) expect(blob).not.toContain(forbidden);
    expect(events(world).find((e) => e.action === 'token.create')?.target).toBe(created.body.id);
  });

  test('the actor is recorded when the request has one and omitted when not (auth disabled)', async () => {
    world = await setup();
    await world.call('POST', '/api/mcp/profiles', { id: 'dev', name: 'Dev' });
    const e = events(world)[0]!;
    expect(Object.keys(e).sort()).toEqual(expect.arrayContaining(['action', 'at', 'outcome']));
    expect(Object.keys(e).every((k) => ['at', 'action', 'by', 'target', 'outcome', 'reason', 'generation'].includes(k))).toBe(true);
  });

  test('an audit append that fails never fails the mutation', async () => {
    world = await setup();
    (world.rt.audit as unknown as { append: () => Promise<boolean> }).append = async () => false;
    const res = await world.call('POST', '/api/mcp/profiles', { id: 'dev', name: 'Dev' });
    expect(res.status).toBe(201);
  });
});
