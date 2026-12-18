/** Slice 04's wiring hook: the access and credential slots exist only when MCP is enabled. */
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { MockDockerService } from '../../services/core/docker';
import { RealMcpAccessService } from '../../services/core/mcp/access';
import { createMcpRuntime } from '../../services/core/mcp/runtime';
import { RealMcpUpstreamCredentials } from '../../services/core/mcp/upstream-credentials';

let dir: string | undefined;
afterEach(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
  dir = undefined;
});

describe('wireAccessParts', () => {
  test('MCP disabled (the default): both slots stay absent and are reported not-built', async () => {
    dir = await mkdtemp(join(tmpdir(), 'hola-mcp-wire-'));
    const rt = createMcpRuntime({ dataDir: dir, docker: new MockDockerService(), env: {} });
    expect(rt.access).toBeUndefined();
    expect(rt.credentials).toBeUndefined();
    expect(rt.status().access).toEqual({ built: false, reason: 'not-built' });
  });

  test('MCP enabled: the access service and the credential writer are built; status reports starting until start() runs', async () => {
    dir = await mkdtemp(join(tmpdir(), 'hola-mcp-wire-'));
    const rt = createMcpRuntime({ dataDir: dir, docker: new MockDockerService(), env: { HOLA_MCP_ENABLED: 'true', HOLA_AUTH_MODE: 'none' } });
    expect(rt.access).toBeInstanceOf(RealMcpAccessService);
    expect(rt.credentials).toBeInstanceOf(RealMcpUpstreamCredentials);
    expect(rt.status().access).toEqual({ built: true, status: { state: 'starting' } });
  });
});
