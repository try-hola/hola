import { createHash } from 'node:crypto';

import { describe, expect, test } from 'bun:test';

import { started, USER_A, USER_B } from './access-harness';

const codeOf = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
    return 'resolved';
  } catch (e) {
    return (e as { code: string }).code;
  }
};

describe('access service: OAuth bindings (AUTH-SUB-UUID)', () => {
  test('bind adds the Authentik group member FIRST, then stores sha256(lowercase uuid) and projects it', async () => {
    const h = await started();
    await h.svc.createProfile({ id: 'dev', name: 'Dev' });
    h.prov.calls.length = 0;
    h.events.length = 0;
    const b = await h.svc.bind(USER_A.toUpperCase(), 'dev', 'admin');
    expect(h.prov.calls).toEqual([`group:add:${USER_A}`]);
    expect(b).toMatchObject({ userUuid: USER_A, username: 'alice', profile: 'dev' });
    expect(h.writer.current().subjects).toEqual([
      { subject: `sha256:${createHash('sha256').update(USER_A).digest('hex')}`, profile: 'dev' },
    ]);
    expect(h.events).toEqual(['setAccess', 'requestApply', 'audit']);
    expect((await h.svc.listBindings())[0]).toEqual(b);
    expect((await h.svc.listProfiles())[0]!.bindingCount).toBe(1);
  });

  test('a failed group add leaves no binding', async () => {
    const h = await started();
    await h.svc.createProfile({ id: 'dev', name: 'Dev' });
    h.prov.failSetAccess = true;
    expect(await codeOf(h.svc.bind(USER_A, 'dev'))).not.toBe('resolved');
    expect(await h.svc.listBindings()).toEqual([]);
    expect(h.writer.current().subjects).toEqual([]);
  });

  test('re-binding a user moves them to the new profile (one binding per subject)', async () => {
    const h = await started();
    await h.svc.createProfile({ id: 'dev', name: 'Dev' });
    await h.svc.createProfile({ id: 'ops', name: 'Ops' });
    await h.svc.bind(USER_A, 'dev');
    await h.svc.bind(USER_A, 'ops');
    expect((await h.svc.listBindings()).map((b) => b.profile)).toEqual(['ops']);
  });

  test('bind refuses a malformed uuid and an unknown profile', async () => {
    const h = await started();
    await h.svc.createProfile({ id: 'dev', name: 'Dev' });
    expect(await codeOf(h.svc.bind('not-a-uuid', 'dev'))).toBe('VALIDATION_ERROR');
    expect(await codeOf(h.svc.bind(USER_A, 'ghost'))).toBe('MCP_PROFILE_NOT_FOUND');
  });

  test("unbind projects and requests apply BEFORE touching Authentik, then removes the group and deletes the user's access tokens (FR-057)", async () => {
    const h = await started();
    await h.svc.createProfile({ id: 'dev', name: 'Dev' });
    await h.svc.bind(USER_A, 'dev');
    h.prov.calls.length = 0;
    const order: string[] = [];
    const orig = h.prov.setMcpAccess.bind(h.prov);
    h.prov.setMcpAccess = async (u, m) => {
      order.push(`authentik:${h.writer.current().subjects.length}:${h.applies.length}`);
      return orig(u, m);
    };
    h.applies.length = 0;
    await h.svc.unbind(USER_A, 'admin');
    expect(order).toEqual(['authentik:0:1']);
    expect(h.prov.calls).toEqual([`group:remove:${USER_A}`, `tokens:delete:${USER_A}`]);
    expect(h.writer.current().subjects).toEqual([]);
    expect(await codeOf(h.svc.unbind(USER_A))).toBe('MCP_BINDING_NOT_FOUND');
  });

  test('an Authentik failure during unbind still resolves (the projection already denies) and the cleanup is retried by ensureOAuth', async () => {
    const h = await started();
    await h.svc.createProfile({ id: 'dev', name: 'Dev' });
    await h.svc.bind(USER_A, 'dev');
    h.prov.failSetAccess = true;
    await h.svc.unbind(USER_A);
    expect(h.writer.current().subjects).toEqual([]);
    h.prov.failSetAccess = false;
    h.prov.calls.length = 0;
    await h.svc.ensureOAuth();
    expect(h.prov.calls).toContain(`group:remove:${USER_A}`);
    expect(h.prov.calls).toContain(`tokens:delete:${USER_A}`);
  });

  test('deleting a profile removes its users from the group and deletes their OAuth tokens', async () => {
    const h = await started();
    await h.svc.createProfile({ id: 'dev', name: 'Dev' });
    await h.svc.bind(USER_B, 'dev');
    h.prov.calls.length = 0;
    await h.svc.deleteProfile('dev');
    expect(h.prov.calls).toEqual([`group:remove:${USER_B}`, `tokens:delete:${USER_B}`]);
  });

  test('ensureOAuth provisions the resource, writes the introspection secret (0440, adapter group) and the oauth block of config.json', async () => {
    const h = await started();
    await h.svc.ensureOAuth();
    expect(h.prov.calls[0]).toBe('ensure:https://mcp.example.test/mcp');
    const secret = h.files.files.get(h.paths.adapterIntrospectionSecret)!;
    expect(secret).toMatchObject({ content: 'synthetic-introspection-secret\n', gid: 64991, mode: 0o440 });
    const cfg = JSON.parse((await h.files.read(h.paths.adapterConfig))!);
    expect(cfg).toEqual({
      version: 1,
      resourceMetadataUrl: 'https://mcp.example.test/.well-known/oauth-protected-resource/mcp',
      oauth: {
        issuer: 'https://auth.example.test/application/o/hola-mcp/',
        audience: 'https://mcp.example.test/mcp',
        scope: 'hola:mcp',
        jwksUrl: 'http://172.20.0.7:9000/application/o/hola-mcp/jwks/',
        introspectionUrl: 'http://172.20.0.7:9000/application/o/introspect/',
        clientId: 'hola-mcp-client',
        introspectionClientId: 'hola-mcp-introspection-client',
        introspectionCacheMs: 2000,
        introspectionTimeoutMs: 3000,
      },
    });
    expect(h.files.files.get(h.paths.adapterConfig)).toMatchObject({ gid: 64991, mode: 0o440 });
    expect(JSON.stringify(cfg)).not.toContain('synthetic-introspection-secret');
  });

  test('a restart adopts the introspection client id from the config on disk, and the public client id stays the one users see', async () => {
    const h = await started();
    await h.svc.ensureOAuth();
    const rebuilt = h.rebuild();
    await rebuilt.start(await h.writer.load());
    expect(rebuilt.oauthInfo()).toEqual({
      issuer: 'https://auth.example.test/application/o/hola-mcp/',
      clientId: 'hola-mcp-client',
    });
    const cfg = JSON.parse((await h.files.read(h.paths.adapterConfig))!);
    expect(cfg.oauth).toMatchObject({
      clientId: 'hola-mcp-client',
      introspectionClientId: 'hola-mcp-introspection-client',
    });
  });

  test('when Authentik cannot be reached the oauth block stays absent (JWTs get 401 oauth-unavailable), startup is not failed', async () => {
    const h = await started();
    h.docker.existingNetworks.set('hola', []);
    await h.svc.ensureOAuth();
    const cfg = JSON.parse((await h.files.read(h.paths.adapterConfig))!);
    expect(cfg.oauth).toBeUndefined();
    expect(h.svc.status().state).toBe('ready');
  });

  test('a provisioner failure leaves OAuth unavailable and does not throw', async () => {
    const h = await started();
    h.prov.ensureMcpResource = async () => {
      throw new Error('authentik 500');
    };
    await h.svc.ensureOAuth();
    expect(JSON.parse((await h.files.read(h.paths.adapterConfig))!).oauth).toBeUndefined();
  });
});

