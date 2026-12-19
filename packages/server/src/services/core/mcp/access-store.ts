/**
 * The canonical MCP access store (spec 002 slice 04, contracts/mcp-access-service.md
 * § Canonical store): `config/mcp/access.json`, `0600`, written temp + rename.
 *
 * Unlike the bookkeeping stores that read an unreadable file as empty, this one
 * FAILS CLOSED: an unreadable or unparseable file makes the store `unavailable`,
 * every mutation throws `MCP_ACCESS_STORE_UNAVAILABLE`, and nothing is projected
 * from it. An empty list would read as "nobody holds access" and the next write
 * would destroy the file it could not read.
 *
 * Nothing here logs a verifier.
 */

import { randomBytes } from 'node:crypto';

import type { McpProfileGrant, McpToolScope } from '@hola/shared';

import { getLogger } from '../../../lib/logger';
import type { ApiError } from '../../../middleware/error-mapping';
import {
  MCP_PROFILE_ID,
  MCP_RESERVED_PROFILE_NONE,
  MCP_TOKEN_ID,
  MCP_TOOL_NAME,
  type McpFileStore,
  type Sha256Ref,
} from './types';

// ---------------------------------------------------------------------------
// Records (contracts/mcp-access-service.md)
// ---------------------------------------------------------------------------

export type McpRevokedReason = 'operator' | 'rotated' | 'profile-deleted' | 'restore';

export interface McpProfileRecord {
  /** `MCP_PROFILE_ID`; immutable. */
  id: string;
  /** Display, at most 64 characters. */
  name: string;
  grants: McpProfileGrant[];
  createdAt: string;
  createdBy?: string;
  updatedAt: string;
}

export interface McpBindingRecord {
  /** sha256(user UUID): what the adapter matches. */
  subject: Sha256Ref;
  /** Kept to manage group membership and FR-057 deletion. */
  userUuid: string;
  /** Display only. */
  username?: string;
  profile: string;
  boundAt: string;
  boundBy?: string;
}

export interface McpTokenRecord {
  id: string;
  verifier: Sha256Ref;
  profile: string;
  name: string;
  createdAt: string;
  createdBy?: string;
  expiresAt: string;
  revokedAt?: string;
  revokedReason?: McpRevokedReason;
  lastUsedAt?: string;
}

export interface McpAccessFileV1 {
  version: 1;
  /** 32 lowercase hex characters; minted when the file is created and re-minted by a quarantine. */
  epoch: string;
  /** Monotonic, bumped by every write. */
  revision: number;
  profiles: McpProfileRecord[];
  /** OAuth subject → profile, at most one per subject. */
  bindings: McpBindingRecord[];
  tokens: McpTokenRecord[];
}

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

/** A coded, HTTP-mappable failure of the access service. */
export class McpAccessError extends Error implements ApiError {
  /** What the operator can do next; a fixed string, never built from upstream text. */
  readonly action?: string;
  /** A closed code (an adapter reason, a provider reason, a settings problem). */
  readonly reason?: string;

  constructor(
    readonly code: string,
    message: string,
    readonly status: number = 400,
    readonly details?: unknown,
    extra?: { action?: string; reason?: string },
  ) {
    super(message);
    this.name = 'McpAccessError';
    if (extra?.action) this.action = extra.action;
    if (extra?.reason) this.reason = extra.reason;
  }
}

const STORE_ACTION = 'Check that the MCP data directory is readable and writable by the server (see `hola doctor`), then retry';

export const accessUnavailable = (): McpAccessError =>
  new McpAccessError('MCP_ACCESS_STORE_UNAVAILABLE', 'The MCP access store cannot be read; no access change is possible until it is repaired.', 503, undefined, { action: STORE_ACTION });

/** A write that failed: the change was not made, and the file system's own error text stays in the server log. */
const writeFailed = (): McpAccessError =>
  new McpAccessError('MCP_ACCESS_STORE_UNAVAILABLE', 'The MCP access store could not be written; the change was not made.', 503, undefined, { action: STORE_ACTION, reason: 'access-store-write-failed' });

class McpAccessParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'McpAccessParseError';
  }
}

// ---------------------------------------------------------------------------
// Parsing and canonical serialization
// ---------------------------------------------------------------------------

const SHA256_REF = /^sha256:[0-9a-f]{64}$/;
const EPOCH = /^[0-9a-f]{32}$/;
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;
const TARGET_ID = /^[a-z2-7]{10,12}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const REASONS: readonly McpRevokedReason[] = ['operator', 'rotated', 'profile-deleted', 'restore'];
const NAME_MAX = 64;

type Obj = Record<string, unknown>;

function fail(message: string): never {
  throw new McpAccessParseError(message);
}

