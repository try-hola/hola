/** Slice 04's part of the runtime: the access and credential slots are always built; only an enabled platform starts them. */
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

describe('buildAccessParts', () => {
  test('MCP disabled (the default): both slots are built, boot never starts them, and no access file is written', async () => {
    dir = await mkdtemp(join(tmpdir(), 'hola-mcp-wire-'));
    const rt = createMcpRuntime({ dataDir: dir, docker: new MockDockerService(), env: {} });
    expect(rt.access).toBeInstanceOf(RealMcpAccessService);
    expect(rt.credentials).toBeInstanceOf(RealMcpUpstreamCredentials);
    await rt.start();
    expect(rt.status().access).toEqual({ state: 'starting' });
    expect(await rt.files.read(rt.paths.access)).toBeUndefined();
    expect(await rt.files.read(rt.paths.adapterStore)).toBeUndefined();
  });

  test('MCP enabled: the access service and the credential writer are built; status reports starting until start() runs', async () => {
    dir = await mkdtemp(join(tmpdir(), 'hola-mcp-wire-'));
    const rt = createMcpRuntime({ dataDir: dir, docker: new MockDockerService(), env: { HOLA_MCP_ENABLED: 'true', HOLA_AUTH_MODE: 'none' } });
    expect(rt.access).toBeInstanceOf(RealMcpAccessService);
    expect(rt.credentials).toBeInstanceOf(RealMcpUpstreamCredentials);
    expect(rt.status().access).toEqual({ state: 'starting' });
  });
});
