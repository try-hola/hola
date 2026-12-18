/**
 * Static posture of the `mcp-gateway` Compose service (spec 002, slice 03, D03-1, FR-005,
 * FR-045): the combined PoC's hardening, the three contract mounts, no host port, no Docker
 * socket, never `hola-data`.
 */
import { describe, test, expect } from 'bun:test';

import { MCP_VOLUMES } from '../../services/core/mcp/types';
import { composeDoc } from './compose-helpers';

const gateway = () => composeDoc().services['mcp-gateway']! as Record<string, unknown> & { volumes?: string[]; networks?: unknown; depends_on?: unknown };

describe('compose: mcp-gateway', () => {
  test('is in the mcp profile with the platform name and the pinned command', () => {
    const g = gateway();
    expect(g).toBeDefined();
    expect(g.profiles).toEqual(['mcp']);
    expect(g.container_name).toBe('hola-mcp-gateway');
    expect(g.command).toEqual(['-f', '/etc/agentgateway/config.yaml']);
  });

  test('runs as the gateway uid with the gateway group, read-only, no capability, bounded', () => {
    const g = gateway();
    expect(g.user).toBe('65532:65532');
    expect(g.group_add).toEqual(['64990']);
    expect(g.read_only).toBe(true);
    expect(g.cap_drop).toEqual(['ALL']);
    expect(g.security_opt).toContain('no-new-privileges:true');
    expect(g.pids_limit).toBe(512);
    expect(g.mem_limit).toBe('512m');
  });

  test('joins the hola network only and publishes no port', () => {
    const g = gateway();
    const nets = Array.isArray(g.networks) ? g.networks : Object.keys((g.networks ?? {}) as object);
    // The `default` network of this file is named `hola`.
    expect(nets).toEqual(['default']);
    expect((composeDoc() as unknown as { networks: Record<string, { name?: string }> }).networks.default?.name).toBe('hola');
    expect(g.ports).toBeUndefined();
    expect(g.expose).toBeUndefined();
  });

  test('mounts exactly the three contract paths and nothing else', () => {
    expect(gateway().volumes).toEqual([
      `${MCP_VOLUMES.gateway}:/etc/agentgateway:ro`,
      `${MCP_VOLUMES.secrets}:/run/secrets/hola-mcp:ro`,
      `${MCP_VOLUMES.sockets}:/run/agentgateway`,
    ]);
  });

  test('has no Docker socket, no hola-data and no other MCP volume', () => {
    const mounted = (gateway().volumes ?? []).map((v) => v.split(':')[0]);
    expect(mounted).not.toContain('hola-data');
    expect(mounted).not.toContain(MCP_VOLUMES.adapter);
    expect(mounted).not.toContain(MCP_VOLUMES.usage);
    for (const v of gateway().volumes ?? []) expect(v).not.toMatch(/docker\.sock/);
    expect(JSON.stringify(gateway())).not.toMatch(/docker\.sock|HOLA_API_KEY/);
  });

  test('starts after mcp-init has finished', () => {
    expect(gateway().depends_on).toEqual({ 'mcp-init': { condition: 'service_completed_successfully' } });
  });

  test('carries no environment at all (no admin key, no credentials)', () => {
    expect(gateway().environment).toBeUndefined();
    expect(gateway().env_file).toBeUndefined();
  });
});
