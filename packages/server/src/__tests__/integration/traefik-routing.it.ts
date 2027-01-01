/**
 * Routing against a REAL Traefik binary, no Docker (hola#675).
 *
 * The renderer's unit tests (routing/upload-lane.test.ts) prove what dynamic.yml SAYS; only
 * Traefik can say what it DOES with it. The upload lane (spec 015) carried no traffic until a
 * real binary showed that Traefik matches an HTTPS router's Host on the TLS SNI before any
 * TCP passthrough router, so a declaring host whose routers stayed on `websecure` was served
 * there and never reached the lane (fixed in 0cb26fb). This suite runs the pinned binary on
 * loopback against
 *  - the renderer's own dynamic.yml (RealRoutingService), with only the upstream URLs pointed
 *    at local stand-ins, and the `websecure` + `uploads` entrypoints exactly as the platform
 *    compose file defines them (only websecure's address moves to a free loopback port, and
 *    the ACME resolver is dropped: Traefik serves its default certificate). It asserts, from
 *    Traefik's own access log, which entry point and router served each host, and that the
 *    client's own address survives the lane hop (PROXY protocol v2);
 *  - the contract channel gateway (hola#660): the compose file's `contracts` command, run as
 *    written (heredoc and all) with its file path, listen address and upstream pointed at
 *    local stand-ins, forwards `/api/contracts/` and nothing else.
 *
 * Not part of the default suite. Needs `TRAEFIK_BIN`, the binary
 * `packages/server/scripts/fetch-traefik.sh` fetches and checksum-verifies; it fails (does
 * not skip) without one. Run with `bun run test:traefik`. The upload lane listens on its
 * production address (127.0.0.1:8443), which must be free.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { connect as netConnect } from 'node:net';
import { connect as tlsConnect } from 'node:tls';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse as parseYAML, stringify as stringifyYAML } from 'yaml';

import { RealRoutingService, UPLOAD_LANE_ADDRESS, UPLOAD_LANE_ENTRYPOINT } from '../../services/core/routing';
import { MockStorageService } from '../../services/core/storage';

const TRAEFIK_BIN = process.env.TRAEFIK_BIN ?? '';
const COMPOSE = parseYAML(readFileSync(join(import.meta.dir, '../../../../compose/docker-compose.yml'), 'utf8')) as {
  services: Record<string, { image: string; command: string[] }>;
};
const BASE = 'local.hola';

// ---------------------------------------------------------------- stand-ins

interface Backend {
  name: string;
  url: string;
  paths: string[];
  stop: () => void;
}

/** An upstream that answers 200 with its own name for every path and records each path. */
function backend(name: string): Backend {
  const paths: string[] = [];
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(req) {
      const u = new URL(req.url);
      paths.push(u.pathname + u.search);
      return new Response(`backend=${name}\n`);
    },
  });
  return { name, url: `http://127.0.0.1:${server.port}`, paths, stop: () => server.stop(true) };
}

async function freePort(): Promise<number> {
  const s = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response() });
  const port = s.port as number;
  s.stop(true);
  return port;
}

interface RawResponse {
  status: number;
  body: string;
  /** The client side of the connection, as the client saw it. */
  localPort: number;
}

/** One HTTP/1.1 request over a fresh connection, path sent verbatim (no client-side normalization). */
function rawRequest(port: number, host: string, path: string, sni?: string): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    const onConnect = () => {
      localPort = socket.localPort ?? 0;
      socket.write(`GET ${path} HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\n\r\n`);
    };
    let localPort = 0;
    const socket = sni
      ? tlsConnect(
          { host: '127.0.0.1', port, servername: sni, rejectUnauthorized: false, ALPNProtocols: ['http/1.1'] },
          onConnect,
        )
      : netConnect({ host: '127.0.0.1', port }, onConnect);
    let data = '';
    socket.setEncoding('utf8');
    socket.setTimeout(10_000, () => socket.destroy(new Error(`timeout: ${host}${path}`)));
    socket.on('data', (chunk: string) => (data += chunk));
    socket.on('error', reject);
    socket.on('close', () => {
      const m = data.match(/^HTTP\/1\.[01] (\d{3})/);
      if (!m) return reject(new Error(`no HTTP response for ${host}${path}: ${JSON.stringify(data.slice(0, 200))}`));
      resolve({ status: Number(m[1]), body: data.slice(data.indexOf('\r\n\r\n') + 4), localPort });
    });
  });
}

