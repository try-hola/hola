/**
 * The `mcp-auth` service of the platform compose stack (spec 002 slice 04,
 * contracts/auth-adapter-extauthz.md § Deployment): the auth adapter's posture.
 */
import { describe, expect, test } from 'bun:test';

import { MCP_ADAPTER_GROUP_GID, MCP_ADAPTER_GID, MCP_ADAPTER_PORT, MCP_ADAPTER_UID, MCP_VOLUMES, resolveMcpAuthContainer } from '../../services/core/mcp/types';
import { composeDoc } from './compose-helpers';

type Svc = Record<string, unknown> & {
  image?: string;
  command?: string[] | string;
  user?: string;
  group_add?: Array<string | number>;
  read_only?: boolean;
  tmpfs?: string[];
  cap_drop?: string[];
  cap_add?: string[];
  security_opt?: string[];
  networks?: string[] | Record<string, unknown>;
  volumes?: string[];
  profiles?: string[];
  container_name?: string;
  healthcheck?: { test?: string[] | string };
  environment?: unknown;
};
const svc = (): Svc => composeDoc().services['mcp-auth'] as Svc;

describe('compose: mcp-auth (the auth adapter)', () => {
  test('is in the mcp profile, named hola-mcp-auth, and matches the default container-name resolver', () => {
    expect(svc().profiles).toEqual(['mcp']);
    expect(svc().container_name).toBe('hola-mcp-auth');
    expect(resolveMcpAuthContainer(undefined)).toBe(svc().container_name!);
  });

  test("runs the Hola server's own image (pinned with it) with `bun src/mcp-auth/main.ts`", () => {
    expect(svc().image).toBe(composeDoc().services.server!.image!);
    expect(svc().command).toEqual(['bun', 'src/mcp-auth/main.ts']);
  });

  test('runs as uid:gid 65533:65533 with the adapter group 64991 as a supplementary group', () => {
    expect(svc().user).toBe(`${MCP_ADAPTER_UID}:${MCP_ADAPTER_GID}`);
    expect(svc().user).toBe('65533:65533');
    expect((svc().group_add ?? []).map(String)).toEqual([String(MCP_ADAPTER_GROUP_GID)]);
    expect(MCP_ADAPTER_GROUP_GID).toBe(64991);
  });

  test('is hardened: read-only root, tmpfs /tmp, cap_drop ALL, no-new-privileges, nothing added back', () => {
    const s = svc();
    expect(s.read_only).toBe(true);
    expect(s.tmpfs).toEqual(['/tmp']);
    expect(s.cap_drop).toEqual(['ALL']);
    expect(s.cap_add).toBeUndefined();
    expect(s.security_opt).toContain('no-new-privileges:true');
    expect(s.privileged).toBeUndefined();
  });

  test('is on the platform network only: no app network, no published port, no host network', () => {
    const s = svc();
    expect(s.ports).toBeUndefined();
    expect(s.expose === undefined || JSON.stringify(s.expose) === JSON.stringify([String(MCP_ADAPTER_PORT)])).toBe(true);
    expect(s.network_mode).toBeUndefined();
    const nets = Array.isArray(s.networks) ? s.networks : s.networks ? Object.keys(s.networks) : ['default'];
    expect(nets).toEqual(['default']);
  });

  test('mounts only its two volumes: the store read-only and its own usage volume read-write; never hola-data, never the Docker socket', () => {
    const mounts = svc().volumes as string[];
    expect([...mounts].sort()).toEqual([`${MCP_VOLUMES.adapter}:/etc/hola-mcp-auth:ro`, `${MCP_VOLUMES.usage}:/var/lib/hola-mcp-auth`].sort());
    expect(JSON.stringify(mounts)).not.toMatch(/docker\.sock|hola-data|hola-mcp-secrets|hola-mcp-gateway|hola-mcp-sockets/);
  });

  test('answers /healthz on its port', () => {
    const test = svc().healthcheck?.test;
    const text = Array.isArray(test) ? test.join(' ') : String(test);
    expect(text).toContain('/healthz');
    expect(text).toContain(String(MCP_ADAPTER_PORT));
  });

  test('carries no secret in its environment and does not inherit the server environment', () => {
    const env = JSON.stringify(svc().environment ?? {});
    expect(env).not.toMatch(/SECRET|TOKEN|PASSWORD|API_KEY|HOLA_DATA_DIR|DOCKER_HOST/);
    expect(svc().env_file).toBeUndefined();
  });

  test('does not depend on the server starting first (it must answer 503 on its own while Hola is down)', () => {
    const deps = svc().depends_on;
    expect(JSON.stringify(deps ?? {})).not.toContain('server');
  });

  test('shares no volume with the gateway: its group is not the gateway group', () => {
    expect(MCP_ADAPTER_GROUP_GID).not.toBe(64990);
    expect(JSON.stringify(svc().group_add)).not.toContain('64990');
  });
});
