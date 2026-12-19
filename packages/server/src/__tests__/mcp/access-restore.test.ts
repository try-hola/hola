import { describe, expect, test } from 'bun:test';

import { parseAccessFile } from '../../services/core/mcp/access-store';
import type { McpAdapterStoreV1 } from '../../services/core/mcp/types';
import { harness, started, USER_A } from './access-harness';

/** Every row of the restore-detection table (contracts/mcp-access-service.md). */
async function populated() {
  const h = await started();
  await h.svc.createProfile({ id: 'dev', name: 'Dev' });
  const t = await h.svc.createToken({ name: 'a', profile: 'dev' });
  await h.svc.bind(USER_A, 'dev');
  return { h, t };
}

const restart = async (h: Awaited<ReturnType<typeof populated>>['h'], prepare?: (loaded: McpAdapterStoreV1 | undefined) => McpAdapterStoreV1 | undefined) => {
  const loaded = prepare ? prepare(await h.writer.load()) : await h.writer.load();
  const svc = h.rebuild();
  await svc.start(loaded);
  return svc;
};

describe('restore detection at start', () => {
  test('consistent projection → projected as is, nothing revoked', async () => {
    const { h, t } = await populated();
    await restart(h);
    const file = parseAccessFile((await h.files.read(h.paths.access))!);
    expect(file.tokens.find((x) => x.id === t.id)!.revokedAt).toBeUndefined();
    expect(file.bindings).toHaveLength(1);
    expect(h.writer.current().tokens[0]!.revoked).toBe(false);
  });

  test('access.json absent → created with a new epoch and projected EMPTY: restore never resurrects a token', async () => {
    const { h } = await populated();
    const oldEpoch = parseAccessFile((await h.files.read(h.paths.access))!).epoch;
    h.files.files.delete(h.paths.access);
    await restart(h);
    const file = parseAccessFile((await h.files.read(h.paths.access))!);
    expect(file.epoch).not.toBe(oldEpoch);
    expect(h.writer.current().tokens).toEqual([]);
    expect(h.writer.current().subjects).toEqual([]);
  });

  test('projection absent or unreadable → quarantine: tokens revoked (restore), bindings dropped, epoch re-minted, then projected', async () => {
    for (const loaded of [undefined] as const) {
      const { h, t } = await populated();
      const oldEpoch = parseAccessFile((await h.files.read(h.paths.access))!).epoch;
      await restart(h, () => loaded);
      const file = parseAccessFile((await h.files.read(h.paths.access))!);
      expect(file.tokens.find((x) => x.id === t.id)).toMatchObject({ revokedReason: 'restore' });
      expect(file.bindings).toEqual([]);
      expect(file.epoch).not.toBe(oldEpoch);
      expect(h.writer.current().tokens[0]!.revoked).toBe(true);
      expect(h.writer.current().subjects).toEqual([]);
      expect(h.writer.current().source.epoch).toBe(file.epoch);
    }
  });

  test('epoch differs → quarantine', async () => {
    const { h, t } = await populated();
    await restart(h, (l) => ({ ...l!, source: { ...l!.source, epoch: 'f'.repeat(32) } }));
    expect(parseAccessFile((await h.files.read(h.paths.access))!).tokens.find((x) => x.id === t.id)!.revokedReason).toBe('restore');
  });

  test('projection source.revision greater than access.json revision (an older access.json was restored) → quarantine', async () => {
    const { h, t } = await populated();
    await restart(h, (l) => ({ ...l!, source: { ...l!.source, revision: l!.source.revision + 5 } }));
    expect(parseAccessFile((await h.files.read(h.paths.access))!).tokens.find((x) => x.id === t.id)!.revokedReason).toBe('restore');
  });

  test('projection source.revision lower than access.json (the projection lagged) → NOT a restore; it is re-projected', async () => {
    const { h, t } = await populated();
    await restart(h, (l) => ({ ...l!, source: { ...l!.source, revision: 0 } }));
    expect(parseAccessFile((await h.files.read(h.paths.access))!).tokens.find((x) => x.id === t.id)!.revokedAt).toBeUndefined();
    expect(h.writer.current().tokens[0]!.revoked).toBe(false);
  });

  test('quarantine queues Authentik cleanup for dropped bindings, drained by the next ensureOAuth', async () => {
    const { h } = await populated();
    const svc = await restart(h, () => undefined);
    h.prov.calls.length = 0;
    await svc.ensureOAuth();
    expect(h.prov.calls).toContain(`group:remove:${USER_A}`);
    expect(h.prov.calls).toContain(`tokens:delete:${USER_A}`);
  });

  test('quarantineAfterRestore (the explicit hook) does the same in one write and one projection', async () => {
    const { h, t } = await populated();
    h.events.length = 0;
    await h.svc.quarantineAfterRestore();
    expect(h.events.filter((e) => e === 'setAccess')).toHaveLength(1);
    const file = parseAccessFile((await h.files.read(h.paths.access))!);
    expect(file.tokens.find((x) => x.id === t.id)!.revokedReason).toBe('restore');
    expect(file.bindings).toEqual([]);
    expect(h.audits.at(-1)).toEqual({ action: 'restore.quarantine', by: undefined, target: 'all' });
  });

  test('a fresh install (no access.json, no projection) is not a quarantine', async () => {
    const h = harness();
    await h.svc.start(await h.writer.load());
    expect(h.audits).toEqual([]);
    expect(h.svc.status()).toEqual({ state: 'ready' });
  });
});

// Slice 05 (O7, D05-3): a restored host starts with MCP off, whatever HOLA_MCP_ENABLED says.
describe('the operator switch after a restore', () => {
  test('a quarantine at start writes the switch off with reason restore; enabling is an explicit act', async () => {
    const { h } = await populated();
    expect(h.providerSwitch.effective()).toEqual({ on: true });
    await restart(h, () => undefined);
    expect(h.providerSwitch.operator()).toMatchObject({ state: 'off', reason: 'restore' });
    expect(h.providerSwitch.effective()).toEqual({ on: false, reason: 'operator-disabled' });
    await h.providerSwitch.set({ enabled: true }, 'Administrator');
    expect(h.providerSwitch.effective()).toEqual({ on: true });
    expect(h.providerSwitch.operator()).toMatchObject({ state: 'on', reason: 'operator' });
  });

  test('the explicit quarantine hook does the same, and a consistent restart leaves the switch alone', async () => {
    const { h } = await populated();
    await restart(h);
    expect(h.providerSwitch.operator()).toEqual({ state: 'absent' });
    await h.svc.quarantineAfterRestore();
    expect(h.providerSwitch.operator()).toMatchObject({ state: 'off', reason: 'restore' });
  });

  test('a restore that cannot write the switch file still leaves it off in memory', async () => {
    const { h } = await populated();
    h.providerSwitch.failWrites = true;
    await h.svc.quarantineAfterRestore();
    expect(h.providerSwitch.effective().on).toBe(false);
  });
});
