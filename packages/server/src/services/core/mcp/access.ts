/**
 * The MCP access service (spec 002 slice 04, contracts/mcp-access-service.md):
 * profiles, grants, bindings and Hola-issued tokens, kept in `access.json`
 * and PROJECTED into the adapter's `store.json`.
 *
 * Every mutation is: `access.json` write → projection (`setAccess`, with the
 * canonical `source`) → `requestApply('access')`, serialized, and each ends in
 * one audit event. Revocation never waits on the gateway: the adapter decides
 * every request from its own store, so the projection alone takes effect.
 *
 * Nothing here logs a token, a verifier or a secret.
 */

import { createHash, randomBytes } from 'node:crypto';

import type {
  McpProfile,
  McpProfileGrant,
  McpSubjectBinding,
  McpTokenCreated,
  McpTokenMetadata,
  McpToolScope,
} from '@hola/shared';

import { NotFoundError } from '../../../middleware/error-mapping';
import { createLogger } from '../../../lib/logger';
import type { DeploymentService } from '../deployment';
import type { DockerService } from '../docker';
import type { ServiceHealth } from '../types';
import {
  McpAccessError,
  McpAccessStore,
  isUsableProfileId,
  newEpoch,
  type McpAccessFileV1,
  type McpProfileRecord,
  type McpRevokedReason,
  type McpTokenRecord,
} from './access-store';
import { parseAdapterConfig, parseAdapterUsage, serializeAdapterConfig } from './adapter-codec';
import { McpOAuthCleanupQueue } from './oauth-cleanup';
import { readPlatformAddress } from './platform-address';
import {
  MCP_ADAPTER_GROUP_GID,
  MCP_PLATFORM_NETWORK,
  MCP_PLATFORM_PROJECT,
  MCP_TOOL_NAME,
  type McpAccessControl,
  type McpAccessStatus,
  type McpAdapterConfigV1,
  type McpAdapterStoreV1,
  type McpApplyTrigger,
  type McpFileStore,
  type McpOAuthProvisioner,
  type McpPaths,
  type McpRenderProfile,
  type McpAdapterStoreWriter,
  type Sha256Ref,
} from './types';

/** Fixed loopback callbacks of the documented clients (strict matching, no regex; research Decision 9). */
export const MCP_OAUTH_REDIRECT_URIS: readonly string[] = [
  'http://127.0.0.1:33418/callback',
  'http://localhost:33418/callback',
];

export const MCP_TOKEN_DEFAULT_DAYS = 90;
export const MCP_TOKEN_MAX_DAYS = 365;
/** A generous cap that keeps `access.json` and the projection small. */
export const MCP_LIVE_TOKEN_LIMIT = 500;
const NAME_MAX = 64;
const TOKEN_ID_ALPHABET = 'abcdefghijklmnopqrstuvwxyz234567';
const DAY_MS = 86_400_000;
const AUTHENTIK_PORT = 9000;
const USAGE_FOLD_MS = 60_000;

/** One audit record per mutation; never carries a token, a verifier or a secret. */
export interface McpAccessAuditEvent {
  action:
    | 'profile.create'
    | 'profile.rename'
    | 'profile.grants'
    | 'profile.delete'
    | 'binding.create'
    | 'binding.delete'
    | 'token.create'
    | 'token.rotate'
    | 'token.revoke'
    | 'restore.quarantine';
  by?: string;
  target: string;
}

export interface McpAccessDeps {
  files: McpFileStore;
  paths: McpPaths;
  adapterStore: McpAdapterStoreWriter;
  docker: Pick<DockerService, 'networkEndpoints'>;
  env?: NodeJS.ProcessEnv;
  /** Late-bound: the deployment service is built from the runtime. */
  deployments: () => DeploymentService | undefined;
  /** Late-bound: slice 03's gateway control. Absent → nothing to ask. */
  apply: () => McpApplyTrigger | undefined;
  audit?: (event: McpAccessAuditEvent) => void;
  /** Slice 05 (D05-3): turn the operator switch off after a restore quarantine. Must not throw. */
  onQuarantine?: () => Promise<void>;
  now?: () => Date;
  /** Folding interval; tests pass 0 to disable the timer. */
  timerMs?: number;
}

const iso = (d: Date): string => d.toISOString().replace(/\.\d{3}Z$/, 'Z');
const sha = (text: string): Sha256Ref => `sha256:${createHash('sha256').update(text).digest('hex')}`;

function newTokenId(): string {
  const bytes = randomBytes(12);
  let out = '';
  for (const b of bytes) out += TOKEN_ID_ALPHABET[b % 32];
  return out;
}

function validName(name: unknown, what: string): string {
  if (typeof name !== 'string' || name.trim().length === 0 || name.length > NAME_MAX) {
    throw new McpAccessError('VALIDATION_ERROR', `${what} must be 1 to ${NAME_MAX} characters`, 400);
  }
  return name;
}

function requireUsableProfileId(id: unknown): void {
  if (typeof id === 'string' && isUsableProfileId(id)) return;
  const reserved = id === 'none' || String(id).startsWith('hola-');
  throw new McpAccessError(
    reserved ? 'MCP_PROFILE_RESERVED' : 'VALIDATION_ERROR',
    reserved
      ? 'That profile id is reserved.'
      : 'The profile id must start with a letter and use lowercase letters, digits and hyphens (at most 32 characters).',
    400,
  );
}

