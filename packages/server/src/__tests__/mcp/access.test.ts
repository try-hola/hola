import { describe, expect, test } from 'bun:test';

import { McpAccessError } from '../../services/core/mcp/access-store';
import { grantAll, started, TARGET } from './access-harness';

const code = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
    return 'resolved';
  } catch (e) {
    return (e as McpAccessError).code;
  }
};

describe('access service: profiles and grants', () => {
  test('default deny: a fresh service has no profiles, no tokens, no subjects, and projects an empty store', async () => {
    const h = await started();
    expect(await h.svc.listProfiles()).toEqual([]);
    expect(await h.svc.renderProfiles()).toEqual([]);
    const s = h.writer.current();
    expect([s.tokens, s.subjects, s.profiles]).toEqual([[], [], []]);
    expect(h.svc.status()).toEqual({ state: 'ready' });
    expect((await h.svc.healthCheck()).healthy).toBe(true);
  });

  test('reserved and malformed profile ids are refused; duplicates are 409', async () => {
    const h = await started();
    expect(await code(h.svc.createProfile({ id: 'none', name: 'x' }))).toBe('MCP_PROFILE_RESERVED');
    expect(await code(h.svc.createProfile({ id: 'hola-internal', name: 'x' }))).toBe('MCP_PROFILE_RESERVED');
    expect(await code(h.svc.createProfile({ id: 'Bad Id', name: 'x' }))).toBe('VALIDATION_ERROR');
    expect(await code(h.svc.createProfile({ id: 'dev', name: ' ' }))).toBe('VALIDATION_ERROR');
    await h.svc.createProfile({ id: 'dev', name: 'Dev' });
    expect(await code(h.svc.createProfile({ id: 'dev', name: 'Dev' }))).toBe('MCP_PROFILE_EXISTS');
  });

  test('every mutation writes access.json, then setAccess with source, then requestApply, then one audit event', async () => {
    const h = await started();
    await h.svc.createProfile({ id: 'dev', name: 'Dev' }, 'admin');
    expect(h.events).toEqual(['setAccess', 'requestApply', 'audit']);
    expect(h.applies).toEqual(['access']);
    expect(h.audits).toEqual([{ action: 'profile.create', by: 'admin', target: 'dev' }]);
    const file = JSON.parse((await h.files.read(h.paths.access))!);
    expect(h.writer.current().source).toEqual({ epoch: file.epoch, revision: file.revision });
    expect(h.files.files.get(h.paths.access)!.mode).toBe(0o600);
  });

  test('a grant needs a currently consented target: unknown deployment, endpoint or a changed target id are MCP_GRANT_TARGET_UNKNOWN', async () => {
    const h = await started();
    await h.svc.createProfile({ id: 'dev', name: 'Dev' });
    for (const bad of [{ ...grantAll, deploymentId: 'nope' }, { ...grantAll, endpointId: 'other' }, { ...grantAll, targetId: 'zzzzzzzzzz' }]) {
      expect(await code(h.svc.setGrants('dev', [bad]))).toBe('MCP_GRANT_TARGET_UNKNOWN');
    }
    expect((await h.svc.listProfiles())[0]!.grants).toEqual([]);
  });

  test('"all tools" needs an acknowledgement, tool names follow the grammar and are unique', async () => {
    const h = await started();
    await h.svc.createProfile({ id: 'dev', name: 'Dev' });
    expect(await code(h.svc.setGrants('dev', [{ ...grantAll, tools: { kind: 'all' } as never }]))).toBe('MCP_ALL_TOOLS_UNACKNOWLEDGED');
    expect(await code(h.svc.setGrants('dev', [{ ...grantAll, tools: { kind: 'tools', names: ['bad name'] } }]))).toBe('VALIDATION_ERROR');
    expect(await code(h.svc.setGrants('dev', [{ ...grantAll, tools: { kind: 'tools', names: ['a', 'a'] } }]))).toBe('VALIDATION_ERROR');
    const ok = await h.svc.setGrants('dev', [{ ...grantAll, tools: { kind: 'all', acknowledgedAt: '2026-06-01T12:00:00Z', acknowledgedBy: 'admin' } }]);
    expect(ok.grants[0]).toMatchObject({ state: 'current', tools: { kind: 'all' } });
  });

  test('renderProfiles lists every profile and only the CURRENT grants; a re-minted target id leaves the grant stale and unrendered', async () => {
    const h = await started();
    await h.svc.createProfile({ id: 'dev', name: 'Dev' });
    await h.svc.createProfile({ id: 'empty', name: 'Empty' });
    await h.svc.setGrants('dev', [grantAll]);
    expect(await h.svc.renderProfiles()).toEqual([
      { id: 'dev', grants: [{ targetId: TARGET, tools: { kind: 'tools', names: ['search'] } }] },
      { id: 'empty', grants: [] },
    ]);
    h.consents.set('dep1', [{ endpointId: 'api', targetId: 'newtargetid' }]);
    const p = (await h.svc.listProfiles()).find((x) => x.id === 'dev')!;
    expect(p.grants[0]!.state).toBe('stale');
    expect((await h.svc.renderProfiles()).find((x) => x.id === 'dev')!.grants).toEqual([]);
    h.consents.delete('dep1');
    expect((await h.svc.listProfiles()).find((x) => x.id === 'dev')!.grants[0]!.state).toBe('stale');
  });

  test('narrowing is legal at any time; rename keeps the id; delete revokes tokens (profile-deleted) and drops bindings in one write', async () => {
    const h = await started();
    await h.svc.createProfile({ id: 'dev', name: 'Dev' });
    await h.svc.setGrants('dev', [grantAll]);
    await h.svc.setGrants('dev', []);
    expect((await h.svc.renameProfile('dev', 'Developers')).name).toBe('Developers');
    const t = await h.svc.createToken({ name: 'ci', profile: 'dev' });
    await h.svc.bind('11111111-2222-4333-8444-555555555555', 'dev');
    const before = JSON.parse((await h.files.read(h.paths.access))!).revision;
    await h.svc.deleteProfile('dev', 'admin');
    const file = JSON.parse((await h.files.read(h.paths.access))!);
    expect(file.revision).toBe(before + 1);
    expect(file.bindings).toEqual([]);
    expect(file.tokens.find((x: { id: string }) => x.id === t.id).revokedReason).toBe('profile-deleted');
    expect(h.writer.current().profiles).toEqual([]);
    expect(await code(h.svc.deleteProfile('dev'))).toBe('MCP_PROFILE_NOT_FOUND');
  });

  test('a failed projection keeps access.json, reports MCP_PROJECTION_FAILED and is retried: nothing is silently dropped', async () => {
    const h = await started();
    h.files.failWrites = (p) => p === h.paths.adapterStore;
    expect(await code(h.svc.createProfile({ id: 'dev', name: 'Dev' }))).toBe('MCP_PROJECTION_FAILED');
    expect(JSON.parse((await h.files.read(h.paths.access))!).profiles).toHaveLength(1);
    h.files.failWrites = undefined;
    await h.svc.createProfile({ id: 'ops', name: 'Ops' });
    expect(h.writer.current().profiles).toEqual(['dev', 'ops']);
  });

  test('an unreadable access.json fails closed: unavailable, nothing projected, every mutation 503', async () => {
    const h = await started();
    await h.svc.createProfile({ id: 'dev', name: 'Dev' });
    await h.files.writePrivateFile(h.paths.access, '{not json');
    const svc = h.rebuild();
    await svc.start(h.writer.current());
    expect(svc.status()).toEqual({ state: 'unavailable', reason: 'access-store-unavailable' });
    expect((await svc.healthCheck()).healthy).toBe(false);
    expect(await code(svc.createProfile({ id: 'x', name: 'x' }))).toBe('MCP_ACCESS_STORE_UNAVAILABLE');
    expect(await code(svc.renderProfiles())).toBe('MCP_ACCESS_STORE_UNAVAILABLE');
    expect(h.writer.current().profiles).toEqual(['dev']);
    expect(await h.files.read(h.paths.access)).toBe('{not json');
  });
});