async function until<T>(what: string, probe: () => Promise<T | undefined>, ms = 20_000): Promise<T> {
  const deadline = Date.now() + ms;
  let last: unknown;
  while (Date.now() < deadline) {
    try {
      const v = await probe();
      if (v !== undefined) return v;
    } catch (error) {
      last = error;
    }
    await Bun.sleep(200);
  }
  throw new Error(`timed out waiting for ${what}${last ? `: ${String(last)}` : ''}`);
}

/** `${VAR:-default}` -> `default`, as compose expands it with VAR unset. */
function composeDefaults(flag: string): string {
  return flag.replace(/\$\{[A-Z0-9_]+:-([^}]*)\}/g, '$1');
}

function spawnTraefik(args: string[], name: string, dir: string): ReturnType<typeof Bun.spawn> {
  return Bun.spawn(args, {
    stdout: Bun.file(join(dir, `${name}.out.log`)),
    stderr: Bun.file(join(dir, `${name}.err.log`)),
  });
}

// ---------------------------------------------------------------- shared setup

const work = mkdtempSync(join(tmpdir(), 'hola-traefik-'));
const procs: Array<ReturnType<typeof Bun.spawn>> = [];
const backends: Backend[] = [];

beforeAll(() => {
  if (!TRAEFIK_BIN || !existsSync(TRAEFIK_BIN)) {
    throw new Error('TRAEFIK_BIN must name the pinned Traefik binary (packages/server/scripts/fetch-traefik.sh)');
  }
});

afterAll(async () => {
  for (const p of procs) p.kill();
  await Promise.all(procs.map((p) => p.exited));
  for (const b of backends) b.stop();
  if (process.env.KEEP !== '1') rmSync(work, { recursive: true, force: true });
});

test('the binary is the version the platform stack runs', () => {
  const out = Bun.spawnSync([TRAEFIK_BIN, 'version']).stdout.toString();
  const version = out.match(/^Version:\s+(\S+)/m)?.[1];
  expect(`traefik:v${version}`).toBe(COMPOSE.services.traefik.image.split('@')[0]!);
  expect(COMPOSE.services.contracts.image).toBe(COMPOSE.services.traefik.image);
});

// ---------------------------------------------------------------- ingress + upload lane