function object(value: unknown, what: string, keys: readonly string[], optional: readonly string[] = []): Obj {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) fail(`${what} must be an object`);
  const o = value as Obj;
  for (const k of Object.keys(o)) if (!keys.includes(k) && !optional.includes(k)) fail(`${what} has an unknown key: ${k}`);
  for (const k of keys) if (!(k in o)) fail(`${what} is missing: ${k}`);
  return o;
}

function array(value: unknown, what: string): unknown[] {
  if (!Array.isArray(value)) fail(`${what} must be an array`);
  return value;
}

function text(value: unknown, what: string, max = 256): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > max) fail(`${what} must be a non-empty string of at most ${max} characters`);
  return value;
}

function stamp(value: unknown, what: string): string {
  if (typeof value !== 'string' || !TIMESTAMP.test(value) || Number.isNaN(Date.parse(value))) fail(`${what} must be an RFC 3339 UTC timestamp`);
  return value;
}

function sha(value: unknown, what: string): Sha256Ref {
  if (typeof value !== 'string' || !SHA256_REF.test(value)) fail(`${what} must be sha256:<64 lowercase hex>`);
  return value as Sha256Ref;
}

/** Profile ids: the grammar, minus the reserved ones. */
export function isUsableProfileId(id: string): boolean {
  return MCP_PROFILE_ID.test(id) && id !== MCP_RESERVED_PROFILE_NONE && !id.startsWith('hola-');
}

function profileId(value: unknown, what: string): string {
  if (typeof value !== 'string' || !isUsableProfileId(value)) fail(`${what} must be a usable profile id`);
  return value;
}

const byId = <T>(key: (t: T) => string) => (a: T, b: T): number => {
  const x = key(a);
  const y = key(b);
  return x < y ? -1 : x > y ? 1 : 0;
};

function unique<T>(items: T[], key: (t: T) => string, what: string): void {
  const seen = new Set<string>();
  for (const item of items) {
    const k = key(item);
    if (seen.has(k)) fail(`duplicate ${what}: ${k}`);
    seen.add(k);
  }
}

function toolScope(value: unknown, what: string): McpToolScope {
  const kind = (value as Obj | null)?.kind;
  if (kind === 'all') {
    const o = object(value, what, ['kind', 'acknowledgedAt'], ['acknowledgedBy']);
    return { kind: 'all', acknowledgedAt: stamp(o.acknowledgedAt, `${what}.acknowledgedAt`), ...(o.acknowledgedBy !== undefined ? { acknowledgedBy: text(o.acknowledgedBy, `${what}.acknowledgedBy`) } : {}) };
  }
  if (kind === 'tools') {
    const o = object(value, what, ['kind', 'names']);
    const names = array(o.names, `${what}.names`).map((n, i) => {
      if (typeof n !== 'string' || !MCP_TOOL_NAME.test(n)) fail(`${what}.names[${i}] is not a valid tool name`);
      return n;
    });
    unique(names, (n) => n, 'tool name');
    return { kind: 'tools', names };
  }
  return fail(`${what} has an unknown scope kind`);
}

function grant(value: unknown, what: string): McpProfileGrant {
  const o = object(value, what, ['deploymentId', 'endpointId', 'targetId', 'tools']);
  const targetId = o.targetId;
  if (typeof targetId !== 'string' || !TARGET_ID.test(targetId)) fail(`${what}.targetId is malformed`);
  return { deploymentId: text(o.deploymentId, `${what}.deploymentId`, 128), endpointId: text(o.endpointId, `${what}.endpointId`, 128), targetId, tools: toolScope(o.tools, `${what}.tools`) };
}

