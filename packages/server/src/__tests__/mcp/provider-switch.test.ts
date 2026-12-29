/**
 * The operator switch (spec 002, slice 05, D05-1, D05-4): `config/mcp/provider.json` over the host
 * gate. Absent → the host gate decides; unreadable → off, never on; written 0600 through the file
 * store with temp + rename.
 */
import { describe, expect, test } from 'bun:test';

import { MockMcpFileStore } from '../../services/core/mcp/files';
import { MockMcpProviderSwitch, RealMcpProviderSwitch } from '../../services/core/mcp/provider-switch';
import { mcpPaths } from '../../services/core/mcp/types';

const paths = mcpPaths('/data');
const AUTHENTIK = { HOLA_AUTH_MODE: 'authentik', HOLA_MCP_DOMAIN: 'mcp.example.test' };

const build = (env: NodeJS.ProcessEnv = {}, files = new MockMcpFileStore()) => {
  const sw = new RealMcpProviderSwitch(files, paths, { env, now: () => new Date('2026-12-19T10:00:00Z') });
  return { sw, files };
};
const stored = (files: MockMcpFileStore) => JSON.parse(files.files.get(paths.providerSwitch)!.content);

describe('effective state', () => {
  test('absent file: the operator switch is absent and the effective state follows the host gate', async () => {
    const on = build({ HOLA_MCP_ENABLED: 'true' });
    await on.sw.load();
    expect(on.sw.operator()).toEqual({ state: 'absent' });
    expect(on.sw.effective()).toEqual({ on: true });
    const off = build({});
    await off.sw.load();
    expect(off.sw.effective()).toEqual({ on: false, reason: 'not-installed' });
    expect(off.sw.hostGate()).toEqual({ enabled: false });
  });

  test('a stray host gate value is reported, never treated as on', async () => {
    const { sw } = build({ HOLA_MCP_ENABLED: 'yes' });
    await sw.load();
    expect(sw.hostGate().enabled).toBe(false);
    expect(sw.hostGate().warning).toContain('HOLA_MCP_ENABLED');
  });

  test('{ enabled: false } is off even with the host gate on', async () => {
    const files = new MockMcpFileStore();
    await files.writePrivateFile(
      paths.providerSwitch,
      JSON.stringify({ version: 1, enabled: false, changedAt: '2026-12-01T00:00:00Z', reason: 'operator' }),
    );
    const { sw } = build({ HOLA_MCP_ENABLED: 'true' }, files);
    await sw.load();
    expect(sw.effective()).toEqual({ on: false, reason: 'operator-disabled' });
    expect(sw.operator()).toEqual({ state: 'off', reason: 'operator', changedAt: '2026-12-01T00:00:00Z' });
  });

  test.each([
    ['not JSON', '{nope'],
    [
      'an unknown key',
      JSON.stringify({ version: 1, enabled: true, changedAt: '2026-12-01T00:00:00Z', reason: 'operator', extra: 1 }),
    ],
    [
      'a wrong version',
      JSON.stringify({ version: 2, enabled: true, changedAt: '2026-12-01T00:00:00Z', reason: 'operator' }),
    ],
    [
      'a wrong type',
      JSON.stringify({ version: 1, enabled: 'yes', changedAt: '2026-12-01T00:00:00Z', reason: 'operator' }),
    ],
    [
      'an unknown exposure',
      JSON.stringify({
        version: 1,
        enabled: true,
        exposure: 'world',
        changedAt: '2026-12-01T00:00:00Z',
        reason: 'operator',
      }),
    ],
  ])('unreadable (%s) → off with operator-switch-unreadable, never on', async (_name, text) => {
    const files = new MockMcpFileStore();
    await files.writePrivateFile(paths.providerSwitch, text);
    const { sw } = build({ HOLA_MCP_ENABLED: 'true' }, files);
    await sw.load();
    expect(sw.operator()).toEqual({ state: 'unreadable' });
    expect(sw.effective()).toEqual({ on: false, reason: 'operator-switch-unreadable' });
  });

  test('an exposure-only change over an unreadable switch keeps it off (fail closed)', async () => {
    const files = new MockMcpFileStore();
    await files.writePrivateFile(paths.providerSwitch, '{nope');
    const { sw } = build({ HOLA_MCP_ENABLED: 'true' }, files);
    await sw.load();
    await sw.set({ exposure: 'private' }, 'Administrator');
    expect(stored(files)).toMatchObject({ enabled: false, exposure: 'private' });
    expect(sw.effective()).toEqual({ on: false, reason: 'operator-disabled' });
  });

  test('a file that cannot be read at all is unreadable too', async () => {
    const files = new MockMcpFileStore();
    files.read = async () => {
      throw new Error('EIO');
    };
    const { sw } = build({ HOLA_MCP_ENABLED: 'true' }, files);
    await sw.load();
    expect(sw.effective()).toEqual({ on: false, reason: 'operator-switch-unreadable' });
  });
});