function requireUuid(userUuid: string): void {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(userUuid))
    throw new McpAccessError('VALIDATION_ERROR', 'userUuid must be a UUID.', 400);
}

function requireTokenDays(days: number): void {
  if (!Number.isInteger(days) || days < 1 || days > MCP_TOKEN_MAX_DAYS)
    throw new McpAccessError(
      'VALIDATION_ERROR',
      `expiresInDays must be a whole number from 1 to ${MCP_TOKEN_MAX_DAYS}.`,
      400,
    );
}

function requireAllToolsAcknowledged(scope: { acknowledgedAt?: unknown }): void {
  if (typeof scope.acknowledgedAt !== 'string' || Number.isNaN(Date.parse(scope.acknowledgedAt)))
    throw new McpAccessError('MCP_ALL_TOOLS_UNACKNOWLEDGED', 'Granting all tools requires an acknowledgement.', 400);
}

/** The names of a `tools` scope, or a refusal (also for any other scope kind). */
function requireToolNames(scope: McpToolScope | undefined): string[] {
  if (scope?.kind !== 'tools')
    throw new McpAccessError('VALIDATION_ERROR', 'A grant needs a tool scope of kind "all" or "tools".', 400);
  const names = scope.names ?? [];
  for (const n of names)
    if (typeof n !== 'string' || !MCP_TOOL_NAME.test(n))
      throw new McpAccessError('VALIDATION_ERROR', 'A tool name in grants[].tools.names is not valid.', 400);
  if (new Set(names).size !== names.length)
    throw new McpAccessError('VALIDATION_ERROR', 'Tool names must be unique.', 400);
  return [...names];
}

const stateOf = (t: McpTokenRecord, now: Date): McpTokenMetadata['state'] =>
  t.revokedAt !== undefined ? 'revoked' : Date.parse(t.expiresAt) <= now.getTime() ? 'expired' : 'active';

export class RealMcpAccessService implements McpAccessControl {
  private readonly store: McpAccessStore;
  private readonly log = createLogger({ component: 'mcp-access' });
  private provisioner?: McpOAuthProvisioner;
  private state_: McpAccessStatus = { state: 'starting' };
  private serial: Promise<unknown> = Promise.resolve();
  private timer?: ReturnType<typeof setInterval>;
  /** A projection that failed after `access.json` was written; the timer retries it. */
  private projectionPending = false;
  /** Persisted Authentik cleanups (hola#747); drained by `ensureOAuth` and the timer. */
  private readonly cleanups: McpOAuthCleanupQueue;
  private oauth?: { issuer: string; clientId: string; introspectionClientId?: string };

  constructor(private readonly deps: McpAccessDeps) {
    this.store = new McpAccessStore(deps.files, deps.paths.access);
    this.cleanups = new McpOAuthCleanupQueue(deps.files, deps.paths.oauthCleanup);
  }

  private now(): Date {
    return this.deps.now?.() ?? new Date();
  }

  private get authMode(): string {
    return (this.deps.env ?? process.env).HOLA_AUTH_MODE ?? 'none';
  }

  private get domain(): string | undefined {
    return ((this.deps.env ?? process.env).HOLA_MCP_DOMAIN ?? '').trim() || undefined;
  }

  private audit(event: McpAccessAuditEvent): void {
    if (this.deps.audit) this.deps.audit(event);
    else this.log.info('mcp access change', { action: event.action, by: event.by, target: event.target });
  }

