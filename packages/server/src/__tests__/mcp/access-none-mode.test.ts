import { describe, expect, test } from 'bun:test';

import { harness, started, USER_A } from './access-harness';

const codeOf = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
    return 'resolved';
  } catch (e) {
    return (e as { code: string }).code;
  }
};

describe('access service: HOLA_AUTH_MODE=none', () => {
  const none = { HOLA_AUTH_MODE: 'none', HOLA_MCP_DOMAIN: 'mcp.example.test' };

  test('config.json has no oauth block and no metadata URL; ensureOAuth is a no-op', async () => {
    const h = await started(none);
    await h.svc.ensureOAuth();
    expect(h.prov.calls).toEqual([]);
    expect(JSON.parse((await h.files.read(h.paths.adapterConfig))!)).toEqual({ version: 1 });
    expect(h.files.files.has(h.paths.adapterIntrospectionSecret)).toBe(false);
  });

  test('bind is refused with MCP_OAUTH_UNAVAILABLE and nothing is written; Hola tokens still work', async () => {
    const h = await started(none);
    await h.svc.createProfile({ id: 'dev', name: 'Dev' });
    expect(await codeOf(h.svc.bind(USER_A, 'dev'))).toBe('MCP_OAUTH_UNAVAILABLE');
    expect(h.prov.calls).toEqual([]);
    const t = await h.svc.createToken({ name: 'a', profile: 'dev' });
    expect(h.writer.current().tokens[0]!.id).toBe(t.id);
  });

  test('an absent provisioner behaves the same under authentik mode', async () => {
    const h = harness();
    const svc = h.rebuild();
    (svc as unknown as { provisioner: undefined }).provisioner = undefined;
    await svc.start(await h.writer.load());
    await svc.createProfile({ id: 'dev', name: 'Dev' });
    expect(await codeOf(svc.bind(USER_A, 'dev'))).toBe('MCP_OAUTH_UNAVAILABLE');
  });
});