describe('writes', () => {
  test('set writes 0600 through the private writer (temp + rename) and a reload reads it back', async () => {
    const { sw, files } = build({ HOLA_MCP_ENABLED: 'true' });
    await sw.load();
    await sw.set({ enabled: false }, 'Administrator');
    expect(files.files.get(paths.providerSwitch)!.mode).toBe(0o600);
    expect(files.renames).toContain(paths.providerSwitch);
    expect(stored(files)).toEqual({
      version: 1,
      enabled: false,
      changedAt: '2026-12-19T10:00:00Z',
      changedBy: 'Administrator',
      reason: 'operator',
    });
    expect(sw.effective()).toEqual({ on: false, reason: 'operator-disabled' });
    const again = new RealMcpProviderSwitch(files, paths, { env: { HOLA_MCP_ENABLED: 'true' } });
    await again.load();
    expect(again.operator()).toMatchObject({ state: 'off', reason: 'operator', changedBy: 'Administrator' });
  });

  test('a write that fails changes nothing and is MCP_OPERATOR_SWITCH_UNAVAILABLE', async () => {
    const { sw, files } = build({ HOLA_MCP_ENABLED: 'true' });
    await sw.load();
    files.failWrites = () => true;
    await expect(sw.set({ enabled: false })).rejects.toMatchObject({
      code: 'MCP_OPERATOR_SWITCH_UNAVAILABLE',
      status: 503,
    });
    expect(sw.effective()).toEqual({ on: true });
    expect(files.files.has(paths.providerSwitch)).toBe(false);
  });

  test('enabling or changing exposure with the host gate off is MCP_NOT_INSTALLED with the host step', async () => {
    const { sw, files } = build({});
    await sw.load();
    const err = await sw.set({ enabled: true }).catch((e) => e);
    expect(err).toMatchObject({ code: 'MCP_NOT_INSTALLED', status: 409 });
    expect(err.action).toContain('HOLA_MCP_ENABLED=true');
    expect(err.action).toContain('COMPOSE_PROFILES');
    expect(files.files.has(paths.providerSwitch)).toBe(false);
  });

  test('an empty update is a validation error', async () => {
    const { sw } = build({ HOLA_MCP_ENABLED: 'true' });
    await sw.load();
    await expect(sw.set({})).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  });

  test("quarantine writes the switch off with reason 'restore' and a restart keeps it off", async () => {
    const { sw, files } = build({ HOLA_MCP_ENABLED: 'true' });
    await sw.load();
    await sw.quarantine();
    expect(stored(files)).toMatchObject({ enabled: false, reason: 'restore' });
    expect(sw.operator()).toMatchObject({ state: 'off', reason: 'restore' });
    const again = new RealMcpProviderSwitch(files, paths, { env: { HOLA_MCP_ENABLED: 'true' } });
    await again.load();
    expect(again.effective()).toEqual({ on: false, reason: 'operator-disabled' });
  });

  test('quarantine stays off in memory even when the file cannot be written (fail closed)', async () => {
    const { sw, files } = build({ HOLA_MCP_ENABLED: 'true' });
    await sw.load();
    files.failWrites = () => true;
    await sw.quarantine();
    expect(sw.effective().on).toBe(false);
  });

  test('an operator enable after a restore is an explicit act and clears the restore reason', async () => {
    const { sw } = build({ HOLA_MCP_ENABLED: 'true' });
    await sw.load();
    await sw.quarantine();
    await sw.set({ enabled: true }, 'Administrator');
    expect(sw.operator()).toMatchObject({ state: 'on', reason: 'operator' });
    expect(sw.effective()).toEqual({ on: true });
  });
});

describe('exposure', () => {
  test('the persisted value wins over HOLA_MCP_EXPOSURE; sources are operator, environment, default', async () => {
    const dflt = build({ HOLA_MCP_ENABLED: 'true' });
    await dflt.sw.load();
    expect(dflt.sw.exposure()).toEqual({ mode: 'private', source: 'default' });
    const env = build({ HOLA_MCP_ENABLED: 'true', HOLA_MCP_EXPOSURE: 'public' });
    await env.sw.load();
    expect(env.sw.exposure()).toEqual({ mode: 'public', source: 'environment' });
    const operator = build({ HOLA_MCP_ENABLED: 'true', HOLA_MCP_EXPOSURE: 'public', ...AUTHENTIK });
    await operator.sw.load();
    await operator.sw.set({ exposure: 'private' }, 'a');
    expect(operator.sw.exposure()).toEqual({ mode: 'private', source: 'operator' });
  });

  test("blank means unset: '' and whitespace give the default", async () => {
    for (const value of ['', '   ']) {
      const { sw } = build({ HOLA_MCP_ENABLED: 'true', HOLA_MCP_EXPOSURE: value });
      await sw.load();
      expect(sw.exposure()).toEqual({ mode: 'private', source: 'default' });
    }
  });

  test('public records who acknowledged and when; back to private keeps no acknowledgement requirement', async () => {
    const { sw, files } = build({ HOLA_MCP_ENABLED: 'true', ...AUTHENTIK });
    await sw.load();
    await sw.set({ exposure: 'public', acknowledgePublicExposure: true }, 'Administrator');
    expect(stored(files)).toMatchObject({
      exposure: 'public',
      publicAcknowledgedAt: '2026-12-19T10:00:00Z',
      publicAcknowledgedBy: 'Administrator',
    });
    expect(sw.exposure()).toEqual({ mode: 'public', source: 'operator', publicAcknowledgedAt: '2026-12-19T10:00:00Z' });
    await sw.set({ exposure: 'private' });
    expect(sw.exposure().mode).toBe('private');
  });
});