  /** Serializes every mutation with its projection and apply request. */
  private exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.serial.then(fn, fn);
    this.serial = next.catch(() => undefined);
    return next;
  }

  // -- status and health --------------------------------------------------------------------

  status(): McpAccessStatus {
    return this.state_;
  }

  async healthCheck(): Promise<ServiceHealth> {
    const ready = this.state_.state === 'ready';
    return {
      healthy: ready,
      lastCheck: new Date(),
      ...(ready
        ? {}
        : { error: `mcp access ${this.state_.state}${this.state_.reason ? `: ${this.state_.reason}` : ''}` }),
    };
  }

  attachProvisioner(provisioner: McpOAuthProvisioner): void {
    this.provisioner = provisioner;
  }

  // -- projection ----------------------------------------------------------------------------

  private async currentGrantState(file: McpAccessFileV1): Promise<Map<string, 'current' | 'stale'>> {
    const wanted = new Map<string, Set<string>>();
    for (const p of file.profiles)
      for (const g of p.grants)
        wanted.set(g.deploymentId, (wanted.get(g.deploymentId) ?? new Set()).add(`${g.endpointId}/${g.targetId}`));
    const out = new Map<string, 'current' | 'stale'>();
    const deployments = this.deps.deployments();
    for (const [deploymentId, pairs] of wanted) {
      let live = new Set<string>();
      if (deployments) {
        try {
          const detail = await deployments.getDeployment(deploymentId);
          live = new Set((detail.mcpConsents ?? []).map((c) => `${c.endpointId}/${c.targetId}`));
        } catch (error) {
          if (!(error instanceof NotFoundError) && (error as { status?: number }).status !== 404) throw error;
        }
      }
      for (const pair of pairs) out.set(`${deploymentId}/${pair}`, live.has(pair) ? 'current' : 'stale');
    }
    return out;
  }

  /** Write the adapter's projection from the canonical file. */
  private async project(file: McpAccessFileV1): Promise<void> {
    await this.deps.adapterStore.setAccess({
      tokens: file.tokens.map((t) => ({
        id: t.id,
        verifier: t.verifier,
        profile: t.profile,
        expiresAt: t.expiresAt,
        revoked: t.revokedAt !== undefined,
      })),
      subjects: file.bindings.map((b) => ({ subject: b.subject, profile: b.profile })),
      profiles: file.profiles.map((p) => p.id),
      source: { epoch: file.epoch, revision: file.revision },
    });
  }

  /** Project and ask for a gateway pass; a projection failure is retried by the timer, never silently dropped. */
  private async publish(): Promise<void> {
    const file = this.store.current();
    try {
      await this.project(file);
      this.projectionPending = false;
    } catch (error) {
      this.projectionPending = true;
      this.log.error('mcp access projection failed', error as Error);
      throw new McpAccessError(
        'MCP_PROJECTION_FAILED',
        'The access change was saved but could not be applied yet; it is retried automatically.',
        503,
      );
    }
    this.deps.apply()?.requestApply('access');
  }

  private async mutateAndPublish<T>(fn: (draft: McpAccessFileV1) => T): Promise<T> {
    const result = await this.store.mutate(fn);
    await this.publish();
    return result;
  }

  // -- start ---------------------------------------------------------------------------------

  async start(loaded: McpAdapterStoreV1 | undefined): Promise<void> {
    await this.exclusive(async () => {
      // Cleanups queued before a restart are retried like any other (hola#747).
      await this.cleanups.load();
      const { created } = await this.store.open();
      const s = this.store.state();
      if (s.kind !== 'ready') {
        this.state_ = { state: 'unavailable', reason: 'access-store-unavailable' };
        this.log.error('mcp access store is unavailable; nothing is projected');
        return;
      }
      if (!created && this.restoreDetected(s.file, loaded)) {
        await this.quarantine();
      }
      await this.foldUsage();
      await this.publishSafely();
      await this.adoptExistingOAuth();
      // A config that cannot be written leaves the adapter answering 503 (it fails closed on its own).
      await this.writeAdapterConfig().catch((error) =>
        this.log.error('mcp adapter config write failed', error as Error),
      );
      this.state_ = { state: 'ready' };
      this.startTimer();
    });
  }

  /** The restore-detection table (contracts/mcp-access-service.md). */
  private restoreDetected(file: McpAccessFileV1, loaded: McpAdapterStoreV1 | undefined): boolean {
    if (loaded === undefined) return true;
    if (loaded.source.epoch !== file.epoch) return true;
    return loaded.source.revision > file.revision;
  }

  private async publishSafely(): Promise<void> {
    try {
      await this.publish();
    } catch {
      /* flagged `projectionPending`; the timer retries */
    }
  }

  private startTimer(): void {
    const interval = this.deps.timerMs ?? USAGE_FOLD_MS;
    if (interval <= 0 || this.timer) return;
    this.timer = setInterval(() => {
      void this.maintain().catch((error) =>
        this.log.warn('mcp access maintenance failed', { error: (error as Error).message }),
      );
    }, interval);
    this.timer.unref?.();
  }

  /** One maintenance tick: fold usage, retry a failed projection, retry OAuth provisioning, drain deferred cleanups. */
  maintain(): Promise<void> {
    return this.exclusive(async () => {
      if (this.store.state().kind !== 'ready') return;
      await this.foldUsage();
      if (this.projectionPending) await this.publishSafely();
      if (this.oauthWanted() && !this.oauth) await this.tryProvisionOAuth();
      await this.drainCleanups();
    });
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  // -- restore (FR-014) ----------------------------------------------------------------------

  async quarantineAfterRestore(): Promise<void> {
    await this.exclusive(async () => {
      await this.quarantine();
      await this.publish();
    });
  }

  /** Revoke every token (`restore`), drop every binding, re-mint the epoch: one write. */
  private async quarantine(): Promise<void> {
    const at = iso(this.now());
    const dropped = this.store.current().bindings.map((b) => b.userUuid);
    // Intent first: a restart right after the quarantine still cleans these users up.
    await this.cleanups.add(dropped, true, at);
    await this.store.mutate((d) => {
      for (const t of d.tokens) {
        if (t.revokedAt === undefined) {
          t.revokedAt = at;
          t.revokedReason = 'restore';
        }
      }
      d.bindings = [];
      d.epoch = newEpoch();
    });
    this.audit({ action: 'restore.quarantine', target: 'all' });
    await this.deps.onQuarantine?.();
  }

  // -- usage ---------------------------------------------------------------------------------

  /** Fold the adapter's `usage.json` into `lastUsedAt`; best effort, never blocks a request path. */
  private async foldUsage(): Promise<void> {
    let used: Record<string, string>;
    try {
      const text = await this.deps.files.read(this.deps.paths.usageFile);
      if (text === undefined) return;
      used = parseAdapterUsage(text).lastUsed;
    } catch {
      return;
    }
    if (this.store.state().kind !== 'ready') return;
    const file = this.store.current();
    const changes = file.tokens.filter(
      (t) => used[t.id] !== undefined && (t.lastUsedAt === undefined || used[t.id]! > t.lastUsedAt),
    );
    if (changes.length === 0) return;
    try {
      await this.store.mutate((d) => {
        for (const t of d.tokens) {
          const u = used[t.id];
          if (u !== undefined && (t.lastUsedAt === undefined || u > t.lastUsedAt)) t.lastUsedAt = u;
        }
      });
    } catch (error) {
      this.log.warn('mcp usage fold failed', { error: (error as Error).message });
    }
  }

  // -- profiles ------------------------------------------------------------------------------

  private async toProfile(
    file: McpAccessFileV1,
    record: McpProfileRecord,
    states?: Map<string, 'current' | 'stale'>,
  ): Promise<McpProfile> {
    const grantStates = states ?? (await this.currentGrantState(file));
    const now = this.now();
    return {
      id: record.id,
      name: record.name,
      grants: record.grants.map((g) => ({
        ...g,
        state: grantStates.get(`${g.deploymentId}/${g.endpointId}/${g.targetId}`) ?? 'stale',
      })),
      tokenCount: file.tokens.filter((t) => t.profile === record.id && stateOf(t, now) === 'active').length,
      bindingCount: file.bindings.filter((b) => b.profile === record.id).length,
    };
  }

  async listProfiles(): Promise<McpProfile[]> {
    const file = this.store.current();
    const states = await this.currentGrantState(file);
    return Promise.all(file.profiles.map((p) => this.toProfile(file, p, states)));
  }

  async renderProfiles(): Promise<McpRenderProfile[]> {
    const file = this.store.current();
    const states = await this.currentGrantState(file);
    return file.profiles.map((p) => ({
      id: p.id,
      grants: p.grants
        .filter((g) => states.get(`${g.deploymentId}/${g.endpointId}/${g.targetId}`) === 'current')
        .map((g) => ({
          targetId: g.targetId,
          tools:
            g.tools.kind === 'all' ? { kind: 'all' as const } : { kind: 'tools' as const, names: [...g.tools.names] },
        })),
    }));
  }

  createProfile(input: { id: string; name: string }, by?: string): Promise<McpProfile> {
    return this.exclusive(async () => {
      const name = validName(input.name, 'name');
      requireUsableProfileId(input.id);
      const at = iso(this.now());
      await this.mutateAndPublish((d) => {
        if (d.profiles.some((p) => p.id === input.id))
          throw new McpAccessError('MCP_PROFILE_EXISTS', `Profile ${input.id} already exists.`, 409);
        d.profiles.push({
          id: input.id,
          name,
          grants: [],
          createdAt: at,
          ...(by ? { createdBy: by } : {}),
          updatedAt: at,
        });
      });
      this.audit({ action: 'profile.create', by, target: input.id });
      return this.toProfile(this.store.current(), this.requireProfile(this.store.current(), input.id));
    });
  }

  private requireProfile(file: McpAccessFileV1, id: string): McpProfileRecord {
    const p = file.profiles.find((x) => x.id === id);
    if (!p) throw new McpAccessError('MCP_PROFILE_NOT_FOUND', `Profile ${id} does not exist.`, 404);
    return p;
  }

  renameProfile(id: string, name: string, by?: string): Promise<McpProfile> {
    return this.exclusive(async () => {
      const valid = validName(name, 'name');
      const at = iso(this.now());
      await this.mutateAndPublish((d) => {
        const p = this.requireProfile(d, id);
        p.name = valid;
        p.updatedAt = at;
      });
      this.audit({ action: 'profile.rename', by, target: id });
      return this.toProfile(this.store.current(), this.requireProfile(this.store.current(), id));
    });
  }

  setGrants(id: string, grants: McpProfileGrant[], by?: string): Promise<McpProfile> {
    return this.exclusive(async () => {
      this.requireProfile(this.store.current(), id);
      const at = iso(this.now());
      const next: McpProfileGrant[] = [];
      const seen = new Set<string>();
      for (const g of grants ?? []) {
        const key = `${g.deploymentId}/${g.endpointId}`;
        if (seen.has(key)) throw new McpAccessError('VALIDATION_ERROR', `Duplicate grant for ${key}.`, 400);
        seen.add(key);
        next.push({
          deploymentId: g.deploymentId,
          endpointId: g.endpointId,
          targetId: g.targetId,
          tools: await this.validScope(g),
        });
      }
      await this.mutateAndPublish((d) => {
        const p = this.requireProfile(d, id);
        p.grants = next;
        p.updatedAt = at;
      });
      this.audit({ action: 'profile.grants', by, target: id });
      return this.toProfile(this.store.current(), this.requireProfile(this.store.current(), id));
    });
  }

  /** The grant must name a target the deployment currently consents to, and a legal tool scope. */
  private async validScope(g: McpProfileGrant): Promise<McpToolScope> {
    const deployments = this.deps.deployments();
    let consented = false;
    if (deployments) {
      try {
        const detail = await deployments.getDeployment(g.deploymentId);
        consented = (detail.mcpConsents ?? []).some((c) => c.endpointId === g.endpointId && c.targetId === g.targetId);
      } catch (error) {
        if (!(error instanceof NotFoundError) && (error as { status?: number }).status !== 404) throw error;
      }
    }
    if (!consented)
      throw new McpAccessError(
        'MCP_GRANT_TARGET_UNKNOWN',
        'The grant names an endpoint that is not currently consented, or whose target id changed.',
        400,
        undefined,
        {
          action: 'Consent to the endpoint first (`hola mcp target enable <deploymentId> <endpointId>`), then grant it',
        },
      );
    if (g.tools?.kind === 'all') {
      requireAllToolsAcknowledged(g.tools);
      return {
        kind: 'all',
        acknowledgedAt: g.tools.acknowledgedAt,
        ...(g.tools.acknowledgedBy ? { acknowledgedBy: g.tools.acknowledgedBy } : {}),
      };
    }
    return { kind: 'tools', names: requireToolNames(g.tools) };
  }

  deleteProfile(id: string, by?: string): Promise<void> {
    return this.exclusive(async () => {
      const current = this.store.current();
      this.requireProfile(current, id);
      const at = iso(this.now());
      await this.cleanups.add(
        current.bindings.filter((b) => b.profile === id).map((b) => b.userUuid),
        true,
        at,
      );
      const dropped = await this.mutateAndPublish((d) => {
        for (const t of d.tokens) {
          if (t.profile === id && t.revokedAt === undefined) {
            t.revokedAt = at;
            t.revokedReason = 'profile-deleted';
          }
        }
        const gone = d.bindings.filter((b) => b.profile === id).map((b) => b.userUuid);
        d.bindings = d.bindings.filter((b) => b.profile !== id);
        d.profiles = d.profiles.filter((p) => p.id !== id);
        return gone;
      });
      this.audit({ action: 'profile.delete', by, target: id });
      for (const u of dropped) await this.cleanupUser(u, true);
    });
  }

  // -- bindings ------------------------------------------------------------------------------

  private requireOAuth(): McpOAuthProvisioner {
    if (this.authMode !== 'authentik' || !this.provisioner) {
      throw new McpAccessError(
        'MCP_OAUTH_UNAVAILABLE',
        'OAuth is not available on this installation (it needs HOLA_AUTH_MODE=authentik).',
        409,
      );
    }
    return this.provisioner;
  }

  bind(userUuid: string, profile: string, by?: string): Promise<McpSubjectBinding> {
    return this.exclusive(async () => {
      const provisioner = this.requireOAuth();
      requireUuid(userUuid);
      const uuid = userUuid.toLowerCase();
      this.requireProfile(this.store.current(), profile);
      // Group membership first: a failure leaves no binding that would deny a user nobody can sign in as.
      const { username } = await provisioner.setMcpAccess(uuid, true);
      const at = iso(this.now());
      await this.mutateAndPublish((d) => {
        this.requireProfile(d, profile);
        d.bindings = d.bindings.filter((b) => b.userUuid.toLowerCase() !== uuid);
        d.bindings.push({
          subject: sha(uuid),
          userUuid: uuid,
          ...(username ? { username } : {}),
          profile,
          boundAt: at,
          ...(by ? { boundBy: by } : {}),
        });
      });
      this.audit({ action: 'binding.create', by, target: uuid });
      // A cleanup still queued from an earlier unbind must not take the new binding's group away.
      await this.cleanups.remove([uuid]);
      return { userUuid: uuid, ...(username ? { username } : {}), profile, boundAt: at };
    });
  }

  unbind(userUuid: string, by?: string): Promise<void> {
    return this.exclusive(async () => {
      const uuid = userUuid.toLowerCase();
      if (!this.store.current().bindings.some((b) => b.userUuid.toLowerCase() === uuid))
        throw new McpAccessError('MCP_BINDING_NOT_FOUND', 'That user has no MCP binding.', 404);
      await this.cleanups.add([uuid], true, iso(this.now()));
      await this.mutateAndPublish((d) => {
        d.bindings = d.bindings.filter((b) => b.userUuid.toLowerCase() !== uuid);
      });
      this.audit({ action: 'binding.delete', by, target: uuid });
      // The projection already denies; Authentik cleanup follows and is retried if it fails.
      await this.cleanupUser(uuid, true);
    });
  }

  async listBindings(): Promise<McpSubjectBinding[]> {
    return this.store.current().bindings.map((b) => ({
      userUuid: b.userUuid,
      ...(b.username ? { username: b.username } : {}),
      profile: b.profile,
      boundAt: b.boundAt,
    }));
  }

  /**
   * Group removal and access-token deletion (FR-057) for a user already in the persisted queue;
   * success dequeues, a failure leaves it queued, never fatal. Without OAuth it stays queued.
   */
  private async cleanupUser(userUuid: string, removeGroup: boolean): Promise<void> {
    const provisioner = this.provisioner;
    if (!provisioner || this.authMode !== 'authentik') return;
    try {
      if (removeGroup) await provisioner.setMcpAccess(userUuid, false);
      await provisioner.deleteMcpAccessTokens(userUuid);
      await this.cleanups.remove([userUuid]);
    } catch (error) {
      this.log.warn('mcp oauth cleanup deferred', { error: (error as Error).message });
    }
  }

  /** Retry every queued cleanup; one whose user is bound again is dropped without touching Authentik. */
  private async drainCleanups(): Promise<void> {
    const pending = this.cleanups.list();
    // Without a readable access store nobody can tell which users are bound: leave the queue alone.
    if (pending.length === 0 || this.store.state().kind !== 'ready') return;
    const bound = new Set(this.store.current().bindings.map((b) => b.userUuid.toLowerCase()));
    const obsolete = pending.filter((c) => bound.has(c.userUuid)).map((c) => c.userUuid);
    await this.cleanups.remove(obsolete);
    for (const c of pending) if (!bound.has(c.userUuid)) await this.cleanupUser(c.userUuid, c.removeGroup);
  }

  // -- tokens --------------------------------------------------------------------------------

  private mint(): { id: string; secret: string; token: string; verifier: Sha256Ref } {
    const id = newTokenId();
    const secret = randomBytes(32).toString('base64url');
    return { id, secret, token: `hola_mcp_${id}_${secret}`, verifier: sha(secret) };
  }

  private liveCount(file: McpAccessFileV1): number {
    const now = this.now();
    return file.tokens.filter((t) => stateOf(t, now) === 'active').length;
  }

  private meta(t: McpTokenRecord): McpTokenMetadata {
    return {
      id: t.id,
      name: t.name,
      profile: t.profile,
      createdAt: t.createdAt,
      expiresAt: t.expiresAt,
      ...(t.lastUsedAt ? { lastUsedAt: t.lastUsedAt } : {}),
      state: stateOf(t, this.now()),
      ...(t.revokedReason ? { revokedReason: t.revokedReason } : {}),
    };
  }

  createToken(input: { name: string; profile: string; expiresInDays?: number }, by?: string): Promise<McpTokenCreated> {
    return this.exclusive(async () => {
      const name = validName(input.name, 'name');
      const days = input.expiresInDays ?? MCP_TOKEN_DEFAULT_DAYS;
      requireTokenDays(days);
      this.requireProfile(this.store.current(), input.profile);
      const m = this.mint();
      const now = this.now();
      const record: McpTokenRecord = {
        id: m.id,
        verifier: m.verifier,
        profile: input.profile,
        name,
        createdAt: iso(now),
        ...(by ? { createdBy: by } : {}),
        expiresAt: iso(new Date(now.getTime() + days * DAY_MS)),
      };
      await this.mutateAndPublish((d) => {
        if (this.liveCount(d) >= MCP_LIVE_TOKEN_LIMIT)
          throw new McpAccessError(
            'MCP_TOKEN_LIMIT',
            `At most ${MCP_LIVE_TOKEN_LIMIT} active tokens are allowed; revoke some first.`,
            409,
          );
        this.requireProfile(d, input.profile);
        d.tokens.push(record);
      });
      this.audit({ action: 'token.create', by, target: m.id });
      return { ...this.meta(record), token: m.token };
    });
  }

  rotateToken(id: string, by?: string): Promise<McpTokenCreated> {
    return this.exclusive(async () => {
      const old = this.requireToken(this.store.current(), id);
      if (old.revokedAt !== undefined)
        throw new McpAccessError('MCP_TOKEN_REVOKED', 'That token is already revoked.', 409);
      this.requireProfile(this.store.current(), old.profile);
      const m = this.mint();
      const now = this.now();
      // The new token keeps the old one's lifetime in whole days (at least one).
      const lifetime = Math.min(
        MCP_TOKEN_MAX_DAYS,
        Math.max(1, Math.round((Date.parse(old.expiresAt) - Date.parse(old.createdAt)) / DAY_MS)),
      );
      const record: McpTokenRecord = {
        id: m.id,
        verifier: m.verifier,
        profile: old.profile,
        name: old.name,
        createdAt: iso(now),
        ...(by ? { createdBy: by } : {}),
        expiresAt: iso(new Date(now.getTime() + lifetime * DAY_MS)),
      };
      await this.mutateAndPublish((d) => {
        const o = this.requireToken(d, id);
        o.revokedAt = iso(now);
        o.revokedReason = 'rotated';
        d.tokens.push(record);
      });
      this.audit({ action: 'token.rotate', by, target: id });
      return { ...this.meta(record), token: m.token };
    });
  }

  private requireToken(file: McpAccessFileV1, id: string): McpTokenRecord {
    const t = file.tokens.find((x) => x.id === id);
    if (!t) throw new McpAccessError('MCP_TOKEN_NOT_FOUND', 'No such token.', 404);
    return t;
  }

  revokeToken(id: string, by?: string): Promise<void> {
    return this.exclusive(async () => {
      const t = this.requireToken(this.store.current(), id);
      if (t.revokedAt !== undefined) return; // idempotent
      const reason: McpRevokedReason = 'operator';
      const at = iso(this.now());
      await this.mutateAndPublish((d) => {
        const o = this.requireToken(d, id);
        o.revokedAt = at;
        o.revokedReason = reason;
      });
      this.audit({ action: 'token.revoke', by, target: id });
    });
  }

  async listTokens(): Promise<McpTokenMetadata[]> {
    await this.exclusive(() => this.foldUsage());
    return this.store
      .current()
      .tokens.map((t) => this.meta(t))
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0));
  }

  // -- OAuth provisioning --------------------------------------------------------------------

  private oauthWanted(): boolean {
    return this.authMode === 'authentik' && this.provisioner !== undefined && this.domain !== undefined;
  }

  async ensureOAuth(): Promise<void> {
    await this.exclusive(() => this.tryProvisionOAuth());
  }

  private async tryProvisionOAuth(): Promise<void> {
    try {
      await this.provisionOAuth();
    } catch (error) {
      this.oauth = undefined;
      this.log.error('mcp oauth provisioning failed; OAuth stays unavailable', error as Error);
      await this.writeAdapterConfig().catch(() => undefined);
    }
  }

  oauthInfo(): { issuer: string; clientId: string } | undefined {
    return this.oauth ? { issuer: this.oauth.issuer, clientId: this.oauth.clientId } : undefined;
  }

  protectedResourceMetadata():
    { resource: string; authorizationServers: string[]; scopesSupported: ['hola:mcp'] } | undefined {
    const domain = this.domain;
    if (this.authMode !== 'authentik' || !domain || !this.oauth) return undefined;
    // The gateway renderer refuses non-https URLs; without https there is nothing to advertise.
    if (!/^https:\/\//.test(this.oauth.issuer)) return undefined;
    return {
      resource: `https://${domain}/mcp`,
      authorizationServers: [this.oauth.issuer],
      scopesSupported: ['hola:mcp'],
    };
  }

  private async provisionOAuth(): Promise<void> {
    if (this.authMode !== 'authentik') return;
    const provisioner = this.provisioner;
    const domain = this.domain;
    if (!provisioner || !domain) return;
    const result = await provisioner.ensureMcpResource({
      resource: `https://${domain}/mcp`,
      redirectUris: [...MCP_OAUTH_REDIRECT_URIS],
    });
    const address = await readPlatformAddress(this.deps.docker, {
      network: MCP_PLATFORM_NETWORK,
      container: 'authentik-server',
      project: MCP_PLATFORM_PROJECT,
      service: 'authentik-server',
    });
    if (!address.ok) throw new Error(`authentik address unavailable: ${address.reason}`);
    await this.deps.files.ensureGroupDir(this.deps.paths.adapterDir, MCP_ADAPTER_GROUP_GID);
    await this.deps.files.writeGroupFile(
      this.deps.paths.adapterIntrospectionSecret,
      `${result.introspectionClientSecret}\n`,
      MCP_ADAPTER_GROUP_GID,
    );
    this.oauth = {
      issuer: result.issuer,
      clientId: result.clientId,
      introspectionClientId: result.introspectionClientId,
    };
    const base = `http://${address.ip}:${AUTHENTIK_PORT}/application/o`;
    await this.writeAdapterConfig({
      jwksUrl: `${base}/${result.applicationSlug}/jwks/`,
      introspectionUrl: `${base}/introspect/`,
    });
    // The gateway's protected-resource route depends on the issuer learned here.
    this.deps.apply()?.requestApply('access');
    // Re-sync group membership of existing bindings and drain deferred cleanups.
    if (this.store.state().kind === 'ready') {
      for (const b of this.store.current().bindings) {
        try {
          await provisioner.setMcpAccess(b.userUuid, true);
        } catch (error) {
          this.log.warn('mcp binding group sync deferred', { error: (error as Error).message });
        }
      }
    }
    await this.drainCleanups();
  }

  private urls?: { jwksUrl: string; introspectionUrl: string };

  /**
   * A restart must not make a provisioned installation answer `oauth-unavailable` until the
   * (possibly retried) provisioning completes: carry the `oauth` block of the config already
   * on disk. `ensureOAuth` rewrites it from Authentik; under `none` mode it is never carried.
   */
  private async adoptExistingOAuth(): Promise<void> {
    if (this.authMode !== 'authentik') return;
    try {
      const text = await this.deps.files.read(this.deps.paths.adapterConfig);
      const oauth = text === undefined ? undefined : parseAdapterConfig(text).oauth;
      if (!oauth) return;
      this.oauth = {
        issuer: oauth.issuer,
        clientId: oauth.clientId,
        ...(oauth.introspectionClientId ? { introspectionClientId: oauth.introspectionClientId } : {}),
      };
      this.urls = { jwksUrl: oauth.jwksUrl, introspectionUrl: oauth.introspectionUrl };
    } catch {
      /* an unreadable config is simply rewritten without OAuth */
    }
  }

  /** `config.json`: no `oauth` block (and no metadata URL) unless OAuth is provisioned and the mode allows it. */
  private async writeAdapterConfig(urls?: { jwksUrl: string; introspectionUrl: string }): Promise<void> {
    if (urls) this.urls = urls;
    const domain = this.domain;
    const config: McpAdapterConfigV1 = { version: 1 };
    if (this.authMode === 'authentik' && domain) {
      config.resourceMetadataUrl = `https://${domain}/.well-known/oauth-protected-resource/mcp`;
      if (this.oauth && this.urls) {
        config.oauth = {
          issuer: this.oauth.issuer,
          audience: `https://${domain}/mcp`,
          scope: 'hola:mcp',
          jwksUrl: this.urls.jwksUrl,
          introspectionUrl: this.urls.introspectionUrl,
          clientId: this.oauth.clientId,
          ...(this.oauth.introspectionClientId ? { introspectionClientId: this.oauth.introspectionClientId } : {}),
          introspectionCacheMs: 2000,
          introspectionTimeoutMs: 3000,
        };
      }
    }
    await this.deps.files.ensureGroupDir(this.deps.paths.adapterDir, MCP_ADAPTER_GROUP_GID);
    await this.deps.files.writeGroupFile(
      this.deps.paths.adapterConfig,
      serializeAdapterConfig(config),
      MCP_ADAPTER_GROUP_GID,
    );
  }
}

