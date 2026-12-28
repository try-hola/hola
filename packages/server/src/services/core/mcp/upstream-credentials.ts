/**
 * Upstream credential files (spec 002 slice 04, FR-031, contracts/gateway-config.md
 * § Secret file layout): `secrets/<targetId>.token`, `0440 root:64990`, one per
 * bearer target, written atomically and only when the bytes change.
 *
 * The value is never returned, logged or stored anywhere else by this module.
 */

import {
  MCP_GATEWAY_GROUP_GID,
  type McpCredentialVerdict,
  type McpFileStore,
  type McpPaths,
  type McpUpstreamCredentialWriter,
} from './types';

const TARGET_ID = /^[a-z2-7]{10,12}$/;
const TOKEN_FILE = /^([a-z2-7]{10,12})\.token$/;

export class RealMcpUpstreamCredentials implements McpUpstreamCredentialWriter {
  constructor(
    private readonly files: McpFileStore,
    private readonly paths: McpPaths,
  ) {}

  async prepare(targetId: string, value: string | undefined): Promise<McpCredentialVerdict> {
    if (!TARGET_ID.test(targetId)) throw new Error('invalid target id');
    if (value === undefined || value.length === 0) return { ok: false, reason: 'credential-unavailable' };
    const path = `${this.paths.secretsDir}/${targetId}.token`;
    const existing = await this.files.read(path);
    if (existing === value) return { ok: true };
    await this.files.ensureGroupDir(this.paths.secretsDir, MCP_GATEWAY_GROUP_GID);
    await this.files.writeGroupFile(path, value, MCP_GATEWAY_GROUP_GID);
    return { ok: true };
  }

  async retain(targetIds: string[]): Promise<void> {
    const keep = new Set(targetIds);
    for (const name of await this.files.list(this.paths.secretsDir)) {
      const match = TOKEN_FILE.exec(name);
      if (match && !keep.has(match[1]!)) await this.files.remove(`${this.paths.secretsDir}/${name}`);
    }
  }
}

/** In-memory writer for tests: remembers verdict calls, never exposes a value. */
export class MockMcpUpstreamCredentials implements McpUpstreamCredentialWriter {
  readonly prepared = new Map<string, boolean>();
  async prepare(targetId: string, value: string | undefined): Promise<McpCredentialVerdict> {
    if (!TARGET_ID.test(targetId)) throw new Error('invalid target id');
    const ok = value !== undefined && value.length > 0;
    this.prepared.set(targetId, ok);
    return ok ? { ok: true } : { ok: false, reason: 'credential-unavailable' };
  }
  async retain(targetIds: string[]): Promise<void> {
    for (const id of [...this.prepared.keys()]) if (!targetIds.includes(id)) this.prepared.delete(id);
  }
}
