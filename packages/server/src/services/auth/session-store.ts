/**
 * Browser sessions for the admin-key login (spec 012, US4).
 *
 * The dashboard cookie used to carry the admin key itself, so a stolen cookie
 * was the admin key — usable from anywhere, forever, and revocable only by
 * rotating the key. A session is now an opaque, random, server-side record:
 *
 * - the cookie holds a 256-bit random id; only its SHA-256 is stored, so the
 *   sessions file is not a list of usable credentials;
 * - it expires after 12 h idle and 30 days absolute;
 * - it is bound to the admin key it was opened with (a fingerprint): rotating
 *   the key ends every session opened with the old one;
 * - it can be listed and revoked, one at a time or all at once.
 *
 * Storage FAILS CLOSED, unlike `JsonRecordStore` (which reads a corrupt file as
 * empty): a sessions file that cannot be read authenticates nobody, and a
 * session that cannot be persisted is not issued. Losing every browser session
 * costs a login; accepting an unverifiable one costs the host.
 */

import { createHash, randomBytes, timingSafeEqual } from 'crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'fs/promises';
import { dirname } from 'path';

import type { BrowserSessionSummary } from '@hola/shared';
import type { Principal } from './auth-service';
import { getLogger } from '../../lib/logger';

/** Idle timeout: a session unused this long is over (12 h). */
export const SESSION_IDLE_MS = 12 * 60 * 60 * 1000;
/** Absolute lifetime, however active (30 days) — also the cookie's Max-Age. */
export const SESSION_ABSOLUTE_MS = 30 * 24 * 60 * 60 * 1000;
/** `lastSeenAt` is persisted at most this often, so a busy dashboard does not rewrite the file per request. */
const TOUCH_PERSIST_MS = 60 * 1000;

export interface SessionRecord {
  /** Public handle (listing, revocation). Not the credential. */
  id: string;
  /** SHA-256 (hex) of the cookie value. */
  tokenHash: string;
  /** SHA-256 (hex) of the admin key the session was opened with. */
  keyFingerprint: string;
  principal: Principal;
  createdAt: string;
  lastSeenAt: string;
  expiresAt: string;
  userAgent?: string;
  /** The client address as Traefik reported it, for the operator's eye only. */
  ip?: string;
}

export interface SessionService {
  /** Open a session; returns the cookie value (shown once, never stored). */
  create(
    principal: Principal,
    meta?: { userAgent?: string; ip?: string },
  ): Promise<{ token: string; session: BrowserSessionSummary }>;
  /** The principal for a cookie value, or null (unknown, expired, revoked, key rotated, store unreadable). */
  resolve(token: string): Promise<Principal | null>;
  /** The session a cookie value names, for "current session" marking. */
  idFor(token: string): Promise<string | null>;
  list(): Promise<BrowserSessionSummary[]>;
  /** Revoke one session by its public id. False when there was no such session. */
  revoke(id: string): Promise<boolean>;
  /** Revoke every session; returns how many. */
  revokeAll(): Promise<number>;
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

/** Fingerprint of an admin key: what a session is bound to. */
export function keyFingerprint(key: string): string {
  return createHash('sha256').update(`hola-admin-key:${key}`, 'utf8').digest('hex');
}

function sameHex(a: string, b: string): boolean {
  const x = Buffer.from(a, 'hex');
  const y = Buffer.from(b, 'hex');
  return x.length === y.length && x.length > 0 && timingSafeEqual(x, y);
}

function summary(r: SessionRecord): BrowserSessionSummary {
  return {
    id: r.id,
    principalId: r.principal.id,
    principalName: r.principal.name,
    createdAt: r.createdAt,
    lastSeenAt: r.lastSeenAt,
    expiresAt: r.expiresAt,
    userAgent: r.userAgent,
    ip: r.ip,
  };
}

/**
 * Shared session semantics over an abstract record store. `load` throws when
 * the store cannot be read — callers treat that as "no valid session".
 */
abstract class BaseSessionService implements SessionService {
  protected readonly logger = getLogger().child({ service: 'SessionService' });
  private readonly lastPersisted = new Map<string, number>();
  /**
   * Every read-modify-write of the store runs one at a time. Without it a
   * request touching `lastSeenAt` from a list it read BEFORE a concurrent
   * sign-out or revocation would write that list back — and the revoked
   * session with it.
   */
  private chain: Promise<unknown> = Promise.resolve();

  private exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.chain.then(fn, fn);
    this.chain = run.catch(() => undefined);
    return run;
  }

  constructor(
    /** Fingerprint of the CURRENT admin key; sessions opened under another are dead. */
    protected readonly currentKeyFingerprint: string,
    protected readonly now: () => number = Date.now,
  ) {}

  protected abstract load(): Promise<SessionRecord[]>;
  protected abstract save(records: SessionRecord[]): Promise<void>;