// ---------------------------------------------------------------------------
// Mock
// ---------------------------------------------------------------------------

/** In-memory access service for tests and the Mock service graph: same contract, no files, no Docker. */
export class MockMcpAccessService implements McpAccessControl {
  private readonly profiles = new Map<string, McpProfile>();
  private readonly tokens = new Map<string, McpTokenMetadata>();
  private readonly bindings = new Map<string, McpSubjectBinding>();
  private provisioner?: McpOAuthProvisioner;
  state: McpAccessStatus = { state: 'ready' };
  readonly calls: string[] = [];

  status(): McpAccessStatus {
    return this.state;
  }
  async healthCheck(): Promise<ServiceHealth> {
    return { healthy: this.state.state === 'ready', lastCheck: new Date() };
  }
  async start(): Promise<void> {
    this.calls.push('start');
  }
  attachProvisioner(p: McpOAuthProvisioner): void {
    this.provisioner = p;
  }
  oauthInfo(): { issuer: string; clientId: string } | undefined {
    return this.provisioner
      ? { issuer: 'https://auth.example.test/application/o/hola-mcp/', clientId: 'hola-mcp-client' }
      : undefined;
  }
  protectedResourceMetadata(): undefined {
    return undefined;
  }
  async ensureOAuth(): Promise<void> {
    this.calls.push('ensureOAuth');
  }
  async renderProfiles(): Promise<McpRenderProfile[]> {
    return [...this.profiles.values()].map((p) => ({
      id: p.id,
      grants: p.grants
        .filter((g) => g.state === 'current')
        .map((g) => ({
          targetId: g.targetId,
          tools:
            g.tools.kind === 'all' ? { kind: 'all' as const } : { kind: 'tools' as const, names: [...g.tools.names] },
        })),
    }));
  }
  async listProfiles(): Promise<McpProfile[]> {
    return [...this.profiles.values()];
  }
  async createProfile(input: { id: string; name: string }): Promise<McpProfile> {
    validName(input.name, 'name');
    requireUsableProfileId(input.id);
    if (this.profiles.has(input.id)) throw new McpAccessError('MCP_PROFILE_EXISTS', 'exists', 409);
    const p: McpProfile = { id: input.id, name: input.name, grants: [], tokenCount: 0, bindingCount: 0 };
    this.profiles.set(p.id, p);
    return p;
  }
  private profile(id: string): McpProfile {
    const p = this.profiles.get(id);
    if (!p) throw new McpAccessError('MCP_PROFILE_NOT_FOUND', 'missing', 404);
    return p;
  }
  async renameProfile(id: string, name: string): Promise<McpProfile> {
    validName(name, 'name');
    const p = this.profile(id);
    p.name = name;
    return p;
  }
  async setGrants(id: string, grants: McpProfileGrant[]): Promise<McpProfile> {
    const p = this.profile(id);
    const seen = new Set<string>();
    for (const g of grants) {
      const key = `${g.deploymentId}/${g.endpointId}`;
      if (seen.has(key)) throw new McpAccessError('VALIDATION_ERROR', `Duplicate grant for ${key}.`, 400);
      seen.add(key);
      // Consent is the deployment service's knowledge, which this Mock does not have.
      if (g.tools?.kind === 'all') requireAllToolsAcknowledged(g.tools);
      else requireToolNames(g.tools);
    }
    p.grants = grants.map((g) => ({ ...g, state: 'current' as const }));
    return p;
  }
  async deleteProfile(id: string): Promise<void> {
    this.profile(id);
    this.profiles.delete(id);
    for (const t of this.tokens.values())
      if (t.profile === id && t.state === 'active')
        Object.assign(t, { state: 'revoked', revokedReason: 'profile-deleted' });
    for (const [k, b] of this.bindings) if (b.profile === id) this.bindings.delete(k);
  }
  async bind(userUuid: string, profile: string): Promise<McpSubjectBinding> {
    if (!this.provisioner) throw new McpAccessError('MCP_OAUTH_UNAVAILABLE', 'OAuth is not available.', 409);
    requireUuid(userUuid);
    this.profile(profile);
    const b: McpSubjectBinding = { userUuid: userUuid.toLowerCase(), profile, boundAt: new Date().toISOString() };
    this.bindings.set(b.userUuid, b);
    return b;
  }
  async unbind(userUuid: string): Promise<void> {
    if (!this.bindings.delete(userUuid.toLowerCase()))
      throw new McpAccessError('MCP_BINDING_NOT_FOUND', 'missing', 404);
  }
  async listBindings(): Promise<McpSubjectBinding[]> {
    return [...this.bindings.values()];
  }
  async createToken(input: { name: string; profile: string; expiresInDays?: number }): Promise<McpTokenCreated> {
    validName(input.name, 'name');
    const days = input.expiresInDays ?? MCP_TOKEN_DEFAULT_DAYS;
    requireTokenDays(days);
    this.profile(input.profile);
    const id = newTokenId();
    const t: McpTokenMetadata = {
      id,
      name: input.name,
      profile: input.profile,
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + days * DAY_MS).toISOString(),
      state: 'active',
    };
    this.tokens.set(id, t);
    return { ...t, token: `hola_mcp_${id}_${randomBytes(32).toString('base64url')}` };
  }
  async rotateToken(id: string): Promise<McpTokenCreated> {
    const old = this.tokens.get(id);
    if (!old) throw new McpAccessError('MCP_TOKEN_NOT_FOUND', 'missing', 404);
    if (old.state === 'revoked') throw new McpAccessError('MCP_TOKEN_REVOKED', 'That token is already revoked.', 409);
    old.state = 'revoked';
    old.revokedReason = 'rotated';
    return this.createToken({ name: old.name, profile: old.profile });
  }
  async revokeToken(id: string): Promise<void> {
    const t = this.tokens.get(id);
    if (!t) throw new McpAccessError('MCP_TOKEN_NOT_FOUND', 'missing', 404);
    if (t.state !== 'revoked') Object.assign(t, { state: 'revoked', revokedReason: 'operator' });
  }
  async listTokens(): Promise<McpTokenMetadata[]> {
    return [...this.tokens.values()];
  }
  async quarantineAfterRestore(): Promise<void> {
    for (const t of this.tokens.values())
      if (t.state !== 'revoked') Object.assign(t, { state: 'revoked', revokedReason: 'restore' });
    this.bindings.clear();
  }
}
