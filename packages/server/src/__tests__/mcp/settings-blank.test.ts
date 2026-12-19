/**
 * Blank means unset (spec 002, slice 05, D05-17, O13): `''` and `'  '` (the Compose passthrough of an
 * unset `.env` key) give the default at every reader of an MCP setting, never a value.
 */
import { describe, expect, test } from 'bun:test';

import { RealMcpAccessService } from '../../services/core/mcp/access';
import { createMockMcpRuntime } from '../../services/core/mcp/runtime';
import { buildGatewayParts } from '../../services/core/mcp/runtime-gateway';
import { resolveMcpSettings } from '../../services/core/mcp/settings';
import { resolveMcpAuthContainer } from '../../services/core/mcp/types';
import { resolveMcpGatewayContainer, resolveMcpProvider } from '../../services/core/mcp-aggregation';
import { DEFAULT_AGENTGATEWAY_IMAGE } from '../../services/core/platform-images';
import { platformContainers } from '../../services/core/platform-attachments';
import { reservedCoreHosts } from '../../services/core/routing';

const BLANKS = ['', '  '];

describe.each(BLANKS)('blank value %p', (blank) => {
  test('HOLA_MCP_ENABLED is off with no warning', () => {
    expect(resolveMcpProvider(blank)).toEqual({ enabled: false });
  });

  test('the five resolveMcpSettings keys give their defaults and no problem', () => {
    const settings = resolveMcpSettings({
      HOLA_MCP_RATE_LIMIT_PER_MINUTE: blank,
      HOLA_MCP_RESPONSE_IDLE_TIMEOUT_SECONDS: blank,
      HOLA_MCP_EXPOSURE: blank,
      HOLA_MCP_PRIVATE_SOURCES: blank,
      HOLA_MCP_DOMAIN: blank,
    } as NodeJS.ProcessEnv);
    expect(settings).toMatchObject({ rateLimitPerMinute: 600, responseIdleTimeoutSeconds: 120, exposure: 'private', domain: undefined, problems: [] });
    expect(settings.privateSources.length).toBeGreaterThan(0);
  });

  test('the gateway and auth container names', () => {
    expect(resolveMcpGatewayContainer(blank)).toBe('hola-mcp-gateway');
    expect(resolveMcpAuthContainer(blank)).toBe('hola-mcp-auth');
  });

  test('HOLA_MCP_GATEWAY_IMAGE and the container in buildGatewayParts', () => {
    const env = { HOLA_MCP_GATEWAY_IMAGE: blank, HOLA_MCP_GATEWAY_CONTAINER: blank, HOLA_MCP_AUTH_CONTAINER: blank } as NodeJS.ProcessEnv;
    const rt = createMockMcpRuntime({ enabled: true });
    buildGatewayParts(rt, { ...rt.deps, env });
    const options = (rt.gateway as unknown as { options: { image: string; container: string; adapter: { container: string } } }).options;
    expect(options.image).toBe(DEFAULT_AGENTGATEWAY_IMAGE);
    expect(options.container).toBe('hola-mcp-gateway');
    expect(options.adapter.container).toBe('hola-mcp-auth');
  });

  test('the access domain is unset, so no protected-resource metadata is built', () => {
    const env = { HOLA_AUTH_MODE: 'authentik', HOLA_MCP_DOMAIN: blank } as NodeJS.ProcessEnv;
    const rt = createMockMcpRuntime({ enabled: true });
    const access = new RealMcpAccessService({ ...rt.deps, files: rt.files, paths: rt.paths, env } as never);
    expect((access as unknown as { domain: string | undefined }).domain).toBeUndefined();
    expect(access.protectedResourceMetadata()).toBeUndefined();
  });

  test('reservedCoreHosts reserves nothing for a blank MCP domain', () => {
    expect([...reservedCoreHosts({ HOLA_MCP_DOMAIN: blank } as NodeJS.ProcessEnv)]).toEqual([]);
  });

  test('platformContainers names the default gateway container', () => {
    expect(platformContainers({ HOLA_MCP_GATEWAY_CONTAINER: blank }).mcp).toBe('hola-mcp-gateway');
  });
});