  private live(r: SessionRecord, at: number): boolean {
    if (!sameHex(r.keyFingerprint, this.currentKeyFingerprint)) return false;
    if (Date.parse(r.expiresAt) <= at) return false;
    return at - Date.parse(r.lastSeenAt) < SESSION_IDLE_MS;
  }

  async create(principal: Principal, meta: { userAgent?: string; ip?: string } = {}) {
    return this.exclusive(() => this.createLocked(principal, meta));
  }

  private async createLocked(principal: Principal, meta: { userAgent?: string; ip?: string }) {
    const records = await this.load(); // throws → no session issued (fail closed)
    const at = this.now();
    const token = randomBytes(32).toString('base64url');
    const record: SessionRecord = {
      id: randomBytes(9).toString('base64url'),
      tokenHash: hashToken(token),
      keyFingerprint: this.currentKeyFingerprint,
      principal,
      createdAt: new Date(at).toISOString(),
      lastSeenAt: new Date(at).toISOString(),
      expiresAt: new Date(at + SESSION_ABSOLUTE_MS).toISOString(),
      userAgent: meta.userAgent?.slice(0, 200),
      ip: meta.ip?.slice(0, 64),
    };
    // Expired/rotated records are pruned on every write.
    await this.save([...records.filter((r) => this.live(r, at)), record]);
    return { token, session: summary(record) };
  }

  private async find(token: string): Promise<{ records: SessionRecord[]; record: SessionRecord } | null> {
    if (!token) return null;
    let records: SessionRecord[];
    try {
      records = await this.load();
    } catch (error) {
      this.logger.error('Session store unreadable; refusing every browser session', error as Error);
      return null;
    }
    const hash = hashToken(token);
    const record = records.find((r) => sameHex(r.tokenHash, hash));
    return record ? { records, record } : null;
  }

