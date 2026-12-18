/**
 * The gateway's admin client (spec 002, slice 03, T140, FR-052): reads the reload state and the
 * `hola-mcp-g<gen>` marker over the admin unix socket. A timeout or a non-200 answer is a failure,
 * never a confirmation. The server here is a plain fixture on a unix socket, not the gateway.
 */
import { describe, test, expect, afterEach } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { McpGatewayAdminClient, mcpGenerationMarker } from '../../services/core/mcp/admin-client';

let dir: string;
let server: ReturnType<typeof Bun.serve> | undefined;
afterEach(() => {
  server?.stop(true);
  server = undefined;
  if (dir) rmSync(dir, { recursive: true, force: true });
});

function serve(handler: (req: Request) => Response | Promise<Response>) {
  dir = mkdtempSync(join(tmpdir(), 'mcp-admin-'));
  const socket = join(dir, 'admin.sock');
  server = Bun.serve({ unix: socket, fetch: handler });
  return socket;
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('McpGatewayAdminClient', () => {
  test('runtime() parses configReload.synchronized and lastError', async () => {
    const socket = serve((req) => (new URL(req.url).pathname === '/api/runtime' ? json({ configReload: { synchronized: true, lastError: null } }) : json({}, 404)));
    expect(await new McpGatewayAdminClient(socket).runtime()).toEqual({ synchronized: true, lastError: undefined });
  });

  test('runtime() reports a reload error text', async () => {
    const socket = serve(() => json({ configReload: { synchronized: false, lastError: 'invalid config' } }));
    expect(await new McpGatewayAdminClient(socket).runtime()).toEqual({ synchronized: false, lastError: 'invalid config' });
  });

  test('an unexpected shape is a failure, not a confirmation', async () => {
    const socket = serve(() => json({ something: 'else' }));
    await expect(new McpGatewayAdminClient(socket).runtime()).rejects.toThrow(/unexpected/);
  });

  test('a non-200 answer is a failure', async () => {
    const socket = serve(() => json({ configReload: { synchronized: true, lastError: null } }, 503));
    await expect(new McpGatewayAdminClient(socket).runtime()).rejects.toThrow(/503/);
  });

  test('a socket that does not exist is a failure', async () => {
    await expect(new McpGatewayAdminClient('/nonexistent/admin.sock').runtime()).rejects.toThrow();
  });

  test('a server that does not answer within the timeout is a failure', async () => {
    const socket = serve(async () => {
      await new Promise((r) => setTimeout(r, 400));
      return json({ configReload: { synchronized: true, lastError: null } });
    });
    await expect(new McpGatewayAdminClient(socket, 50).runtime()).rejects.toThrow();
  });

  test('hasMarker() finds the generation marker in the config dump, and only that generation', async () => {
    const socket = serve((req) => (new URL(req.url).pathname === '/config_dump' ? new Response('routes: [{"name":"hola-mcp-g7"},{"name":"hola-mcp-g70"}]') : json({}, 404)));
    const client = new McpGatewayAdminClient(socket);
    expect(await client.hasMarker(7)).toBe(true);
    expect(await client.hasMarker(70)).toBe(true);
    expect(await client.hasMarker(8)).toBe(false);
    expect(await client.hasMarker(0)).toBe(false);
  });

  test('a marker is matched as a whole token: g1 is not found inside g12', async () => {
    const socket = serve(() => new Response('{"name":"hola-mcp-g12"}'));
    expect(await new McpGatewayAdminClient(socket).hasMarker(1)).toBe(false);
  });

  test('hasMarker() on a non-200 config_dump is a failure, never true', async () => {
    const socket = serve(() => new Response('hola-mcp-g3', { status: 500 }));
    await expect(new McpGatewayAdminClient(socket).hasMarker(3)).rejects.toThrow(/500/);
  });

  test('the marker name is the route name the renderer emits', () => {
    expect(mcpGenerationMarker(12)).toBe('hola-mcp-g12');
  });
});