function validate(raw: unknown): McpAccessFileV1 {
  const o = object(raw, 'access', ['version', 'epoch', 'revision', 'profiles', 'bindings', 'tokens']);
  if (o.version !== 1) fail('access version must be 1');
  if (typeof o.epoch !== 'string' || !EPOCH.test(o.epoch)) fail('access epoch must be 32 lowercase hex characters');
  if (typeof o.revision !== 'number' || !Number.isInteger(o.revision) || o.revision < 0) fail('access revision must be a non-negative integer');

  const profiles: McpProfileRecord[] = array(o.profiles, 'profiles').map((p, i) => {
    const e = object(p, `profiles[${i}]`, ['id', 'name', 'grants', 'createdAt', 'updatedAt'], ['createdBy']);
    const grants = array(e.grants, `profiles[${i}].grants`).map((g, j) => grant(g, `profiles[${i}].grants[${j}]`));
    unique(grants, (g) => `${g.deploymentId}/${g.endpointId}/${g.targetId}`, 'grant');
    return {
      id: profileId(e.id, `profiles[${i}].id`),
      name: text(e.name, `profiles[${i}].name`, NAME_MAX),
      grants,
      createdAt: stamp(e.createdAt, `profiles[${i}].createdAt`),
      ...(e.createdBy !== undefined ? { createdBy: text(e.createdBy, `profiles[${i}].createdBy`) } : {}),
      updatedAt: stamp(e.updatedAt, `profiles[${i}].updatedAt`),
    };
  });
  unique(profiles, (p) => p.id, 'profile');
  const known = new Set(profiles.map((p) => p.id));

  const bindings: McpBindingRecord[] = array(o.bindings, 'bindings').map((b, i) => {
    const e = object(b, `bindings[${i}]`, ['subject', 'userUuid', 'profile', 'boundAt'], ['username', 'boundBy']);
    if (typeof e.userUuid !== 'string' || !UUID.test(e.userUuid)) fail(`bindings[${i}].userUuid must be a UUID`);
    const profile = profileId(e.profile, `bindings[${i}].profile`);
    if (!known.has(profile)) fail(`bindings[${i}] names a profile that does not exist`);
    return {
      subject: sha(e.subject, `bindings[${i}].subject`),
      userUuid: e.userUuid,
      ...(e.username !== undefined ? { username: text(e.username, `bindings[${i}].username`) } : {}),
      profile,
      boundAt: stamp(e.boundAt, `bindings[${i}].boundAt`),
      ...(e.boundBy !== undefined ? { boundBy: text(e.boundBy, `bindings[${i}].boundBy`) } : {}),
    };
  });
  unique(bindings, (b) => b.subject, 'subject binding');
  unique(bindings, (b) => b.userUuid.toLowerCase(), 'user binding');

  const tokens: McpTokenRecord[] = array(o.tokens, 'tokens').map((t, i) => {
    const e = object(t, `tokens[${i}]`, ['id', 'verifier', 'profile', 'name', 'createdAt', 'expiresAt'], ['createdBy', 'revokedAt', 'revokedReason', 'lastUsedAt']);
    if (typeof e.id !== 'string' || !MCP_TOKEN_ID.test(e.id)) fail(`tokens[${i}].id is malformed`);
    if ((e.revokedAt === undefined) !== (e.revokedReason === undefined)) fail(`tokens[${i}] revokedAt and revokedReason go together`);
    if (e.revokedReason !== undefined && !REASONS.includes(e.revokedReason as McpRevokedReason)) fail(`tokens[${i}].revokedReason is unknown`);
    const profile = profileId(e.profile, `tokens[${i}].profile`);
    // A live token must name a profile that exists; a revoked one keeps its history after the profile is deleted.
    if (e.revokedAt === undefined && !known.has(profile)) fail(`tokens[${i}] names a profile that does not exist`);
    return {
      id: e.id,
      verifier: sha(e.verifier, `tokens[${i}].verifier`),
      profile,
      name: text(e.name, `tokens[${i}].name`, NAME_MAX),
      createdAt: stamp(e.createdAt, `tokens[${i}].createdAt`),
      ...(e.createdBy !== undefined ? { createdBy: text(e.createdBy, `tokens[${i}].createdBy`) } : {}),
      expiresAt: stamp(e.expiresAt, `tokens[${i}].expiresAt`),
      ...(e.revokedAt !== undefined ? { revokedAt: stamp(e.revokedAt, `tokens[${i}].revokedAt`), revokedReason: e.revokedReason as McpRevokedReason } : {}),
      ...(e.lastUsedAt !== undefined ? { lastUsedAt: stamp(e.lastUsedAt, `tokens[${i}].lastUsedAt`) } : {}),
    };
  });
  unique(tokens, (t) => t.id, 'token id');

  return { version: 1, epoch: o.epoch, revision: o.revision, profiles, bindings, tokens };
}

function canonicalScope(s: McpToolScope): McpToolScope {
  return s.kind === 'all'
    ? { kind: 'all', acknowledgedAt: s.acknowledgedAt, ...(s.acknowledgedBy !== undefined ? { acknowledgedBy: s.acknowledgedBy } : {}) }
    : { kind: 'tools', names: [...s.names].sort() };
}