  async resolve(token: string): Promise<Principal | null> {
    const found = await this.find(token);
    if (!found) return null;
    const at = this.now();
    if (!this.live(found.record, at)) return null;
    const id = found.record.id;
    const last = this.lastPersisted.get(id) ?? 0;
    if (at - last >= TOUCH_PERSIST_MS) {
      this.lastPersisted.set(id, at);
      try {
        // Re-read under the lock and touch only a session that still exists:
        // one revoked since `find` read the store stays revoked.
        await this.exclusive(async () => {
          const fresh = await this.load();
          const current = fresh.find((r) => r.id === id);
          if (!current) return;
          current.lastSeenAt = new Date(at).toISOString();
          await this.save(fresh);
        });
      } catch (error) {
        // The session itself is valid; only the idle clock could not advance on disk.
        this.logger.warn('Could not persist session activity', {
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    return found.record.principal;
  }

  async idFor(token: string): Promise<string | null> {
    const found = await this.find(token);
    return found && this.live(found.record, this.now()) ? found.record.id : null;
  }

  async list(): Promise<BrowserSessionSummary[]> {
    const at = this.now();
    return (await this.load()).filter((r) => this.live(r, at)).map(summary);
  }

  async revoke(id: string): Promise<boolean> {
    return this.exclusive(async () => {
      const records = await this.load();
      const kept = records.filter((r) => r.id !== id);
      if (kept.length === records.length) return false;
      this.lastPersisted.delete(id);
      await this.save(kept);
      return true;
    });
  }

  async revokeAll(): Promise<number> {
    return this.exclusive(async () => {
      const records = await this.load();
      const at = this.now();
      const count = records.filter((r) => this.live(r, at)).length;
      this.lastPersisted.clear();
      await this.save([]);
      return count;
    });
  }
}

/**
 * File-backed (`config/sessions.json`, mode 0600, atomic rename).
 *
 * The file is read once, on first use, and the records are then served from
 * memory (#894): a request carrying a session cookie costs no disk read. Every
 * change is written through — temp file, then `rename` — and the in-memory copy
 * is replaced only once the rename has succeeded, so memory never holds a
 * session the file does not.
 *
 * Memory can be authoritative because this process is the file's only writer:
 * nothing else in Hola (CLI, install scripts, backup/restore) writes
 * `sessions.json`; listing and revocation go through this service's API, and
 * rotating the admin key needs a restart, which reloads the file. An operator
 * who edits the file by hand must restart the server for the edit to count.
 *
 * Failing closed is unchanged: a file that cannot be read or parsed is not
 * cached, so every call reports the store unreadable (and authenticates nobody)
 * until the file is readable again.
 */
export class RealSessionService extends BaseSessionService {
  private cached: SessionRecord[] | undefined;
  private loading: Promise<SessionRecord[]> | undefined;
  /** Bumped by every save, so a disk read that started before one cannot overwrite it. */
  private generation = 0;

  constructor(
    private readonly path: string,
    currentKeyFingerprint: string,
    now?: () => number,
  ) {
    super(currentKeyFingerprint, now);
  }

  protected async load(): Promise<SessionRecord[]> {
    if (this.cached) return copyRecords(this.cached);
    if (!this.loading) {
      const generation = this.generation;
      this.loading = this.readFromDisk().then(
        (records) => {
          this.loading = undefined;
          if (generation === this.generation && !this.cached) this.cached = records;
          return records;
        },
        (error: unknown) => {
          this.loading = undefined;
          throw error;
        },
      );
    }
    const records = await this.loading;
    return copyRecords(this.cached ?? records);
  }

  private async readFromDisk(): Promise<SessionRecord[]> {
    let text: string;
    try {
      text = await readFile(this.path, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    }
    const parsed = JSON.parse(text) as { version?: number; sessions?: unknown };
    if (parsed?.version !== 1 || !Array.isArray(parsed.sessions))
      throw new Error(`unrecognised sessions file ${this.path}`);
    return parsed.sessions as SessionRecord[];
  }

  protected async save(records: SessionRecord[]): Promise<void> {
    await mkdir(dirname(this.path), { recursive: true });
    const tmp = `${this.path}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
    try {
      await writeFile(tmp, JSON.stringify({ version: 1, sessions: records }), { mode: 0o600 });
      await rename(tmp, this.path);
    } catch (error) {
      await rm(tmp, { force: true }).catch(() => undefined);
      throw error;
    }
    this.generation++;
    this.cached = copyRecords(records);
  }
}

/** Callers mutate what `load` returns before deciding to save it; the cache must not see that. */
function copyRecords(records: SessionRecord[]): SessionRecord[] {
  return records.map((r) => ({ ...r }));
}

/** In-memory, same semantics (tests, and the test service graph). */
export class MockSessionService extends BaseSessionService {
  private records: SessionRecord[] = [];
  /** Make the store unreadable, as a corrupt file would. */
  failLoad = false;

  constructor(currentKeyFingerprint = keyFingerprint('mock-admin-key'), now?: () => number) {
    super(currentKeyFingerprint, now);
  }

  protected async load(): Promise<SessionRecord[]> {
    if (this.failLoad) throw new Error('[mock] sessions store unreadable');
    return this.records.map((r) => ({ ...r }));
  }

  protected async save(records: SessionRecord[]): Promise<void> {
    this.records = records.map((r) => ({ ...r }));
  }
}

/**
 * Failed-login throttle: at most `max` failures per client per `windowMs`;
 * beyond that, logins from that client are refused (429) until the window
 * slides. In memory — a restart forgives, which is fine for a 5-minute window.
 *
 * Bounded (hola#666): each client keeps at most its last `max` failures, an
 * expired client is swept rather than kept until it returns, and past
 * `maxClients` the least-recently-failed client is forgotten — so a stream of
 * distinct addresses costs a fixed amount of memory, never an unbounded map.
 */
export class LoginRateLimiter {
  private readonly failures = new Map<string, number[]>();

  constructor(
    private readonly max = 10,
    private readonly windowMs = 5 * 60 * 1000,
    private readonly now: () => number = Date.now,
    private readonly maxClients = 10_000,
  ) {}

  /** How many clients are currently tracked (for the bound's tests). */
  get size(): number {
    return this.failures.size;
  }

  private recent(client: string): number[] {
    const at = this.now();
    const kept = (this.failures.get(client) ?? []).filter((t) => at - t < this.windowMs);
    if (kept.length) this.failures.set(client, kept);
    else this.failures.delete(client);
    return kept;
  }

  /**
   * Drop every client whose failures have all expired. The map is ordered by
   * each client's latest failure (`fail` re-inserts), so the expired ones are a
   * prefix and the sweep stops at the first live client.
   */
  private sweep(): void {
    const at = this.now();
    for (const [client, times] of this.failures) {
      if (times.length && at - times[times.length - 1] < this.windowMs) break;
      this.failures.delete(client);
    }
  }

  /** Seconds until this client may try again, or 0 when it may now. */
  retryAfter(client: string): number {
    const recent = this.recent(client);
    if (recent.length < this.max) return 0;
    return Math.max(1, Math.ceil((recent[0] + this.windowMs - this.now()) / 1000));
  }

  fail(client: string): void {
    const recent = this.recent(client);
    recent.push(this.now());
    // Only the last `max` failures decide a lockout; older ones are dead weight.
    if (recent.length > this.max) recent.splice(0, recent.length - this.max);
    // Re-insert so Map order is least-recently-failed first.
    this.failures.delete(client);
    this.failures.set(client, recent);
    this.sweep();
    if (this.failures.size > this.maxClients) {
      for (const oldest of this.failures.keys()) {
        if (this.failures.size <= this.maxClients) break;
        this.failures.delete(oldest);
      }
    }
  }

  succeed(client: string): void {
    this.failures.delete(client);
  }
}