describe("ingress: the renderer's dynamic.yml on the platform entrypoints", () => {
  const up: Record<string, Backend> = {};
  let websecure = 0;
  const accessLog = join(work, 'ingress-access.json');

  interface AccessEntry {
    entryPointName?: string;
    RouterName?: string;
    RequestHost?: string;
    RequestPath?: string;
    ClientPort?: string;
    DownstreamStatus?: number;
  }

  /** The access-log line Traefik wrote for the request a client sent from `localPort`. */
  async function served(r: RawResponse, path: string): Promise<AccessEntry> {
    return until(
      `access log for ${path}`,
      async () => {
        if (!existsSync(accessLog)) return undefined;
        const entries = readFileSync(accessLog, 'utf8')
          .split('\n')
          .filter(Boolean)
          .map((l) => JSON.parse(l) as AccessEntry);
        // On the lane the client port arrives via PROXY v2; on websecure it is the TCP peer.
        return entries.find((e) => e.RequestPath === path && e.ClientPort === String(r.localPort));
      },
      3_000,
    );
  }

  const get = (host: string, path: string) => rawRequest(websecure, `${host}.${BASE}`, path, `${host}.${BASE}`);

  beforeAll(async () => {
    for (const n of ['immich', 'paperless', 'gitea', 'authentik']) backends.push((up[n] = backend(n)));

    // The renderer's output, for a plain declaring host, a forward-auth gated declaring host
    // (outpost + bypass routers) and a host that did not declare.
    const storage = new MockStorageService();
    const routing = new RealRoutingService(storage, {
      baseDomain: BASE,
      uploadLane: true,
      uploadLaneReadTimeout: '3600s',
    });
    await routing.activateRoute({
      ...routing.generateRule({ deploymentId: 'immich-a', appName: 'immich', port: 2283 }),
      largeUploads: true,
    });
    await routing.activateRoute({
      ...routing.generateRule({ deploymentId: 'paperless-a', appName: 'paperless', port: 8000 }),
      largeUploads: true,
      forwardAuth: { name: 'ak-paperless-a', outpostUrl: 'http://authentik-server:9000', bypassPaths: ['/api/'] },
    });
    await routing.activateRoute(routing.generateRule({ deploymentId: 'gitea-a', appName: 'gitea', port: 3000 }));
    const dynamic = parseYAML(await storage.readFileAsString('runtime/traefik/dynamic.yml'));

    // Point ONLY the upstream URLs at the stand-ins; every router, entry point, rule, TLS
    // option, middleware chain and TCP passthrough stays exactly as rendered.
    const upstream: Record<string, Backend> = {
      'immich-a': up.immich,
      'paperless-a': up.paperless,
      'gitea-a': up.gitea,
      'authentik-server': up.authentik,
    };
    const repoint = (raw: string): string => {
      const u = new URL(raw);
      const b = upstream[u.hostname];
      if (!b) throw new Error(`no stand-in for upstream ${raw}`);
      return b.url + u.pathname.replace(/^\/$/, '') + u.search;
    };
    for (const svc of Object.values(dynamic.http.services) as Array<{
      loadBalancer: { servers: Array<{ url: string }> };
    }>) {
      for (const s of svc.loadBalancer.servers) s.url = repoint(s.url);
    }
    const fa = dynamic.http.middlewares['ak-paperless-a'].forwardAuth as { address: string };
    fa.address = repoint(fa.address);
    const providers = join(work, 'ingress-dynamic');
    Bun.spawnSync(['mkdir', '-p', providers]);
    writeFileSync(join(providers, 'dynamic.yml'), stringifyYAML(dynamic));

    // The platform's own entry point definitions (compose `traefik` command): websecure and
    // the upload lane, minus the ACME resolver; websecure moves to a free loopback port.
    const flags = COMPOSE.services.traefik.command.map(composeDefaults);
    const lane = flags.filter(
      (f) => f.startsWith(`--entrypoints.${UPLOAD_LANE_ENTRYPOINT}.`) && !f.includes('.certresolver='),
    );
    expect(lane).toContain(`--entrypoints.${UPLOAD_LANE_ENTRYPOINT}.address=${UPLOAD_LANE_ADDRESS}`);
    expect(lane.some((f) => f.includes('.proxyProtocol.trustedIPs='))).toBe(true);
    expect(flags).toContain('--entrypoints.websecure.address=:443');
    websecure = await freePort();

    procs.push(
      spawnTraefik(
        [
          TRAEFIK_BIN,
          `--entrypoints.websecure.address=127.0.0.1:${websecure}`,
          ...lane,
          `--providers.file.directory=${providers}`,
          '--accesslog=true',
          '--accesslog.format=json',
          `--accesslog.filepath=${accessLog}`,
          '--log.level=ERROR',
          '--global.checknewversion=false',
          '--global.sendanonymoususage=false',
        ],
        'ingress',
        work,
      ),
    );
    await until('ingress traefik to serve gitea', async () =>
      (await get('gitea', '/')).status === 200 ? true : undefined,
    );
  });

  test('a host that did not declare largeUploads is served on websecure', async () => {
    const r = await get('gitea', '/ready');
    expect(r.status).toBe(200);
    expect(r.body).toContain('backend=gitea');
    const e = await served(r, '/ready');
    expect(e.entryPointName).toBe('websecure');
    expect(e.RouterName).toBe('gitea-a@file');
  });

  test('a declaring host is served on the upload lane, with the client address carried through', async () => {
    const r = await get('immich', '/api/assets');
    expect(r.status).toBe(200);
    expect(r.body).toContain('backend=immich');
    // Found by the client's OWN source port: on the lane, Traefik only knows it from the
    // PROXY v2 header the passthrough sent, so a match proves the address survived the hop.
    const e = await served(r, '/api/assets');
    expect(e.entryPointName).toBe(UPLOAD_LANE_ENTRYPOINT);
    expect(e.RouterName).toBe('immich-a@file');
  });

  test('a gated declaring host: app, bypass and outpost routers all serve on the lane', async () => {
    const authBefore = up.authentik.paths.length;

    const app = await get('paperless', '/documents');
    expect(app.status).toBe(200);
    expect(app.body).toContain('backend=paperless');
    expect(up.authentik.paths.slice(authBefore)).toEqual(['/outpost.goauthentik.io/auth/traefik']);
    expect((await served(app, '/documents')).entryPointName).toBe(UPLOAD_LANE_ENTRYPOINT);

    const bypass = await get('paperless', '/api/upload');
    expect(bypass.status).toBe(200);
    expect(bypass.body).toContain('backend=paperless');
    expect(up.authentik.paths.length).toBe(authBefore + 1); // no forward-auth call
    const be = await served(bypass, '/api/upload');
    expect(be.entryPointName).toBe(UPLOAD_LANE_ENTRYPOINT);
    expect(be.RouterName).toBe('paperless-a-bypass-0@file');

    const outpost = await get('paperless', '/outpost.goauthentik.io/start');
    expect(outpost.status).toBe(200);
    expect(outpost.body).toContain('backend=authentik');
    const oe = await served(outpost, '/outpost.goauthentik.io/start');
    expect(oe.entryPointName).toBe(UPLOAD_LANE_ENTRYPOINT);
    expect(oe.RouterName).toBe('paperless-a-ak-outpost@file');
  });
});