describe('the mock', () => {
  test('behaves like the real switch over memory, with a settable host gate', async () => {
    const mock = new MockMcpProviderSwitch({ hostGate: true });
    expect(mock.effective()).toEqual({ on: true });
    await mock.set({ enabled: false }, 'a');
    expect(mock.effective()).toEqual({ on: false, reason: 'operator-disabled' });
    mock.hostGateEnabled = false;
    expect(mock.effective().reason).toBe('not-installed');
    await expect(mock.set({ enabled: true })).rejects.toMatchObject({ code: 'MCP_NOT_INSTALLED' });
  });
});

describe('recordOnIfAbsent (#820)', () => {
  const OFF = JSON.stringify({ version: 1, enabled: false, changedAt: '2026-12-01T00:00:00Z', reason: 'operator' });

  test('host gate on, no switch: writes { enabled: true, reason: operator } 0600 and resolves true', async () => {
    const { sw, files } = build({ HOLA_MCP_ENABLED: 'true' });
    await sw.load();
    expect(await sw.recordOnIfAbsent('Administrator')).toBe(true);
    expect(stored(files)).toEqual({
      version: 1,
      enabled: true,
      changedAt: '2026-12-19T10:00:00Z',
      changedBy: 'Administrator',
      reason: 'operator',
    });
    expect(files.files.get(paths.providerSwitch)!.mode).toBe(0o600);
    expect(sw.operator()).toMatchObject({ state: 'on', reason: 'operator', changedBy: 'Administrator' });
    expect(await sw.recordOnIfAbsent('Administrator')).toBe(false);
  });

  test('a recorded switch, an unreadable one or a closed host gate: writes nothing and resolves false', async () => {
    const off = new MockMcpFileStore();
    await off.writePrivateFile(paths.providerSwitch, OFF);
    const recorded = build({ HOLA_MCP_ENABLED: 'true' }, off);
    await recorded.sw.load();
    expect(await recorded.sw.recordOnIfAbsent()).toBe(false);
    expect(off.files.get(paths.providerSwitch)!.content).toBe(OFF);

    const bad = new MockMcpFileStore();
    await bad.writePrivateFile(paths.providerSwitch, '{nope');
    const unreadable = build({ HOLA_MCP_ENABLED: 'true' }, bad);
    await unreadable.sw.load();
    expect(await unreadable.sw.recordOnIfAbsent()).toBe(false);
    expect(bad.files.get(paths.providerSwitch)!.content).toBe('{nope');

    const gateOff = build({});
    await gateOff.sw.load();
    expect(await gateOff.sw.recordOnIfAbsent()).toBe(false);
    expect(gateOff.files.files.has(paths.providerSwitch)).toBe(false);
  });

  test('queued behind a load still reading the file: decides on what the file says, never overwrites it', async () => {
    const files = new MockMcpFileStore();
    await files.writePrivateFile(paths.providerSwitch, OFF);
    const { sw } = build({ HOLA_MCP_ENABLED: 'true' }, files);
    const loading = sw.load();
    expect(await sw.recordOnIfAbsent('Administrator')).toBe(false);
    await loading;
    expect(files.files.get(paths.providerSwitch)!.content).toBe(OFF);
    expect(sw.effective()).toEqual({ on: false, reason: 'operator-disabled' });
  });

  test('queued behind a restore quarantine: the quarantine stands', async () => {
    const { sw, files } = build({ HOLA_MCP_ENABLED: 'true' });
    await sw.load();
    const quarantined = sw.quarantine();
    expect(await sw.recordOnIfAbsent('Administrator')).toBe(false);
    await quarantined;
    expect(stored(files)).toMatchObject({ enabled: false, reason: 'restore' });
    expect(sw.effective()).toEqual({ on: false, reason: 'operator-disabled' });
  });

  test('a write that fails is MCP_OPERATOR_SWITCH_UNAVAILABLE and leaves the switch absent', async () => {
    const sw = new MockMcpProviderSwitch({ hostGate: true });
    sw.failWrites = true;
    await expect(sw.recordOnIfAbsent()).rejects.toMatchObject({ code: 'MCP_OPERATOR_SWITCH_UNAVAILABLE', status: 503 });
    expect(sw.operator()).toEqual({ state: 'absent' });
  });
});
