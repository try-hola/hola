/**
 * The MCP half of the grant lifecycle (spec 002, slice 02, D02-3/D02-4; T026, T051):
 * delta, answers, apply, parse and revert, as pure functions over held state.
 */
import { describe, test, expect } from 'bun:test';

import type { AppMcpEndpoint, McpEndpointConsent } from '@hola/shared';

import {
  applyUpgradeGrants,
  captureGrantState,
  computeGrantDelta,
  parsePromoteGrantRevert,
  planGrantRevert,
  unansweredAdded,
  unknownAnswers,
  type TargetDeclaration,
} from '../../services/core/grant-lifecycle';

const endpoint = (id: string, path = `/mcp/${id}/`): AppMcpEndpoint =>
  ({ id, transport: 'streamable-http', service: 'api', port: 3000, path, auth: { mode: 'none' } }) as AppMcpEndpoint;

const target = (paths: Record<string, string>, over: Partial<TargetDeclaration> = {}): TargetDeclaration => ({
  ingressService: 'api',
  accepts: ['mcp@1'],
  mcp: Object.keys(paths).map((id) => endpoint(id, paths[id])),
  mcpResolution: Object.fromEntries(Object.entries(paths).map(([id, path]) => [id, { status: 'ok' as const, path }])),
  ...over,
});

const consent = (id: string, path: string, targetId = `${id.repeat(10)}`.slice(0, 10).replace(/[^a-z2-7]/g, 'a')): McpEndpointConsent => ({
  endpointId: id,
  releaseId: 'r1',
  targetId,
  snapshot: { service: 'api', port: 3000, path, authMode: 'none' } as McpEndpointConsent['snapshot'],
  consentedAt: '2026-12-17T00:00:00Z',
});

const meta = { at: '2026-12-17T01:00:00Z', releaseId: 'r2', allocateMcpTargetId: (id: string) => `new-${id}` };

describe('computeGrantDelta (mcp)', () => {
  test('a release that does not accept mcp@1 offers nothing and drops what was held', () => {
    const held = { mcpEnabled: true as const, mcpConsents: [consent('a', '/mcp/a/')] };
    const d = computeGrantDelta(held, target({ a: '/mcp/a/' }, { accepts: [] }));
    expect(d.added).toEqual([]);
    expect(d.removed.map((g) => g.id)).toEqual(['mcp:a']);
  });
  test('before MCP is enabled, an upgrade offers no consent (the owner has not opted in)', () => {
    expect(computeGrantDelta({}, target({ a: '/mcp/a/' })).added).toEqual([]);
  });
  test('an enabled deployment is offered a new endpoint, and carries an unchanged one', () => {
    const held = { mcpEnabled: true as const, mcpConsents: [consent('a', '/mcp/a/')] };
    const d = computeGrantDelta(held, target({ a: '/mcp/a/', b: '/mcp/b/' }));
    expect(d.carried.map((g) => g.id)).toEqual(['mcp:a']);
    expect(d.added.map((g) => g.id)).toEqual(['mcp:b']);
    expect(d.added[0]).toMatchObject({ kind: 'mcp' });
  });
  test('a moved path is a new consent (added), not a carry', () => {
    const held = { mcpEnabled: true as const, mcpConsents: [consent('a', '/mcp/a/')] };
    const d = computeGrantDelta(held, target({ a: '/moved/' }));
    expect(d.carried).toEqual([]);
    expect(d.added.map((g) => g.id)).toEqual(['mcp:a']);
  });
  test('an endpoint the release dropped is removed', () => {
    const held = { mcpEnabled: true as const, mcpConsents: [consent('a', '/mcp/a/'), consent('b', '/mcp/b/')] };
    const d = computeGrantDelta(held, target({ a: '/mcp/a/' }));
    expect(d.removed.map((g) => g.id)).toEqual(['mcp:b']);
  });
  test('an unresolved endpoint is never offered', () => {
    const t = target({ a: '/mcp/a/' });
    t.mcpResolution = { a: { status: 'invalid', reason: 'service-missing' } };
    expect(computeGrantDelta({ mcpEnabled: true }, t).added).toEqual([]);
  });
});

