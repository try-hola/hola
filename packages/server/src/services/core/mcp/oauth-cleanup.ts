/**
 * The Authentik cleanup queue of the MCP access service (FR-057, hola#747):
 * `config/mcp/oauth-cleanup.json`, `0600`, written temp + rename.
 *
 * A removed OAuth binding is followed by Authentik work — leave the
 * `hola-mcp-users` group, delete the user's MCP access and refresh tokens — that
 * may fail and is then retried. The queue of that work is persisted, so a
 * restart (for example right after a restore quarantine dropped every binding)
 * still finishes it instead of leaving memberships and tokens behind.
 *
 * The queue is an INTENT log: an entry is written before the binding it follows
 * is removed, and the access service drops, without touching Authentik, any entry
 * whose user is still (or again) bound. So a crash between the two writes never
 * removes a bound user from the group.
 *
 * Losing the file only loses retries, never access control (the projection
 * already denies), so an unreadable or unparseable file is logged and read as
 * empty; the next write replaces it. A failed write keeps the queue in memory.
 */

import { getLogger } from '../../../lib/logger';
import type { McpFileStore } from './types';

export interface McpOAuthCleanupEntry {
  /** Lowercase Authentik user UUID. */
  userUuid: string;
  /** Leave the MCP access group as well as deleting the tokens. */
  removeGroup: boolean;
  /** When the first still-pending cleanup for the user was queued. */
  queuedAt: string;
}

export interface McpOAuthCleanupFileV1 {
  version: 1;
  users: McpOAuthCleanupEntry[];
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;

const asError = (error: unknown): Error => (error instanceof Error ? error : new Error(String(error)));

/** Exhaustive parse: unknown keys, malformed entries and duplicates are refused. */
export function parseOAuthCleanupFile(source: string): McpOAuthCleanupFileV1 {
  const raw: unknown = JSON.parse(source);
  const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
  if (!isObj(raw)) throw new Error('cleanup queue must be an object');
  for (const k of Object.keys(raw))
    if (k !== 'version' && k !== 'users') throw new Error(`cleanup queue has an unknown key: ${k}`);
  if (raw.version !== 1) throw new Error('cleanup queue version must be 1');
  if (!Array.isArray(raw.users)) throw new Error('cleanup queue users must be an array');
  const seen = new Set<string>();
  const users = raw.users.map((u, i): McpOAuthCleanupEntry => {
    if (!isObj(u)) throw new Error(`users[${i}] must be an object`);
    for (const k of Object.keys(u))
      if (k !== 'userUuid' && k !== 'removeGroup' && k !== 'queuedAt')
        throw new Error(`users[${i}] has an unknown key: ${k}`);
    if (typeof u.userUuid !== 'string' || !UUID.test(u.userUuid))
      throw new Error(`users[${i}].userUuid must be a lowercase UUID`);
    if (typeof u.removeGroup !== 'boolean') throw new Error(`users[${i}].removeGroup must be a boolean`);
    if (typeof u.queuedAt !== 'string' || !TIMESTAMP.test(u.queuedAt))
      throw new Error(`users[${i}].queuedAt must be an RFC 3339 UTC timestamp`);
    if (seen.has(u.userUuid)) throw new Error(`duplicate user: ${u.userUuid}`);
    seen.add(u.userUuid);
    return { userUuid: u.userUuid, removeGroup: u.removeGroup, queuedAt: u.queuedAt };
  });
  return { version: 1, users };
}

/** Canonical bytes: users sorted by UUID, keys in a fixed order. */
export function serializeOAuthCleanupFile(users: Iterable<McpOAuthCleanupEntry>): string {
  const sorted = [...users].sort((a, b) => (a.userUuid < b.userUuid ? -1 : a.userUuid > b.userUuid ? 1 : 0));
  const file: McpOAuthCleanupFileV1 = {
    version: 1,
    users: sorted.map((u) => ({ userUuid: u.userUuid, removeGroup: u.removeGroup, queuedAt: u.queuedAt })),
  };
  return `${JSON.stringify(file, null, 2)}\n`;
}

/** The persisted queue; callers serialize access (the access service runs it inside its own lock). */
export class McpOAuthCleanupQueue {
  private readonly entries = new Map<string, McpOAuthCleanupEntry>();

  constructor(
    private readonly files: McpFileStore,
    private readonly path: string,
  ) {}

  /** Read the file once at start-up; entries already queued in memory are kept. */
  async load(): Promise<void> {
    let text: string | undefined;
    try {
      text = await this.files.read(this.path);
    } catch (error) {
      this.log.error(
        'The MCP OAuth cleanup queue could not be read; pending Authentik cleanups are not retried',
        asError(error),
      );
      return;
    }
    if (text === undefined) return;
    try {
      for (const u of parseOAuthCleanupFile(text).users)
        if (!this.entries.has(u.userUuid)) this.entries.set(u.userUuid, u);
    } catch (error) {
      this.log.error('The MCP OAuth cleanup queue is unparseable; it is replaced at the next change', asError(error));
    }
  }

  private get log() {
    return getLogger().child({ service: 'mcp-oauth-cleanup' });
  }

  list(): McpOAuthCleanupEntry[] {
    return [...this.entries.values()].map((e) => ({ ...e }));
  }

  has(userUuid: string): boolean {
    return this.entries.has(userUuid.toLowerCase());
  }

  /** Queue cleanups (one write). A user already queued keeps `queuedAt`; `removeGroup` only widens. */
  async add(userUuids: readonly string[], removeGroup: boolean, at: string): Promise<void> {
    let changed = false;
    for (const raw of userUuids) {
      const userUuid = raw.toLowerCase();
      const prior = this.entries.get(userUuid);
      if (prior && (prior.removeGroup || !removeGroup)) continue;
      this.entries.set(userUuid, {
        userUuid,
        removeGroup: removeGroup || (prior?.removeGroup ?? false),
        queuedAt: prior?.queuedAt ?? at,
      });
      changed = true;
    }
    if (changed) await this.persist();
  }

  /** Drop users whose cleanup is done or no longer wanted (one write). */
  async remove(userUuids: readonly string[]): Promise<void> {
    let changed = false;
    for (const u of userUuids) changed = this.entries.delete(u.toLowerCase()) || changed;
    if (changed) await this.persist();
  }

  /** Never throws: the queue stays in memory and the next change rewrites the file. */
  private async persist(): Promise<void> {
    try {
      await this.files.writePrivateFile(this.path, serializeOAuthCleanupFile(this.entries.values()));
    } catch (error) {
      this.log.warn('The MCP OAuth cleanup queue could not be written; it is kept in memory', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
}