/** Canonical bytes: keys in contract order, collections sorted, `JSON.stringify(v, null, 2)` + a newline. Validates first. */
export function serializeAccessFile(file: McpAccessFileV1): string {
  const v = validate(file);
  const canonical: McpAccessFileV1 = {
    version: 1,
    epoch: v.epoch,
    revision: v.revision,
    profiles: [...v.profiles].sort(byId((p) => p.id)).map((p) => ({
      id: p.id,
      name: p.name,
      grants: [...p.grants]
        .sort(byId((g) => `${g.deploymentId}/${g.endpointId}/${g.targetId}`))
        .map((g) => ({ deploymentId: g.deploymentId, endpointId: g.endpointId, targetId: g.targetId, tools: canonicalScope(g.tools) })),
      createdAt: p.createdAt,
      ...(p.createdBy !== undefined ? { createdBy: p.createdBy } : {}),
      updatedAt: p.updatedAt,
    })),
    bindings: [...v.bindings].sort(byId((b) => b.subject)).map((b) => ({
      subject: b.subject,
      userUuid: b.userUuid,
      ...(b.username !== undefined ? { username: b.username } : {}),
      profile: b.profile,
      boundAt: b.boundAt,
      ...(b.boundBy !== undefined ? { boundBy: b.boundBy } : {}),
    })),
    tokens: [...v.tokens].sort(byId((t) => t.id)).map((t) => ({
      id: t.id,
      verifier: t.verifier,
      profile: t.profile,
      name: t.name,
      createdAt: t.createdAt,
      ...(t.createdBy !== undefined ? { createdBy: t.createdBy } : {}),
      expiresAt: t.expiresAt,
      ...(t.revokedAt !== undefined ? { revokedAt: t.revokedAt, revokedReason: t.revokedReason } : {}),
      ...(t.lastUsedAt !== undefined ? { lastUsedAt: t.lastUsedAt } : {}),
    })),
  };
  return `${JSON.stringify(canonical, null, 2)}\n`;
}

export function parseAccessFile(source: string): McpAccessFileV1 {
  let raw: unknown;
  try {
    raw = JSON.parse(source);
  } catch {
    return fail('access is not valid JSON');
  }
  return validate(raw);
}

/** 32 lowercase hex characters from the CSPRNG. */
export function newEpoch(): string {
  return randomBytes(16).toString('hex');
}

// ---------------------------------------------------------------------------
// The store
// ---------------------------------------------------------------------------

export type McpAccessStoreState =
  | { kind: 'ready'; file: McpAccessFileV1 }
  | { kind: 'unavailable'; reason: 'read-failed' | 'unparseable' | 'write-failed' };

/** Opens, holds and rewrites `access.json`; one write at a time, fail closed. */
export class McpAccessStore {
  private current_: McpAccessStoreState = { kind: 'unavailable', reason: 'read-failed' };
  private tail: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly files: McpFileStore,
    private readonly path: string,
  ) {}

  /** Read the file (creating it when absent). May be called again to recover from `unavailable`. */
  async open(): Promise<{ created: boolean }> {
    let content: string | undefined;
    try {
      content = await this.files.read(this.path);
    } catch {
      this.current_ = { kind: 'unavailable', reason: 'read-failed' };
      return { created: false };
    }
    if (content === undefined) {
      const fresh: McpAccessFileV1 = { version: 1, epoch: newEpoch(), revision: 0, profiles: [], bindings: [], tokens: [] };
      try {
        await this.files.writePrivateFile(this.path, serializeAccessFile(fresh));
      } catch {
        this.current_ = { kind: 'unavailable', reason: 'write-failed' };
        return { created: false };
      }
      this.current_ = { kind: 'ready', file: fresh };
      return { created: true };
    }
    try {
      this.current_ = { kind: 'ready', file: parseAccessFile(content) };
    } catch {
      this.current_ = { kind: 'unavailable', reason: 'unparseable' };
    }
    return { created: false };
  }

  state(): McpAccessStoreState {
    return this.current_;
  }

  /** A copy of the file; throws `MCP_ACCESS_STORE_UNAVAILABLE` when the store is not ready. */
  current(): McpAccessFileV1 {
    if (this.current_.kind !== 'ready') throw accessUnavailable();
    return structuredClone(this.current_.file);
  }

  /**
   * Apply `fn` to a draft copy, bump `revision`, write, then commit. A throw from `fn` or from the
   * write leaves memory and disk as they were. Serialized with every other mutation.
   */
  mutate<T>(fn: (draft: McpAccessFileV1) => T): Promise<T> {
    const run = async (): Promise<T> => {
      if (this.current_.kind !== 'ready') throw accessUnavailable();
      const draft = structuredClone(this.current_.file);
      const result = fn(draft);
      draft.revision += 1;
      try {
        await this.files.writePrivateFile(this.path, serializeAccessFile(draft));
      } catch (error) {
        getLogger().child({ service: 'mcp-access-store' }).warn('The MCP access store could not be written', { error: error instanceof Error ? error.message : String(error) });
        throw writeFailed();
      }
      this.current_ = { kind: 'ready', file: draft };
      return result;
    };
    const next = this.tail.then(run, run);
    this.tail = next.catch(() => undefined);
    return next;
  }
}
