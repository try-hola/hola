/**
 * Opaque, revocable admin-key browser sessions (spec 012, US4).
 */
import { describe, test, expect, beforeEach, afterEach } from 'bun:test';
import { mkdir, mkdtemp, readdir, rm, stat, writeFile, readFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';

import {
  LoginRateLimiter,
  MockSessionService,
  RealSessionService,
  SESSION_ABSOLUTE_MS,
  SESSION_IDLE_MS,
  hashToken,
  keyFingerprint,
} from '../../services/auth/session-store';
import type { Principal } from '../../services/auth/auth-service';

const ADMIN: Principal = {
  id: 'admin',
  type: 'user',
  name: 'Administrator',
  roles: ['admin'],
  capabilities: ['*'],
  metadata: { provider: 'admin-key' },
};

function clock(start = Date.parse('2026-12-15T00:00:00Z')) {
  const c = { t: start, now: () => c.t };
  return c;
}

describe('MockSessionService (the shared semantics)', () => {
  test('a created session resolves to its principal; the cookie value is never the stored value', async () => {
    const s = new MockSessionService();
    const { token, session } = await s.create(ADMIN, { userAgent: 'ua', ip: '10.0.0.1' });
    expect(token.length).toBeGreaterThanOrEqual(43); // 256 bits, base64url
    expect(token).not.toBe(session.id);
    expect((await s.resolve(token))?.id).toBe('admin');
    expect(await s.resolve(`${token}x`)).toBeNull();
    expect(await s.resolve('')).toBeNull();
    expect(JSON.stringify(await s.list())).not.toContain(token);
  });

  test('expires after 12 h idle', async () => {
    const c = clock();
    const s = new MockSessionService(undefined, c.now);
    const { token } = await s.create(ADMIN);
    c.t += SESSION_IDLE_MS - 1000;
    expect(await s.resolve(token)).not.toBeNull(); // use resets the idle clock
    c.t += SESSION_IDLE_MS - 1000;
    expect(await s.resolve(token)).not.toBeNull();
    c.t += SESSION_IDLE_MS + 1;
    expect(await s.resolve(token)).toBeNull();
  });

  test('expires after 30 days however active', async () => {
    const c = clock();
    const s = new MockSessionService(undefined, c.now);
    const { token } = await s.create(ADMIN);
    for (let elapsed = 0; elapsed < SESSION_ABSOLUTE_MS - SESSION_IDLE_MS; elapsed += SESSION_IDLE_MS / 2) {
      c.t += SESSION_IDLE_MS / 2;
      expect(await s.resolve(token)).not.toBeNull();
    }
    c.t += SESSION_IDLE_MS;
    expect(await s.resolve(token)).toBeNull();
  });

  test('revoke ends one session; revokeAll ends every one', async () => {
    const s = new MockSessionService();
    const a = await s.create(ADMIN);
    const b = await s.create(ADMIN);
    expect(await s.revoke(a.session.id)).toBe(true);
    expect(await s.revoke(a.session.id)).toBe(false);
    expect(await s.resolve(a.token)).toBeNull();
    expect(await s.resolve(b.token)).not.toBeNull();
    expect(await s.revokeAll()).toBe(1);
    expect(await s.resolve(b.token)).toBeNull();
    expect(await s.list()).toEqual([]);
  });

  // Review finding: `resolve` wrote back the whole list it had read to record
  // activity, so a request in flight across a sign-out or revocation restored
  // the revoked session.
  test('a request in flight across a revocation does not bring the session back', async () => {
    class GatedSessions extends MockSessionService {
      gate?: Promise<void>;
      protected override async load() {
        const g = this.gate;
        this.gate = undefined;
        const records = await super.load();
        if (g) await g; // hand back a snapshot taken BEFORE the revocation
        return records;
      }
    }
    const s = new GatedSessions();
    const { token, session } = await s.create(ADMIN);
    let release!: () => void;
    s.gate = new Promise<void>((r) => (release = r));
    const inFlight = s.resolve(token);
    await new Promise((r) => setTimeout(r, 5));
    expect(await s.revoke(session.id)).toBe(true);
    release();
    await inFlight;
    expect(await s.resolve(token)).toBeNull();
    expect(await s.list()).toEqual([]);
  });

  test('an unreadable store authenticates nobody and issues nothing (fail closed)', async () => {
    const s = new MockSessionService();
    const { token } = await s.create(ADMIN);
    s.failLoad = true;
    expect(await s.resolve(token)).toBeNull();
    await expect(s.create(ADMIN)).rejects.toThrow();
  });
});

describe('RealSessionService (file store)', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'hola-sessions-'));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  test('persists only hashes, at mode 0600, and survives a restart', async () => {
    const path = join(dir, 'config', 'sessions.json');
    const fp = keyFingerprint('admin-key-1');
    const { token } = await new RealSessionService(path, fp).create(ADMIN);
    const raw = await readFile(path, 'utf8');
    expect(raw).not.toContain(token);
    expect(raw).toContain(hashToken(token));
    expect((await stat(path)).mode & 0o777).toBe(0o600);
    expect((await new RealSessionService(path, fp).resolve(token))?.id).toBe('admin');
  });

  test('rotating the admin key ends every session opened with the old one', async () => {
    const path = join(dir, 'sessions.json');
    const { token } = await new RealSessionService(path, keyFingerprint('old-key')).create(ADMIN);
    const rotated = new RealSessionService(path, keyFingerprint('new-key'));
    expect(await rotated.resolve(token)).toBeNull();
    expect(await rotated.list()).toEqual([]);
  });

  test('a corrupt file authenticates nobody and a login cannot overwrite it', async () => {
    const path = join(dir, 'sessions.json');
    const fp = keyFingerprint('k');
    const { token } = await new RealSessionService(path, fp).create(ADMIN);
    await writeFile(path, '{not json');
    const s = new RealSessionService(path, fp);
    expect(await s.resolve(token)).toBeNull();
    await expect(s.create(ADMIN)).rejects.toThrow();
    expect(await readFile(path, 'utf8')).toBe('{not json');
  });
});

