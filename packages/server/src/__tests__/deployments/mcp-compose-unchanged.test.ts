/**
 * Declaring, enabling or consenting to MCP never changes an app's materialized compose
 * (spec 002, slice 02, FR-004; D02-7: no alias, label, network or env is injected).
 */
import { describe, test, expect, afterEach } from 'bun:test';

import { makeMcpSystem, MCP_APPS, type McpSystem } from './mcp-fixture';

let systems: McpSystem[] = [];
afterEach(async () => {
  await Promise.all(systems.map((s) => s.cleanup()));
  systems = [];
});

async function runtimeCompose(app: string, opts: { provider?: boolean; consent?: boolean }): Promise<string> {
  const sys = await makeMcpSystem({ provider: opts.provider });
  systems.push(sys);
  const created = await sys.install(app, opts.consent ? { mcpConsents: ['notes'] } : {});
  if (opts.consent) await sys.deployments.addGrants(created.deploymentId, { mcpConsents: ['notes'] }).catch(() => undefined);
  const text = await sys.storage.readFileAsString(`deployments/${created.deploymentId}/runtime/docker-compose.yml`);
  // The deployment id and the release id are what differ between runs.
  return text.split(created.deploymentId).join('<id>').replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, '<release>');
}

describe('the materialized compose is identical', () => {
  test('with and without a declared mcp block', async () => {
    const withBlock = await runtimeCompose('mcp-app', {});
    // A twin whose catalog entry has no block at all.
    const original = MCP_APPS['mcp-app']!;
    const saved = { ...original };
    delete (original as { mcp?: unknown }).mcp;
    delete (original as { accepts?: unknown }).accepts;
    try {
      const without = await runtimeCompose('mcp-app', {});
      expect(without).toBe(withBlock);
    } finally {
      Object.assign(original, saved);
    }
  });

  test('with MCP disabled, enabled-without-provider and consented-with-provider', async () => {
    const off = await runtimeCompose('mcp-app', { provider: false });
    expect(await runtimeCompose('mcp-app', { provider: true })).toBe(off);
    expect(await runtimeCompose('mcp-app', { provider: false, consent: true })).toBe(off);
    expect(await runtimeCompose('mcp-app', { provider: true, consent: true })).toBe(off);
  });

  test('no gateway name, alias or label appears in it', async () => {
    const text = await runtimeCompose('mcp-app', { provider: true, consent: true });
    expect(text).not.toMatch(/hola-mcp|mcp-gateway|mcp-auth|sh\.hola\.mcp/i);
  });
});
