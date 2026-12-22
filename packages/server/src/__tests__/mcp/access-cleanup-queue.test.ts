/**
 * hola#747: the Authentik cleanup queue (group removal + FR-057 token deletion) survives a
 * restart. Each test restarts the access service on the same files, the way a process restart
 * (or a restore followed by a restart) does, and checks the cleanup still reaches Authentik.
 */
import { describe, expect, test } from 'bun:test';

import { parseOAuthCleanupFile } from '../../services/core/mcp/oauth-cleanup';
import type { McpAdapterStoreV1 } from '../../services/core/mcp/types';
import { started, USER_A, USER_B, type Harness } from './access-harness';

const queued = async (h: Harness) => {
  const text = await h.files.read(h.paths.oauthCleanup);
  return text === undefined ? [] : parseOAuthCleanupFile(text).users;
};

/** A new service on the same files, started the way boot starts it. */
const restart = async (h: Harness, loaded?: (l: McpAdapterStoreV1 | undefined) => McpAdapterStoreV1 | undefined) => {
  const l = await h.writer.load();
  const svc = h.rebuild();
  await svc.start(loaded ? loaded(l) : l);
  h.prov.calls.length = 0;
  return svc;
};

async function bound(...users: string[]): Promise<Harness> {
  const h = await started();
  await h.svc.createProfile({ id: 'dev', name: 'Dev' });
  for (const u of users) await h.svc.bind(u, 'dev');
  h.prov.calls.length = 0;
  return h;
}