describe('OAuth provisioning retry', () => {
  test('a failed provisioning attempt is retried by the maintenance tick until it succeeds, then not repeated', async () => {
    const h = await started();
    let fail = true;
    const orig = h.prov.ensureMcpResource.bind(h.prov);
    h.prov.ensureMcpResource = async (i) => {
      if (fail) throw new Error('authentik not ready');
      return orig(i);
    };
    await h.svc.ensureOAuth();
    expect(JSON.parse((await h.files.read(h.paths.adapterConfig))!).oauth).toBeUndefined();
    await h.svc.maintain();
    expect(JSON.parse((await h.files.read(h.paths.adapterConfig))!).oauth).toBeUndefined();
    fail = false;
    await h.svc.maintain();
    expect(JSON.parse((await h.files.read(h.paths.adapterConfig))!).oauth.clientId).toBe('hola-mcp-client');
    h.prov.calls.length = 0;
    await h.svc.maintain();
    expect(h.prov.calls.filter((c) => c.startsWith('ensure:'))).toEqual([]);
  });

  test('under HOLA_AUTH_MODE=none the tick never provisions', async () => {
    const h = await started({ HOLA_AUTH_MODE: 'none', HOLA_MCP_DOMAIN: 'mcp.example.test' });
    await h.svc.maintain();
    expect(h.prov.calls).toEqual([]);
  });
});

describe('OAuth block across a restart', () => {
  test('a restarted service keeps the provisioned oauth block until ensureOAuth refreshes it (no oauth-unavailable gap)', async () => {
    const h = await started();
    await h.svc.ensureOAuth();
    const before = JSON.parse((await h.files.read(h.paths.adapterConfig))!);
    const svc = h.rebuild();
    await svc.start(await h.writer.load());
    expect(JSON.parse((await h.files.read(h.paths.adapterConfig))!)).toEqual(before);
  });

  test('under none mode the block is dropped on start', async () => {
    const h = await started();
    await h.svc.ensureOAuth();
    h.env.HOLA_AUTH_MODE = 'none';
    const svc = h.rebuild();
    await svc.start(await h.writer.load());
    expect(JSON.parse((await h.files.read(h.paths.adapterConfig))!)).toEqual({ version: 1 });
  });
});