// #894: the file is read once; reads are served from memory and every write
// goes through a temp file and a rename.
describe('RealSessionService (in memory, written through)', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'hola-sessions-mem-'));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  test('reads after the first never touch the file', async () => {
    const path = join(dir, 'sessions.json');
    const s = new RealSessionService(path, keyFingerprint('k'));
    const { token, session } = await s.create(ADMIN);
    // Were any read to go to disk, it would now fail closed (unparseable) or
    // find nothing (removed).
    await writeFile(path, '{not json');
    expect((await s.resolve(token))?.id).toBe('admin');
    expect(await s.idFor(token)).toBe(session.id);
    await rm(path);
    expect((await s.list()).map((x) => x.id)).toEqual([session.id]);
    expect((await s.resolve(token))?.id).toBe('admin');
  });

  test('a fresh instance (a restart) reads what the last one wrote, revocations included', async () => {
    const path = join(dir, 'config', 'sessions.json');
    const fp = keyFingerprint('k');
    const first = new RealSessionService(path, fp);
    const a = await first.create(ADMIN);
    const b = await first.create(ADMIN);
    expect(await first.revoke(a.session.id)).toBe(true);
    const second = new RealSessionService(path, fp);
    expect(await second.resolve(a.token)).toBeNull();
    expect((await second.resolve(b.token))?.id).toBe('admin');
    expect(await second.revokeAll()).toBe(1);
    const third = new RealSessionService(path, fp);
    expect(await third.resolve(b.token)).toBeNull();
    expect(await third.list()).toEqual([]);
  });

  test('idle and absolute expiry are unchanged, and survive a restart', async () => {
    const path = join(dir, 'sessions.json');
    const fp = keyFingerprint('k');
    const c = clock();
    const s = new RealSessionService(path, fp, c.now);
    const { token } = await s.create(ADMIN);
    c.t += SESSION_IDLE_MS - 1000;
    expect(await s.resolve(token)).not.toBeNull(); // persists lastSeenAt (older than a minute)
    c.t += SESSION_IDLE_MS - 1000;
    // The idle clock advanced on disk too: a restart still accepts the session.
    expect(await new RealSessionService(path, fp, c.now).resolve(token)).not.toBeNull();
    c.t += SESSION_IDLE_MS + 1;
    expect(await s.resolve(token)).toBeNull();
    expect(await new RealSessionService(path, fp, c.now).resolve(token)).toBeNull();

    const d = clock();
    const t = new RealSessionService(join(dir, 'abs.json'), fp, d.now);
    const opened = await t.create(ADMIN);
    for (let elapsed = 0; elapsed < SESSION_ABSOLUTE_MS - SESSION_IDLE_MS; elapsed += SESSION_IDLE_MS / 2) {
      d.t += SESSION_IDLE_MS / 2;
      expect(await t.resolve(opened.token)).not.toBeNull();
    }
    d.t += SESSION_IDLE_MS;
    expect(await t.resolve(opened.token)).toBeNull();
  });

  test('writes are atomic: no temp file is left, and concurrent writes all land', async () => {
    const path = join(dir, 'sessions.json');
    const fp = keyFingerprint('k');
    const s = new RealSessionService(path, fp);
    const opened = await Promise.all(Array.from({ length: 20 }, () => s.create(ADMIN)));
    await Promise.all(opened.slice(0, 5).map((o) => s.revoke(o.session.id)));
    expect(await readdir(dir)).toEqual(['sessions.json']);
    const onDisk = JSON.parse(await readFile(path, 'utf8')) as { version: number; sessions: Array<{ id: string }> };
    expect(onDisk.version).toBe(1);
    expect(onDisk.sessions.map((r) => r.id).sort()).toEqual(
      opened
        .slice(5)
        .map((o) => o.session.id)
        .sort(),
    );
    expect((await stat(path)).mode & 0o777).toBe(0o600);
  });

  test('a write that cannot land issues nothing, leaves no temp file, and leaves memory as it was', async () => {
    const path = join(dir, 'sessions.json');
    const s = new RealSessionService(path, keyFingerprint('k'));
    const kept = await s.create(ADMIN);
    // A non-empty directory where the file was: the rename onto it fails.
    await rm(path);
    await mkdir(join(path, 'blocker'), { recursive: true });
    await expect(s.create(ADMIN)).rejects.toThrow();
    await expect(s.revoke(kept.session.id)).rejects.toThrow();
    expect(await readdir(dir)).toEqual(['sessions.json']);
    expect((await s.list()).map((x) => x.id)).toEqual([kept.session.id]);
    expect((await s.resolve(kept.token))?.id).toBe('admin');
  });

  test('an unreadable file is not cached: nobody is authenticated until it is readable again', async () => {
    const path = join(dir, 'sessions.json');
    const fp = keyFingerprint('k');
    const { token } = await new RealSessionService(path, fp).create(ADMIN);
    const good = await readFile(path, 'utf8');
    await writeFile(path, '{not json');
    const s = new RealSessionService(path, fp);
    expect(await s.resolve(token)).toBeNull();
    await expect(s.create(ADMIN)).rejects.toThrow();
    await writeFile(path, good);
    expect((await s.resolve(token))?.id).toBe('admin');
  });
});