describe('the Authentik cleanup queue is persisted (hola#747)', () => {
  test('an unbind whose cleanup fails is retried after a restart', async () => {
    const h = await bound(USER_A);
    h.prov.failSetAccess = true;
    await h.svc.unbind(USER_A);
    expect(await queued(h)).toEqual([{ userUuid: USER_A, removeGroup: true, queuedAt: '2026-06-01T12:00:00Z' }]);
    expect(h.files.files.get(h.paths.oauthCleanup)!.mode).toBe(0o600);

    h.prov.failSetAccess = false;
    const svc = await restart(h);
    await svc.ensureOAuth();
    expect(h.prov.calls).toContain(`group:remove:${USER_A}`);
    expect(h.prov.calls).toContain(`tokens:delete:${USER_A}`);
    expect(await queued(h)).toEqual([]);
  });

  test('the maintenance tick drains the persisted queue after a restart too', async () => {
    const h = await bound(USER_A);
    h.prov.failDelete = true;
    await h.svc.unbind(USER_A);
    h.prov.failDelete = false;
    const svc = await restart(h);
    // The tick provisions OAuth first (which drains), then drains again: the queue empties once.
    await svc.maintain();
    expect(h.prov.calls.filter((c) => c === `tokens:delete:${USER_A}`)).toHaveLength(1);
    expect(await queued(h)).toEqual([]);
  });

  test('a restore quarantine at start queues every dropped binding durably; a second restart still cleans them up', async () => {
    const h = await bound(USER_A, USER_B);
    // The restore: the projection does not match access.json, so start() quarantines.
    await restart(h, () => undefined);
    expect((await queued(h)).map((u) => u.userUuid).sort()).toEqual([USER_A, USER_B].sort());
    expect(h.prov.calls).toEqual([]);

    // The server restarts again before any drain ran (e.g. stopped right after the restore).
    const svc = await restart(h);
    await svc.ensureOAuth();
    for (const u of [USER_A, USER_B]) {
      expect(h.prov.calls).toContain(`group:remove:${u}`);
      expect(h.prov.calls).toContain(`tokens:delete:${u}`);
    }
    expect(await queued(h)).toEqual([]);
  });

  test('a profile deletion whose cleanup fails is retried after a restart', async () => {
    const h = await bound(USER_B);
    h.prov.failSetAccess = true;
    await h.svc.deleteProfile('dev');
    h.prov.failSetAccess = false;
    const svc = await restart(h);
    await svc.ensureOAuth();
    expect(h.prov.calls).toContain(`group:remove:${USER_B}`);
    expect(await queued(h)).toEqual([]);
  });

  test('a successful unbind leaves nothing queued', async () => {
    const h = await bound(USER_A);
    await h.svc.unbind(USER_A);
    expect(h.prov.calls).toEqual([`group:remove:${USER_A}`, `tokens:delete:${USER_A}`]);
    expect(await queued(h)).toEqual([]);
  });

  test('re-binding a user drops their queued cleanup: the new binding keeps its group membership', async () => {
    const h = await bound(USER_A);
    h.prov.failSetAccess = true;
    await h.svc.unbind(USER_A);
    h.prov.failSetAccess = false;
    await h.svc.bind(USER_A, 'dev');
    expect(await queued(h)).toEqual([]);
    h.prov.calls.length = 0;
    await h.svc.ensureOAuth();
    expect(h.prov.calls).not.toContain(`group:remove:${USER_A}`);
    const svc = await restart(h);
    await svc.ensureOAuth();
    expect(h.prov.calls).not.toContain(`group:remove:${USER_A}`);
  });

  test('an entry for a user who is still bound (intent written, binding removal never landed) is dropped without touching Authentik', async () => {
    const h = await bound(USER_A);
    await h.files.writePrivateFile(
      h.paths.oauthCleanup,
      `${JSON.stringify({ version: 1, users: [{ userUuid: USER_A, removeGroup: true, queuedAt: '2026-06-01T11:00:00Z' }] })}\n`,
    );
    const svc = await restart(h);
    await svc.ensureOAuth();
    expect(h.prov.calls).not.toContain(`group:remove:${USER_A}`);
    expect(h.prov.calls).not.toContain(`tokens:delete:${USER_A}`);
    expect(await queued(h)).toEqual([]);
    expect(await svc.listBindings()).toHaveLength(1);
  });

  test('an unbind whose binding write fails leaves the user bound and in the group', async () => {
    const h = await bound(USER_A);
    h.files.failWrites = (p) => p === h.paths.access;
    await expect(h.svc.unbind(USER_A)).rejects.toMatchObject({ code: 'MCP_ACCESS_STORE_UNAVAILABLE' });
    h.files.failWrites = undefined;
    await h.svc.ensureOAuth();
    expect(h.prov.calls).not.toContain(`group:remove:${USER_A}`);
    expect(await h.svc.listBindings()).toHaveLength(1);
  });

  test('an unparseable queue file does not stop the service; the next change replaces it', async () => {
    const h = await bound(USER_A);
    await h.files.writePrivateFile(h.paths.oauthCleanup, '{ not json');
    const svc = await restart(h);
    expect(svc.status()).toEqual({ state: 'ready' });
    h.prov.failDelete = true;
    await svc.unbind(USER_A);
    expect((await queued(h)).map((u) => u.userUuid)).toEqual([USER_A]);
  });

  test('a queue that cannot be written is still retried in memory by the same process', async () => {
    const h = await bound(USER_A);
    h.files.failWrites = (p) => p === h.paths.oauthCleanup;
    h.prov.failSetAccess = true;
    await h.svc.unbind(USER_A);
    h.prov.failSetAccess = false;
    h.prov.calls.length = 0;
    await h.svc.ensureOAuth();
    expect(h.prov.calls).toContain(`group:remove:${USER_A}`);
    expect(h.prov.calls).toContain(`tokens:delete:${USER_A}`);
  });

  test('without OAuth the cleanup stays queued until OAuth is back', async () => {
    const h = await bound(USER_A);
    h.prov.failSetAccess = true;
    await h.svc.unbind(USER_A);
    h.prov.failSetAccess = false;
    h.env.HOLA_AUTH_MODE = 'none';
    let svc = await restart(h);
    await svc.maintain();
    expect(h.prov.calls).toEqual([]);
    expect((await queued(h)).map((u) => u.userUuid)).toEqual([USER_A]);
    h.env.HOLA_AUTH_MODE = 'authentik';
    svc = await restart(h);
    await svc.ensureOAuth();
    expect(h.prov.calls).toContain(`group:remove:${USER_A}`);
    expect(await queued(h)).toEqual([]);
  });
});
