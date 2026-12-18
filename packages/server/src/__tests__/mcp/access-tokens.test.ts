import { createHash } from 'node:crypto';

import { describe, expect, test } from 'bun:test';

import { MCP_TOKEN } from '../../services/core/mcp/types';
import { serializeAdapterUsage } from '../../services/core/mcp/adapter-codec';
import { started } from './access-harness';

const codeOf = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
    return 'resolved';
  } catch (e) {
    return (e as { code: string }).code;
  }
};

describe('access service: tokens', () => {
  test('the token has the documented shape, the verifier is the sha256 of the secret text, and only the verifier is stored', async () => {
    const h = await started();
    await h.svc.createProfile({ id: 'dev', name: 'Dev' });
    const t = await h.svc.createToken({ name: 'ci', profile: 'dev' }, 'admin');
    const m = MCP_TOKEN.exec(t.token)!;
    expect(m).not.toBeNull();
    expect(m[1]).toBe(t.id);
    const verifier = `sha256:${createHash('sha256').update(m[2]!).digest('hex')}`;
    const file = (await h.files.read(h.paths.access))!;
    expect(file).toContain(verifier);
    expect(file).not.toContain(m[2]!);
    expect(JSON.stringify(h.writer.current())).not.toContain(m[2]!);
    expect(h.writer.current().tokens[0]).toMatchObject({ id: t.id, verifier, profile: 'dev', revoked: false });
    expect(t.state).toBe('active');
    expect(h.audits.at(-1)).toEqual({ action: 'token.create', by: 'admin', target: t.id });
    expect(JSON.stringify(h.audits)).not.toContain(m[2]!);
  });

  test('default expiry is 90 days; 1 and 365 are accepted; 0, 366, 1.5 are refused; unknown profile is 404', async () => {
    const h = await started();
    await h.svc.createProfile({ id: 'dev', name: 'Dev' });
    const days = (e: string) => Math.round((Date.parse(e) - h.clock.now.getTime()) / 86_400_000);
    expect(days((await h.svc.createToken({ name: 'a', profile: 'dev' })).expiresAt)).toBe(90);
    expect(days((await h.svc.createToken({ name: 'a', profile: 'dev', expiresInDays: 1 })).expiresAt)).toBe(1);
    expect(days((await h.svc.createToken({ name: 'a', profile: 'dev', expiresInDays: 365 })).expiresAt)).toBe(365);
    for (const bad of [0, 366, 1.5, -1]) expect(await codeOf(h.svc.createToken({ name: 'a', profile: 'dev', expiresInDays: bad }))).toBe('VALIDATION_ERROR');
    expect(await codeOf(h.svc.createToken({ name: 'a', profile: 'ghost' }))).toBe('MCP_PROFILE_NOT_FOUND');
  });

  test('revoke is idempotent, marks the projection revoked, and a revoked token keeps its record', async () => {
    const h = await started();
    await h.svc.createProfile({ id: 'dev', name: 'Dev' });
    const t = await h.svc.createToken({ name: 'a', profile: 'dev' });
    await h.svc.revokeToken(t.id, 'admin');
    expect(h.writer.current().tokens[0]!.revoked).toBe(true);
    const revision = h.writer.current().revision;
    await h.svc.revokeToken(t.id);
    expect(h.writer.current().revision).toBe(revision);
    const [listed] = await h.svc.listTokens();
    expect(listed).toMatchObject({ state: 'revoked', revokedReason: 'operator' });
    expect(await codeOf(h.svc.revokeToken('aaaaaaaaaaaa'))).toBe('MCP_TOKEN_NOT_FOUND');
  });

  test('rotation revokes the old (rotated) and mints the new in one access write and one projection, keeping the lifetime', async () => {
    const h = await started();
    await h.svc.createProfile({ id: 'dev', name: 'Dev' });
    const old = await h.svc.createToken({ name: 'a', profile: 'dev', expiresInDays: 30 });
    h.clock.now = new Date('2026-06-10T12:00:00Z');
    h.events.length = 0;
    const next = await h.svc.rotateToken(old.id, 'admin');
    expect(h.events.filter((e) => e === 'setAccess')).toHaveLength(1);
    expect(next.id).not.toBe(old.id);
    expect(Math.round((Date.parse(next.expiresAt) - h.clock.now.getTime()) / 86_400_000)).toBe(30);
    const tokens = await h.svc.listTokens();
    expect(tokens.find((t) => t.id === old.id)).toMatchObject({ state: 'revoked', revokedReason: 'rotated' });
    expect(tokens.find((t) => t.id === next.id)?.state).toBe('active');
    expect(await codeOf(h.svc.rotateToken(old.id))).toBe('MCP_TOKEN_REVOKED');
  });

  test('expiry is a state, computed from the clock; the projection carries expiresAt for the adapter', async () => {
    const h = await started();
    await h.svc.createProfile({ id: 'dev', name: 'Dev' });
    const t = await h.svc.createToken({ name: 'a', profile: 'dev', expiresInDays: 1 });
    h.clock.now = new Date('2026-06-03T00:00:00Z');
    expect((await h.svc.listTokens())[0]).toMatchObject({ id: t.id, state: 'expired' });
    expect(h.writer.current().tokens[0]!.expiresAt).toBe(t.expiresAt);
    expect((await h.svc.listProfiles())[0]!.tokenCount).toBe(0);
  });

  test('lastUsedAt is folded from the adapter usage file, never regresses, and unknown ids are ignored', async () => {
    const h = await started();
    await h.svc.createProfile({ id: 'dev', name: 'Dev' });
    const t = await h.svc.createToken({ name: 'a', profile: 'dev' });
    await h.files.writePrivateFile(h.paths.usageFile, serializeAdapterUsage({ version: 1, lastUsed: { [t.id]: '2026-06-01T12:05:00Z', cccccccccccc: '2026-06-01T12:06:00Z' } }));
    expect((await h.svc.listTokens())[0]!.lastUsedAt).toBe('2026-06-01T12:05:00Z');
    await h.files.writePrivateFile(h.paths.usageFile, serializeAdapterUsage({ version: 1, lastUsed: { [t.id]: '2026-06-01T12:01:00Z' } }));
    expect((await h.svc.listTokens())[0]!.lastUsedAt).toBe('2026-06-01T12:05:00Z');
    await h.files.writePrivateFile(h.paths.usageFile, '{garbage');
    expect((await h.svc.listTokens())[0]!.lastUsedAt).toBe('2026-06-01T12:05:00Z');
  });

  test('listing never returns a token or verifier', async () => {
    const h = await started();
    await h.svc.createProfile({ id: 'dev', name: 'Dev' });
    const t = await h.svc.createToken({ name: 'a', profile: 'dev' });
    const listed = JSON.stringify(await h.svc.listTokens());
    expect(listed).not.toContain(t.token);
    expect(listed).not.toContain('sha256:');
    expect(listed).not.toContain('"token"');
  });
});