describe('answers and apply (mcp)', () => {
  const held = { mcpEnabled: true as const, mcpConsents: [consent('a', '/mcp/a/')] };
  const t = target({ a: '/mcp/a/', b: '/mcp/b/' });
  const delta = computeGrantDelta(held, t);

  test('an MCP addition is answered by mcpConsents, not by grants', () => {
    expect(unansweredAdded(delta, {})).toEqual([]);
    expect(unknownAnswers(delta, { mcpConsents: ['b'] })).toEqual([]);
    expect(unknownAnswers(delta, { mcpConsents: ['zzz'] })).toEqual(['mcp:zzz']);
  });
  test('apply: consented endpoint gets an allocated target id and a history entry; carried keeps its own', () => {
    const out = applyUpgradeGrants(held, t, delta, { mcpConsents: ['b'] }, meta);
    expect(out.mcpEnabled).toBe(true);
    expect(out.mcpConsents.map((c) => [c.endpointId, c.targetId, c.releaseId])).toEqual([
      ['a', 'aaaaaaaaaa', 'r2'],
      ['b', 'new-b', 'r2'],
    ]);
    expect(out.history.map((h) => [h.action, h.grant])).toEqual([
      ['carried', 'mcp:a'],
      ['consented', 'mcp:b'],
    ]);
  });
  test('apply: an unanswered addition is simply not consented (never added by apply)', () => {
    const out = applyUpgradeGrants(held, t, delta, {}, meta);
    expect(out.mcpConsents.map((c) => c.endpointId)).toEqual(['a']);
  });
  test('apply: a re-consent of a moved endpoint keeps its target id', () => {
    const moved = target({ a: '/moved/' });
    const d = computeGrantDelta(held, moved);
    const out = applyUpgradeGrants(held, moved, d, { mcpConsents: ['a'] }, meta);
    expect(out.mcpConsents).toHaveLength(1);
    expect(out.mcpConsents[0]).toMatchObject({ endpointId: 'a', targetId: 'aaaaaaaaaa' });
    expect(out.mcpConsents[0]!.snapshot.path).toBe('/moved/');
    // The old consent's drop comes first, so the last word on `mcp:a` is the new consent.
    expect(out.history.map((h) => [h.action, h.grant])).toEqual([
      ['dropped', 'mcp:a'],
      ['consented', 'mcp:a'],
    ]);
  });
  test('apply: a dropped endpoint is recorded as dropped and not held', () => {
    const only = target({});
    const d = computeGrantDelta(held, only);
    const out = applyUpgradeGrants(held, only, d, {}, meta);
    expect(out.mcpConsents).toEqual([]);
    expect(out.history.map((h) => [h.action, h.grant])).toEqual([['dropped', 'mcp:a']]);
  });
  test('apply: enabled stays enabled and an unenabled deployment stays unenabled', () => {
    expect(applyUpgradeGrants(held, t, delta, {}, meta).mcpEnabled).toBe(true);
    const none = computeGrantDelta({}, t);
    expect(applyUpgradeGrants({}, t, none, {}, meta).mcpEnabled).toBe(false);
  });
});

const parseGrantState = (held: unknown) => {
  const r = parsePromoteGrantRevert({ held, historyStart: 0, historyMark: 0 });
  return r.ok ? { ok: true as const, value: r.value.held } : r;
};

describe('parsePromoteGrantRevert held state (mcp)', () => {
  const ok = { mcpEnabled: true as const, mcpConsents: [consent('a', '/mcp/a/')] };
  test('round-trips a well-formed state', () => {
    const r = parseGrantState(ok);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value).toEqual(ok);
  });
  test.each([
    ['mcpEnabled false', { mcpEnabled: false }],
    ['consents not a list', { mcpEnabled: true, mcpConsents: 'x' }],
    ['malformed consent', { mcpEnabled: true, mcpConsents: [{ endpointId: 'a' }] }],
    ['duplicate endpoint', { mcpEnabled: true, mcpConsents: [consent('a', '/p/'), consent('a', '/p/')] }],
    ['consents without enabled', { mcpConsents: [consent('a', '/p/')] }],
  ])('rejects %s', (_n, v) => {
    expect(parseGrantState(v).ok).toBe(false);
  });
});

describe('planGrantRevert (mcp, T051)', () => {
  const heldBefore = { mcpEnabled: true as const, mcpConsents: [consent('a', '/mcp/a/'), consent('b', '/mcp/b/')] };
  const revert = { held: captureGrantState(heldBefore), historyStart: 0, historyMark: 1 } as Parameters<typeof planGrantRevert>[0];
  const h = (action: string, grant: string) => ({ at: 't', action, grant }) as never;
  const kinds = () => [];

  test('restores enabled and every consent when nothing changed since', () => {
    const r = planGrantRevert(revert, [h('consented', 'mcp:a')], kinds);
    expect(r.ok && r.value.restored).toMatchObject({ mcpEnabled: true });
    expect(r.ok && r.value.restored.mcpConsents).toHaveLength(2);
  });
  test('a consent revoked during the upgrade stays revoked and is reported withheld', () => {
    const r = planGrantRevert(revert, [h('consented', 'mcp:a'), h('revoked', 'mcp:b')], kinds);
    expect(r.ok && r.value.restored.mcpConsents?.map((c) => c.endpointId)).toEqual(['a']);
    expect(r.ok && r.value.withheld).toEqual(['mcp:b']);
  });
  test('a disable (mcp:*) during the upgrade stays disabled, consents included', () => {
    const r = planGrantRevert(revert, [h('consented', 'mcp:a'), h('revoked', 'mcp:*')], kinds);
    expect(r.ok && r.value.restored.mcpEnabled).toBeUndefined();
    expect(r.ok && r.value.restored.mcpConsents).toBeUndefined();
  });
  test('a consent given after the promote re-enables what the disable removed', () => {
    const r = planGrantRevert(revert, [h('consented', 'mcp:a'), h('revoked', 'mcp:*'), h('consented', 'mcp:a')], kinds);
    expect(r.ok && r.value.restored.mcpEnabled).toBe(true);
  });
});
