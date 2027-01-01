import { describe, expect, test } from 'bun:test';

import { started } from './access-harness';

describe('access service: protected-resource metadata for the gateway', () => {
  test('is undefined until OAuth is provisioned', async () => {
    const h = await started();
    expect(h.svc.protectedResourceMetadata()).toBeUndefined();
  });

  test('after provisioning with an https issuer it names the resource, the issuer and the one scope, and an apply is requested so the gateway renders it', async () => {
    const h = await started();
    await h.svc.ensureOAuth();
    expect(h.svc.protectedResourceMetadata()).toEqual({
      resource: 'https://mcp.example.test/mcp',
      authorizationServers: ['https://auth.example.test/application/o/hola-mcp/'],
      scopesSupported: ['hola:mcp'],
    });
    expect(h.applies).toContain('access');
  });

  test('an http issuer yields no metadata (the renderer refuses non-https URLs)', async () => {
    const h = await started();
    h.prov.ensureMcpResource = async () => ({
      issuer: 'http://auth.example.test/application/o/hola-mcp/',
      applicationSlug: 'hola-mcp',
      clientId: 'c',
      introspectionClientId: 'ci',
      introspectionClientSecret: 'synthetic-introspection-secret',
    });
    await h.svc.ensureOAuth();
    expect(h.svc.protectedResourceMetadata()).toBeUndefined();
  });

  test('none mode yields no metadata', async () => {
    const h = await started({ HOLA_AUTH_MODE: 'none', HOLA_MCP_DOMAIN: 'mcp.example.test' });
    await h.svc.ensureOAuth();
    expect(h.svc.protectedResourceMetadata()).toBeUndefined();
  });
});