describe('LoginRateLimiter', () => {
  test('10 failures in 5 minutes lock the client out, with a Retry-After', () => {
    const c = clock();
    const l = new LoginRateLimiter(10, 5 * 60 * 1000, c.now);
    for (let i = 0; i < 9; i++) l.fail('a');
    expect(l.retryAfter('a')).toBe(0);
    l.fail('a');
    const wait = l.retryAfter('a');
    expect(wait).toBeGreaterThan(0);
    expect(wait).toBeLessThanOrEqual(300);
    expect(l.retryAfter('b')).toBe(0); // per client
    c.t += 5 * 60 * 1000 + 1;
    expect(l.retryAfter('a')).toBe(0); // window slides
  });

  test('a success clears the client', () => {
    const l = new LoginRateLimiter(2);
    l.fail('a');
    l.succeed('a');
    l.fail('a');
    expect(l.retryAfter('a')).toBe(0);
  });

  test('a client keeps only its last `max` failures', () => {
    const c = clock();
    const l = new LoginRateLimiter(3, 60_000, c.now);
    for (let i = 0; i < 50; i++) {
      l.fail('a');
      c.t += 1000;
    }
    // Failures at 47s, 48s, 49s are the last three; it is now 50s, so the lock
    // lifts when the 47s one leaves the 60s window.
    expect(l.retryAfter('a')).toBe(57);
  });

  test('expired clients are swept, not kept until they return (hola#666)', () => {
    const c = clock();
    const l = new LoginRateLimiter(10, 60_000, c.now);
    for (let i = 0; i < 100; i++) l.fail(`10.0.${i >> 8}.${i & 255}`);
    expect(l.size).toBe(100);
    c.t += 60_000;
    l.fail('192.0.2.1');
    expect(l.size).toBe(1);
  });

  test('distinct clients cannot grow the map past its bound; the least recently failed go first (hola#666)', () => {
    const c = clock();
    const l = new LoginRateLimiter(2, 60_000, c.now, 100);
    l.fail('victim');
    l.fail('victim');
    for (let i = 0; i < 10_000; i++) {
      c.t += 1;
      l.fail(`rotating-${i}`);
    }
    expect(l.size).toBe(100);
    expect(l.retryAfter('rotating-9999')).toBe(0); // one failure, max 2
    expect(l.retryAfter('victim')).toBe(0); // evicted, not leaked
    // A recently-failing client survives the churn.
    l.fail('rotating-9999');
    expect(l.retryAfter('rotating-9999')).toBeGreaterThan(0);
  });
});
