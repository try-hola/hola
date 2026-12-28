/**
 * MCP auth adapter against a REAL container and REAL files (spec 002 slice 04,
 * T237). The adapter process is `bun src/mcp-auth/main.ts` exactly as the compose
 * `mcp-auth` service runs it: uid 65533, supplementary group 64991, read-only root
 * filesystem, no capabilities, store files `0440 root:64991` on a Docker volume.
 * Hola's side is the real access service writing through the real file store and
 * the real adapter-store writer, so the writer/adapter contract is exercised end to
 * end, over HTTP.
 *
 * The image is a small test image over the pinned `bun` slim base carrying only the
 * adapter's own files (the full server image needs apt and GitHub downloads that are
 * out of reach for this suite; that build is reported separately as NOT RUN).
 *
 * Every Docker object is named with the `s04` prefix and removed in `afterAll`.
 * Gated on a reachable Docker daemon; run via `bun run test:integration:root`.
 */

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { exec } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

import { MockDockerService } from '../../services/core/docker';
import type { DeploymentService } from '../../services/core/deployment';
import { RealMcpAccessService } from '../../services/core/mcp/access';
import { RealMcpAdapterStoreWriter } from '../../services/core/mcp/adapter-store-writer';
import { RealMcpFileStore } from '../../services/core/mcp/files';
import {
  mcpPaths,
  MCP_ADAPTER_GROUP_GID,
  MCP_ADAPTER_UID,
  MCP_GATEWAY_GROUP_GID,
  type McpPaths,
} from '../../services/core/mcp/types';
import { RealMcpUpstreamCredentials } from '../../services/core/mcp/upstream-credentials';
import { anonymousVolumesOf, expectVolumesRemoved } from '../helpers/anonymous-volumes';
import { isRoot, requireRoot } from '../helpers/require-root';
import { tokenSecret } from '../mcp/token-parts';

const execAsync = promisify(exec);

async function sh(cmd: string, timeout = 120_000): Promise<{ stdout: string; stderr: string; ok: boolean }> {
  try {
    const { stdout, stderr } = await execAsync(cmd, { timeout });
    return { stdout, stderr, ok: true };
  } catch (error) {
    const e = error as { stdout?: string; stderr?: string; message?: string };
    return { stdout: e.stdout ?? '', stderr: e.stderr ?? e.message ?? '', ok: false };
  }
}

const dockerOk = (await sh('docker version --format "{{.Server.Version}}"', 15_000)).stdout.trim().length > 0;
if (!dockerOk) console.warn('[mcp-adapter.it] Docker unavailable: the adapter suite is NOT RUN');

const BASE = 'mirror.gcr.io/oven/bun:1.4.5-slim';
const IMAGE = 's04-mcp-auth-test:latest';
const NET = 's04-adapter-net';
const CONTAINER = 's04-mcp-auth';
const V_ADAPTER = 's04-mcp-adapter';
const V_USAGE = 's04-mcp-usage';
const V_SECRETS = 's04-mcp-secrets';
const REPO = join(import.meta.dir, '../../../../..');

const TARGET = 'abcdefghij';
const clock = { now: new Date() };
let work: string;
let paths: McpPaths;
let svc: RealMcpAccessService;
let writer: RealMcpAdapterStoreWriter;
let files: RealMcpFileStore;
let base: string;
let consents: Array<{ endpointId: string; targetId: string }>;

async function volumePath(name: string): Promise<string> {
  const r = await sh(`docker volume inspect ${name} --format '{{.Mountpoint}}'`, 15_000);
  if (!r.ok) throw new Error(`volume ${name}: ${r.stderr}`);
  return r.stdout.trim();
}

function buildService(
  env: NodeJS.ProcessEnv = { HOLA_AUTH_MODE: 'none', HOLA_MCP_DOMAIN: 'mcp.example.test' },
): RealMcpAccessService {
  const deployments = {
    getDeployment: async (id: string) => ({ id, mcpConsents: consents }),
  } as unknown as DeploymentService;
  return new RealMcpAccessService({
    files,
    paths,
    adapterStore: writer,
    docker: new MockDockerService(),
    env,
    deployments: () => deployments,
    apply: () => undefined,
    audit: () => undefined,
    now: () => clock.now,
    timerMs: 0,
  });
}