// ---------------------------------------------------------------- contract gateway

describe('contract channel gateway (hola#660): forwards /api/contracts/ only', () => {
  let api: Backend;
  let port = 0;
  const get = (path: string) => rawRequest(port, 'hola-server:3001', path);

  beforeAll(async () => {
    api = backend('api');
    backends.push(api);
    port = await freePort();
    const routesFile = join(work, 'contracts.yml');

    // The service's own command, run as written; only what cannot exist off-platform moves.
    let script = COMPOSE.services.contracts.command.join('\n');
    const swap = (from: string, to: string) => {
      const n = script.split(from).length - 1;
      if (n === 0) throw new Error(`the contracts command no longer contains ${JSON.stringify(from)}`);
      script = script.split(from).join(to);
    };
    swap('/tmp/contracts.yml', routesFile);
    swap('http://hola-api:3001', api.url);
    swap('--entrypoints.contracts.address=:3001', `--entrypoints.contracts.address=127.0.0.1:${port}`);
    swap('exec traefik ', 'exec "$TRAEFIK_BIN" --global.checknewversion=false --global.sendanonymoususage=false ');

    procs.push(
      Bun.spawn(['/bin/sh', '-c', script], {
        env: { ...process.env, TRAEFIK_BIN },
        stdout: Bun.file(join(work, 'contracts.out.log')),
        stderr: Bun.file(join(work, 'contracts.err.log')),
      }),
    );
    await until('contracts gateway to forward', async () =>
      (await get('/api/contracts/ping')).status === 200 ? true : undefined,
    );
  });

  test('a contract call is forwarded unchanged', async () => {
    const r = await get('/api/contracts/backup/prepare?deployment=x');
    expect(r.status).toBe(200);
    expect(r.body).toContain('backend=api');
    expect(api.paths).toContain('/api/contracts/backup/prepare?deployment=x');
  });

  test.each([
    '/api/deployments',
    '/api/contracts',
    '/healthz',
    '/',
    '/api/contracts/../deployments',
    '/api/contracts/%2e%2e/deployments',
    '/api/contracts/%2E%2E/%2E%2E/healthz',
  ])('%s is not forwarded', async (path) => {
    const before = api.paths.length;
    const r = await get(path);
    expect(r.status).not.toBe(200);
    expect(r.body).not.toContain('backend=api');
    expect(api.paths.length).toBe(before);
  });

  test('nothing outside /api/contracts/ ever reached the upstream', () => {
    // As the server routes it: by path segment, dot segments (plain or percent-encoded)
    // resolved. A `%2f` inside a segment is that segment's value, not a separator.
    expect(api.paths.length).toBeGreaterThan(0);
    for (const p of api.paths) expect(new URL(p, 'http://x').pathname.startsWith('/api/contracts/')).toBe(true);
  });
});