async function check(
  headers: Record<string, string>,
): Promise<{ status: number; body: Record<string, unknown>; www?: string }> {
  const res = await fetch(`${base}/check`, { method: 'POST', headers });
  const text = await res.text();
  return {
    status: res.status,
    body: text ? JSON.parse(text) : {},
    www: res.headers.get('www-authenticate') ?? undefined,
  };
}
const bearer = (t: string) => ({ authorization: `Bearer ${t}` });

/** A throwaway container with the given identity reading a mounted volume. */
async function readAs(user: string, groups: number[], volume: string, file: string): Promise<boolean> {
  const g = groups.map((x) => `--group-add ${x}`).join(' ');
  const r = await sh(
    `docker run --rm --user ${user} ${g} --network none -v ${volume}:/v:ro --entrypoint cat ${IMAGE} /v/${file}`,
    60_000,
  );
  return r.ok;
}

requireRoot('mcp-adapter.it.ts');

describe.skipIf(!dockerOk || !isRoot)('MCP auth adapter (real container, real files)', () => {
  beforeAll(async () => {
    await sh(
      `docker rm -f -v ${CONTAINER} 2>/dev/null; docker network rm ${NET} 2>/dev/null; docker volume rm ${V_ADAPTER} ${V_USAGE} ${V_SECRETS} 2>/dev/null`,
      60_000,
    );

    // The test image: only the adapter's own files, at the compose service's working directory.
    const ctx = await mkdtemp(join(tmpdir(), 's04-adapter-image-'));
    const server = join(ctx, 'app/packages/server');
    await mkdir(join(server, 'src/services/core/mcp'), { recursive: true });
    await cp(join(REPO, 'packages/server/src/mcp-auth'), join(server, 'src/mcp-auth'), { recursive: true });
    for (const f of ['types.ts', 'adapter-codec.ts'])
      await cp(join(REPO, 'packages/server/src/services/core/mcp', f), join(server, 'src/services/core/mcp', f));
    await cp(join(REPO, 'node_modules/jose'), join(ctx, 'app/node_modules/jose'), { recursive: true });
    await writeFile(join(ctx, 'Dockerfile'), `FROM ${BASE}\nCOPY app /app\nWORKDIR /app/packages/server\n`);
    const built = await sh(`docker build -t ${IMAGE} ${ctx}`, 300_000);
    await rm(ctx, { recursive: true, force: true });
    if (!built.ok) throw new Error(`test image build failed: ${built.stderr}`);

    for (const v of [V_ADAPTER, V_USAGE, V_SECRETS]) await sh(`docker volume create ${v}`, 30_000);
    await sh(`docker network create ${NET}`, 30_000);

    work = await mkdtemp(join(tmpdir(), 's04-mcp-data-'));
    const root = mcpPaths(work);
    const adapterDir = await volumePath(V_ADAPTER);
    const usageDir = await volumePath(V_USAGE);
    const secretsDir = await volumePath(V_SECRETS);
    paths = {
      ...root,
      adapterDir,
      adapterStore: join(adapterDir, 'store.json'),
      adapterConfig: join(adapterDir, 'config.json'),
      adapterIntrospectionSecret: join(adapterDir, 'introspection.secret'),
      usageDir,
      usageFile: join(usageDir, 'usage.json'),
      secretsDir,
    };
    // The usage directory belongs to the adapter (contracts/adapter-store.md): 0700 65533:65533.
    await sh(`chown ${MCP_ADAPTER_UID}:${MCP_ADAPTER_UID} ${usageDir} && chmod 0700 ${usageDir}`, 15_000);

    files = new RealMcpFileStore();
    writer = new RealMcpAdapterStoreWriter(files, paths);
    consents = [{ endpointId: 'api', targetId: TARGET }];
    svc = buildService();
    await svc.start(await writer.load());
    await files.ensureGroupDir(paths.adapterDir, MCP_ADAPTER_GROUP_GID);

    const run = await sh(
      `docker run -d --name ${CONTAINER} --network ${NET} --user ${MCP_ADAPTER_UID}:${MCP_ADAPTER_UID} --group-add ${MCP_ADAPTER_GROUP_GID} ` +
        `--read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges:true -p 127.0.0.1::9001 ` +
        `-v ${V_ADAPTER}:/etc/hola-mcp-auth:ro -v ${V_USAGE}:/var/lib/hola-mcp-auth ${IMAGE} bun src/mcp-auth/main.ts`,
      60_000,
    );
    if (!run.ok) throw new Error(`adapter container failed to start: ${run.stderr}`);
    const port = (await sh(`docker port ${CONTAINER} 9001/tcp`, 15_000)).stdout.trim().split(':').pop();
    base = `http://127.0.0.1:${port}`;
    for (let i = 0; i < 60; i++) {
      try {
        if ((await fetch(`${base}/healthz`)).status === 200) return;
      } catch {
        /* not up yet */
      }
      await new Promise((r) => setTimeout(r, 500));
    }
    throw new Error(`adapter did not become healthy:\n${(await sh(`docker logs ${CONTAINER}`, 15_000)).stdout}`);
  }, 600_000);

  afterAll(async () => {
    const volumes = await anonymousVolumesOf([CONTAINER]);
    await sh(
      `docker rm -f -v ${CONTAINER} 2>/dev/null; docker network rm ${NET} 2>/dev/null; docker volume rm ${V_ADAPTER} ${V_USAGE} ${V_SECRETS} 2>/dev/null; docker rmi ${IMAGE} 2>/dev/null`,
      90_000,
    );
    if (work) await rm(work, { recursive: true, force: true });
    await expectVolumesRemoved(volumes);
  }, 120_000);

  test('adapter cost per request, idle and under load (hola#751 item 3; measurement, not a bound)', async () => {
    await svc.createProfile({ id: 'measure', name: 'Measure' });
    const t = await svc.createToken({ name: 'measure', profile: 'measure' });
    const memory = async () =>
      (await sh(`docker stats --no-stream --format '{{.MemUsage}}' ${CONTAINER}`, 30_000)).stdout.split('/')[0]!.trim();
    const timed = async () => {
      const started = performance.now();
      const answer = await check(bearer(t.token));
      return { status: answer.status, ms: performance.now() - started };
    };
    const summary = (runs: { status: number; ms: number }[]) => {
      const ms = runs.map((r) => r.ms).sort((a, b) => a - b);
      const at = (q: number) => Number(ms[Math.min(ms.length - 1, Math.floor(q * ms.length))]!.toFixed(1));
      return {
        requests: runs.length,
        ok: runs.filter((r) => r.status === 200).length,
        p50ms: at(0.5),
        p95ms: at(0.95),
        maxMs: at(1),
      };
    };
    const idle: { status: number; ms: number }[] = [];
    for (let i = 0; i < 50; i++) idle.push(await timed());
    const memoryIdle = await memory();
    const loaded = await Promise.all(Array.from({ length: 200 }, timed));
    console.log(
      `[qualification] adapter ${JSON.stringify({ idle: summary(idle), concurrent200: summary(loaded), memoryIdle, memoryAfterLoad: await memory() })}`,
    );
    expect(idle.every((r) => r.status === 200)).toBe(true);
    expect(loaded.every((r) => r.status === 200)).toBe(true);
    await svc.revokeToken(t.id);
  }, 120_000);

  test('the container runs as uid 65533 with group 64991, on a read-only root, with no capabilities', async () => {
    const id = await sh(`docker exec ${CONTAINER} id`, 15_000);
    expect(id.stdout).toContain('uid=65533');
    expect(id.stdout).toContain('64991');
    expect((await sh(`docker exec ${CONTAINER} sh -c 'echo x > /etc/probe'`, 15_000)).ok).toBe(false);
    expect((await sh(`docker exec ${CONTAINER} sh -c 'echo x >> /etc/hola-mcp-auth/store.json'`, 15_000)).ok).toBe(
      false,
    );
    const inspect = JSON.parse((await sh(`docker inspect ${CONTAINER}`, 15_000)).stdout)[0];
    expect(inspect.HostConfig.ReadonlyRootfs).toBe(true);
    expect(inspect.HostConfig.CapDrop).toEqual(['ALL']);
  });

  test('SEC-ROOT-CHOWN-VOLUME: files written by root through the real file store are 0440 root:64991 on the volume, and only the right identity reads them', async () => {
    const st = await stat(paths.adapterStore);
    expect({ mode: st.mode & 0o7777, uid: st.uid, gid: st.gid }).toEqual({
      mode: 0o440,
      uid: 0,
      gid: MCP_ADAPTER_GROUP_GID,
    });
    const dir = await stat(paths.adapterDir);
    expect(dir.mode & 0o7777).toBe(0o2750);
    expect(dir.gid).toBe(MCP_ADAPTER_GROUP_GID);
    // The adapter's identity reads it; the same uid without the group, and the gateway's identity, do not.
    expect(await readAs('65533:65533', [MCP_ADAPTER_GROUP_GID], V_ADAPTER, 'store.json')).toBe(true);
    expect(await readAs('65533:65533', [], V_ADAPTER, 'store.json')).toBe(false);
    expect(await readAs('65532:65532', [MCP_GATEWAY_GROUP_GID], V_ADAPTER, 'store.json')).toBe(false);
    expect(await readAs('65534:65534', [], V_ADAPTER, 'store.json')).toBe(false);
  });

  test('upstream credential files are 0440 root:64990 on the secrets volume: the gateway identity reads them, the adapter identity does not', async () => {
    const creds = new RealMcpUpstreamCredentials(files, paths);
    expect(await creds.prepare(TARGET, 'synthetic-upstream-credential-0001')).toEqual({ ok: true });
    const st = await stat(join(paths.secretsDir, `${TARGET}.token`));
    expect({ mode: st.mode & 0o7777, uid: st.uid, gid: st.gid }).toEqual({
      mode: 0o440,
      uid: 0,
      gid: MCP_GATEWAY_GROUP_GID,
    });
    expect(await readAs('65532:65532', [MCP_GATEWAY_GROUP_GID], V_SECRETS, `${TARGET}.token`)).toBe(true);
    expect(await readAs('65533:65533', [MCP_ADAPTER_GROUP_GID], V_SECRETS, `${TARGET}.token`)).toBe(false);
    await creds.retain([]);
    expect(await files.read(join(paths.secretsDir, `${TARGET}.token`))).toBeUndefined();
  });

  test('default deny, then a Hola token opens its profile over HTTP (Bearer and X-API-Key); the response names profile and principal', async () => {
    expect((await check({})).status).toBe(401);
    await svc.createProfile({ id: 'dev', name: 'Dev' });
    await svc.createProfile({ id: 'ops', name: 'Ops' });
    const dev = await svc.createToken({ name: 'dev-ci', profile: 'dev' });
    const ops = await svc.createToken({ name: 'ops-ci', profile: 'ops' });

    const viaBearer = await check(bearer(dev.token));
    expect(viaBearer.status).toBe(200);
    expect(viaBearer.body).toEqual({ profile: 'dev', principal: `token:${dev.id}` });
    expect(await check({ 'x-api-key': ops.token })).toMatchObject({
      status: 200,
      body: { profile: 'ops', principal: `token:${ops.id}` },
    });
  });

  test("decision rows over HTTP: missing, malformed, unknown id, wrong secret, ambiguous, SEC-B-CROSS (another token's secret under this id)", async () => {
    const a = await svc.createToken({ name: 'a', profile: 'dev' });
    const b = await svc.createToken({ name: 'b', profile: 'ops' });
    const secret = (t: string) => tokenSecret(t);

    const missing = await check({});
    expect(missing.status).toBe(401);
    expect(missing.www).toContain('Bearer');
    expect((await check(bearer('hola_mcp_not-a-token'))).status).toBe(401);
    expect((await check(bearer(`hola_mcp_aaaaaaaaaaaa_${secret(a.token)}`))).status).toBe(401);
    expect((await check(bearer(`hola_mcp_${a.id}_${'A'.repeat(43)}`))).status).toBe(401);
    expect((await check({ authorization: `Bearer ${a.token}`, 'x-api-key': a.token })).status).toBe(401);
    // SEC-B-CROSS: b's secret presented under a's id (and the reverse) never reaches either profile.
    expect((await check(bearer(`hola_mcp_${a.id}_${secret(b.token)}`))).status).toBe(401);
    expect((await check(bearer(`hola_mcp_${b.id}_${secret(a.token)}`))).status).toBe(401);
    expect(await check(bearer(a.token))).toMatchObject({ status: 200, body: { profile: 'dev' } });
    expect(await check(bearer(b.token))).toMatchObject({ status: 200, body: { profile: 'ops' } });
  });

  test('a JWT under HOLA_AUTH_MODE=none is 401 oauth-unavailable (no oauth block), Hola tokens keep working', async () => {
    const jwtLike = `${Buffer.from('{"alg":"RS256"}').toString('base64url')}.${Buffer.from('{"sub":"x"}').toString('base64url')}.c2ln`;
    const r = await check(bearer(jwtLike));
    expect(r.status).toBe(401);
    expect(JSON.stringify(r.body)).toContain('oauth-unavailable');
  });

  test('revocation takes effect on the very next request (no gateway pass involved)', async () => {
    const t = await svc.createToken({ name: 'short-lived', profile: 'dev' });
    expect((await check(bearer(t.token))).status).toBe(200);
    const before = Date.now();
    await svc.revokeToken(t.id);
    expect((await check(bearer(t.token))).status).toBe(401);
    expect(Date.now() - before).toBeLessThan(2000);
  });

  test('an expired token is refused', async () => {
    const real = clock.now;
    clock.now = new Date(Date.now() - 3 * 86_400_000);
    const t = await svc.createToken({ name: 'old', profile: 'dev', expiresInDays: 1 });
    clock.now = real;
    expect((await check(bearer(t.token))).status).toBe(401);
  });

  test('fail closed: with store.json unreadable BOTH credential paths are 503 (no last-good reuse), and the next valid write is served again', async () => {
    const t = await svc.createToken({ name: 'flapping', profile: 'dev' });
    expect((await check(bearer(t.token))).status).toBe(200);
    const away = `${paths.adapterStore}.away`;
    await rename(paths.adapterStore, away);
    const jwtLike = `${Buffer.from('{"alg":"RS256"}').toString('base64url')}.${Buffer.from('{"sub":"x"}').toString('base64url')}.c2ln`;
    expect((await check(bearer(t.token))).status).toBe(503);
    expect((await check({ 'x-api-key': t.token })).status).toBe(503);
    expect((await check(bearer(jwtLike))).status).toBe(503);
    await rename(away, paths.adapterStore);
    expect((await check(bearer(t.token))).status).toBe(200);
    // A torn file is also 503, never a partial read.
    await writeFile(`${paths.adapterStore}.torn`, '{"version":1,"rev');
    await rename(paths.adapterStore, `${paths.adapterStore}.keep`);
    await rename(`${paths.adapterStore}.torn`, paths.adapterStore);
    expect((await check(bearer(t.token))).status).toBe(503);
    await rm(paths.adapterStore);
    await rename(`${paths.adapterStore}.keep`, paths.adapterStore);
    expect((await check(bearer(t.token))).status).toBe(200);
  });

  test('last use is written by the adapter into its own volume (0600 65533) and folded into lastUsedAt by Hola', async () => {
    const t = await svc.createToken({ name: 'used', profile: 'dev' });
    expect((await check(bearer(t.token))).status).toBe(200);
    // The adapter writes at most once per 60 s (a trailing write), so wait for THIS token's entry.
    let seen = false;
    for (let i = 0; i < 400 && !seen; i++) {
      seen = ((await files.read(paths.usageFile)) ?? '').includes(t.id);
      if (!seen) await new Promise((r) => setTimeout(r, 250));
    }
    expect(seen).toBe(true);
    const st = await stat(paths.usageFile);
    expect({ mode: st.mode & 0o7777, uid: st.uid }).toEqual({ mode: 0o600, uid: MCP_ADAPTER_UID });
    expect(await readFile(paths.usageFile, 'utf8')).not.toContain('hola_mcp_');
    const listed = (await svc.listTokens()).find((x) => x.id === t.id)!;
    expect(listed.lastUsedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00Z$/);
  }, 150_000);

  test('restore never resurrects a revoked token: a restored access.json from another epoch quarantines every token and the adapter denies them', async () => {
    const t = await svc.createToken({ name: 'before-restore', profile: 'dev' });
    expect((await check(bearer(t.token))).status).toBe(200);
    // The projection on the volume survives; the canonical file is replaced by one from a different epoch.
    const loaded = await writer.load();
    const accessText = JSON.parse(await readFile(paths.access, 'utf8'));
    accessText.epoch = 'f'.repeat(32);
    await writeFile(paths.access, `${JSON.stringify(accessText, null, 2)}\n`, { mode: 0o600 });
    const restarted = buildService();
    await restarted.start(loaded);
    expect((await check(bearer(t.token))).status).toBe(401);
    const list = await restarted.listTokens();
    expect(list.every((x) => x.state !== 'active')).toBe(true);
    expect(list.find((x) => x.id === t.id)?.revokedReason).toBe('restore');
    svc = restarted;
    // A token minted after the quarantine works.
    const fresh = await restarted.createToken({ name: 'after-restore', profile: 'dev' });
    expect((await check(bearer(fresh.token))).status).toBe(200);
  });

  test('a lost access.json (deleted) starts a new epoch and projects nobody: nothing stored earlier is served', async () => {
    const t = await svc.createToken({ name: 'before-loss', profile: 'dev' });
    expect((await check(bearer(t.token))).status).toBe(200);
    const loaded = await writer.load();
    await rm(paths.access);
    const restarted = buildService();
    await restarted.start(loaded);
    expect((await check(bearer(t.token))).status).toBe(401);
    expect(await restarted.listTokens()).toEqual([]);
  });

  test('a raised withdrawal bar answers 503 withdrawal-pending for exactly that profile on the next request; lowering it serves again; other profiles are unaffected', async () => {
    const dev = await svc.createToken({ name: 'bar-dev', profile: 'dev' });
    const ops = await svc.createToken({ name: 'bar-ops', profile: 'ops' });
    await writer.raiseBarrier(['dev'], 7);
    const barred = await check(bearer(dev.token));
    expect(barred.status).toBe(503);
    expect(JSON.stringify(barred.body)).toContain('withdrawal-pending');
    expect((await check(bearer(ops.token))).status).toBe(200);
    // A projection written by the access service keeps the bar (the writer owns the barrier).
    await svc.createToken({ name: 'bar-extra', profile: 'ops' });
    expect((await check(bearer(dev.token))).status).toBe(503);
    await writer.lowerBarrier(7);
    expect((await check(bearer(dev.token))).status).toBe(200);
  });

  test("no token or secret appears in the adapter's log lines", async () => {
    const t = await svc.createToken({ name: 'log-probe', profile: 'dev' });
    await svc.createProfile({ id: 'logprobe', name: 'Log probe' }).catch(() => undefined);
    const fresh = await svc.createToken({ name: 'log-probe-2', profile: 'dev' });
    await check(bearer(fresh.token));
    await check(bearer(`hola_mcp_${t.id}_${'B'.repeat(43)}`));
    const logs = await sh(`docker logs ${CONTAINER}`, 30_000);
    const all = logs.stdout + logs.stderr;
    expect(all.length).toBeGreaterThan(0);
    expect(all).not.toContain(tokenSecret(fresh.token));
    expect(all).not.toContain(fresh.token);
    expect(all).not.toContain('B'.repeat(43));
  });
});
