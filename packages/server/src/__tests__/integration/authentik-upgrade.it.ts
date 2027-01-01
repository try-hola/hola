/* eslint-disable @typescript-eslint/no-explicit-any -- raw JSON from the Authentik API */
/**
 * The Authentik upgrade walk against real Docker (#862): a seeded install of the previous
 * release (Authentik 2025.10.4) is stepped by the real `scripts/authentik-upgrade.sh`
 * through every release line in `authentik-upgrade-path.json` to the pinned 2026.11.1, and
 * nothing seeded may be lost on the way.
 *
 * The stack is the shipped Compose file, run from a copy of the compose bundle in a temp
 * directory under its own Compose project. The "previous release" bundle is that same file
 * with the Authentik images set to the path file's first step and `authentik-media` mounted
 * at `/media`, as releases up to 0.11.0-rc.28 shipped it, and without the path file and the
 * script, which those releases did not ship. The seed is made through the Authentik API and,
 * for everything Hola owns, through Hola's own provisioner, the way a running Hola makes it.
 *
 * The cases run in order on one stack:
 *  1. seed 2025.10.4 and measure it (the same checks later cases repeat);
 *  2. `--plan` reports the walk, through the parser `hola update` uses;
 *  3. the walk: every step in order, the mandatory backup first;
 *  4. on 2026.11.1 everything seeded is there with the same identifiers, a pre-2026.5 OAuth2
 *     provider keeps every grant type and signs a user in (authorization code + PKCE), the
 *     provisioner's scoped token still works, the LDAP outpost binds and searches, and
 *     the provisioner converges without creating anything new;
 *  5. two provisioner assumptions first measured on 2025.10 still hold on 2026.11.1;
 *  6. rollback: the backup the walk took is restored onto 2025.10.4 by running the commands
 *     in docs/DISASTER_RECOVERY.md, "Rolling back a failed Authentik upgrade";
 *  7. resume: from that rolled-back install, a step is killed mid-migration, the pinned
 *     release refuses the half-walked database, and a re-run of the script completes.
 *
 * Fixed names: the Compose file names its containers (`authentik-postgres`, …) and its
 * networks (`hola`, `hola-identity`), so the suite refuses to start where another stack
 * already holds one of them, and removes only what carries its own Compose project label.
 *
 * Without Docker it does not skip: the prerequisite case fails. It is not in
 * `test:integration`; `.github/workflows/authentik-upgrade.yml` runs it on its own (about
 * 2 GB of image pulls and two walks of six steps). Linux only: the suite reaches the
 * containers at their bridge addresses.
 */

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { randomBytes } from 'node:crypto';
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';

import {
  authentikPlanCmd,
  BUNDLE_BACKUP_MARKER,
  lastMarker,
  parseAuthentikPlan,
  saveOutgoingBundleCmd,
  AUTHENTIK_BACKUP_MARKER,
} from '../../../../cli/src/commands/update/authentik-step';
import type { AuthConfig } from '../../config/auth';
import { PROVISIONER_PERMISSIONS, RealAuthentikProvisionerService } from '../../services/core/provisioner';
import { AUTHENTIK_LDAP_IMAGE, AUTHENTIK_SERVER_IMAGE } from '../helpers/authentik-image';
import { authorize, claims, type PkceContext } from '../helpers/authentik-pkce';
import { ldapBindAndSearch, type LdapProbeResult } from '../helpers/ldap-probe';
import { forwardTcp, type TcpForward } from '../helpers/tcp-forward';

// --- The bundle --------------------------------------------------------------------------

const COMPOSE_DIR = join(import.meta.dir, '../../../../compose');
const DR_DOC = join(import.meta.dir, '../../../../../docs/DISASTER_RECOVERY.md');

interface PathStep {
  line: string;
  version: string;
  server: string;
  ldap: string;
}
const PATH = JSON.parse(readFileSync(join(COMPOSE_DIR, 'authentik-upgrade-path.json'), 'utf8')) as {
  steps: PathStep[];
};
const FIRST = PATH.steps[0]!;
const TARGET = PATH.steps[PATH.steps.length - 1]!;
/** What the script runs for a 2025.10.4 database: its own line again, then every later line. */
const WALK = PATH.steps.map((s) => s.version);
/** The step the resume case interrupts: 2026.2, the first line after the 2025.12 RBAC migrations. */
const KILL_AT = PATH.steps.find((s) => s.line === '2026.2')!.version;

const PROJECT = 'hola-akup-it';
const FIXED_CONTAINERS = [
  'authentik-postgres',
  'authentik-server',
  'authentik-worker',
  'authentik-ldap',
  'hola-server',
];
const FIXED_NETWORKS = ['hola', 'hola-identity'];
const PLATFORM_NETWORK = 'hola';
const BASE_DN = 'dc=hola,dc=internal';

const BOOTSTRAP_TOKEN = randomBytes(32).toString('hex');
const USER_PASSWORD = `Up-${randomBytes(12).toString('hex')}`;
const ENV: Record<string, string> = {
  HOLA_AUTH_MODE: 'authentik',
  COMPOSE_PROFILES: 'authentik',
  AUTHENTIK_PG_PASS: randomBytes(16).toString('hex'),
  AUTHENTIK_SECRET_KEY: randomBytes(40).toString('hex'),
  AUTHENTIK_BOOTSTRAP_PASSWORD: randomBytes(16).toString('hex'),
  AUTHENTIK_BOOTSTRAP_TOKEN: BOOTSTRAP_TOKEN,
  AUTHENTIK_BOOTSTRAP_EMAIL: 'akadmin@upgrade.test',
};

// A 1x1 PNG: the media file the seed uploads as an application icon.
const ICON = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64',
);

/** The grant types Authentik 2026.5's migration gives a provider that existed before it
 * (`providers/oauth2/migrations/0032_oauth2provider_grant_types.py`, every type 2026.5 had;
 * the release note: "Existing providers default to having all grant types enabled"). */
const PRE_2026_5_GRANT_TYPES = [
  'authorization_code',
  'client_credentials',
  'hybrid',
  'implicit',
  'password',
  'refresh_token',
  'urn:ietf:params:oauth:grant-type:device_code',
];

function replaceExactly(text: string, from: string, to: string, count: number, what: string): string {
  const found = text.split(from).length - 1;
  if (found !== count) throw new Error(`${what}: expected ${count} occurrence(s) of "${from}", found ${found}`);
  return text.split(from).join(to);
}

/** The shipped Compose file as the previous release (Authentik 2025.10) shipped it. */
function previousReleaseCompose(): string {
  let text = readFileSync(join(COMPOSE_DIR, 'docker-compose.yml'), 'utf8');
  text = replaceExactly(text, AUTHENTIK_SERVER_IMAGE, FIRST.server, 2, 'docker-compose.yml server and worker pins');
  text = replaceExactly(text, AUTHENTIK_LDAP_IMAGE, FIRST.ldap, 1, 'docker-compose.yml LDAP outpost pin');
  text = replaceExactly(
    text,
    '- authentik-media:/data/media',
    '- authentik-media:/media',
    2,
    'docker-compose.yml media mounts',
  );
  return text;
}

/** Copy the compose bundle (what cli-release ships: no `*.selftest.sh`) into `dir`. */
function writeBundle(dir: string, release: 'previous' | 'current'): void {
  mkdirSync(join(dir, 'scripts'), { recursive: true });
  for (const f of ['docker-compose.build.yml', 'docker-compose.dev.yml', 'docker-compose.dns01.yml', '.env.example']) {
    if (existsSync(join(COMPOSE_DIR, f))) cpSync(join(COMPOSE_DIR, f), join(dir, f));
  }
  for (const f of readdirSync(join(COMPOSE_DIR, 'scripts'))) {
    if (f.endsWith('.selftest.sh')) continue;
    if (release === 'previous' && f === 'authentik-upgrade.sh') continue;
    cpSync(join(COMPOSE_DIR, 'scripts', f), join(dir, 'scripts', f));
    chmodSync(join(dir, 'scripts', f), 0o755);
  }
  if (release === 'previous') {
    writeFileSync(join(dir, 'docker-compose.yml'), previousReleaseCompose());
    writeFileSync(join(dir, 'VERSION'), '0.10.0\n');
  } else {
    cpSync(join(COMPOSE_DIR, 'docker-compose.yml'), join(dir, 'docker-compose.yml'));
    cpSync(join(COMPOSE_DIR, 'authentik-upgrade-path.json'), join(dir, 'authentik-upgrade-path.json'));
    writeFileSync(join(dir, 'VERSION'), '0.11.0\n');
  }
}

// --- Processes ---------------------------------------------------------------------------

interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
  ok: boolean;
}

let STACK = '';

async function run(
  cmd: string[],
  opts: { cwd?: string; env?: Record<string, string>; timeoutMs?: number } = {},
): Promise<RunResult> {
  let proc: ReturnType<typeof Bun.spawn>;
  try {
    proc = Bun.spawn(cmd, {
      cwd: opts.cwd,
      env: { ...process.env, ...opts.env },
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'pipe',
    });
  } catch (error) {
    return { code: 127, stdout: '', stderr: error instanceof Error ? error.message : String(error), ok: false };
  }
  const timer = setTimeout(() => proc.kill('SIGKILL'), opts.timeoutMs ?? 120_000);
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout as ReadableStream).text(),
    new Response(proc.stderr as ReadableStream).text(),
    proc.exited,
  ]);
  clearTimeout(timer);
  return { code, stdout, stderr, ok: code === 0 };
}

/** The environment every stack command runs with: the suite's own Compose project. */
const stackEnv = (): Record<string, string> => ({ COMPOSE_PROJECT_NAME: PROJECT, HOLA_BOOTSTRAP: '1' });

/** A bash command line in the stack directory. */
function inStack(command: string, timeoutMs = 600_000): Promise<RunResult> {
  return run(['bash', '-c', command], { cwd: STACK, env: stackEnv(), timeoutMs });
}

async function mustInStack(command: string, timeoutMs = 600_000): Promise<RunResult> {
  const r = await inStack(command, timeoutMs);
  if (!r.ok) throw new Error(`\`${command}\` exited ${r.code}\n--- stdout\n${r.stdout}\n--- stderr\n${r.stderr}`);
  return r;
}

const docker = (...args: string[]) => run(['docker', ...args], { timeoutMs: 120_000 });

function writeEnv(extra: Record<string, string> = {}): void {
  Object.assign(ENV, extra);
  writeFileSync(
    join(STACK, '.env'),
    Object.entries(ENV)
      .map(([k, v]) => `${k}=${v}`)
      .join('\n') + '\n',
    { mode: 0o600 },
  );
}

async function prerequisites(): Promise<string[]> {
  const missing: string[] = [];
  if (process.platform !== 'linux') missing.push('Linux (the suite reaches containers at their bridge addresses)');
  if (!(await run(['docker', 'version', '--format', '{{.Server.Version}}'], { timeoutMs: 20_000 })).stdout.trim()) {
    missing.push('a reachable Docker daemon');
  } else if (!(await run(['docker', 'compose', 'version', '--short'], { timeoutMs: 20_000 })).ok) {
    missing.push('Docker Compose v2 (`docker compose`)');
  }
  if (!(await run(['bash', '-c', 'true'], { timeoutMs: 10_000 })).ok) missing.push('bash');
  return missing;
}
const MISSING = await prerequisites();
const ready = MISSING.length === 0;

/** The Compose project label of a container or network, or null when there is none by that name. */
async function projectOf(kind: 'container' | 'network', name: string): Promise<string | null> {
  const fmt =
    kind === 'container'
      ? '{{index .Config.Labels "com.docker.compose.project"}}'
      : '{{index .Labels "com.docker.compose.project"}}';
  const r = await docker(kind, 'inspect', '-f', fmt, name);
  return r.ok ? r.stdout.trim() : null;
}

/** Remove what this suite's Compose project left; refuse to touch anything else. */
async function clearOwnLeftovers(refuseForeign: boolean): Promise<void> {
  for (const c of FIXED_CONTAINERS) {
    const owner = await projectOf('container', c);
    if (owner === null) continue;
    if (owner !== PROJECT) {
      if (refuseForeign) {
        throw new Error(
          `container ${c} exists and belongs to Compose project '${owner}': run this suite on a host without a Hola stack`,
        );
      }
      continue;
    }
    await docker('rm', '-f', '-v', c);
  }
  for (const n of FIXED_NETWORKS) {
    const owner = await projectOf('network', n);
    if (owner === null) continue;
    if (owner !== PROJECT) {
      if (refuseForeign) {
        throw new Error(
          `network ${n} exists and belongs to Compose project '${owner}': run this suite on a host without a Hola stack`,
        );
      }
      continue;
    }
    await docker('network', 'rm', n);
  }
  const vols = await docker('volume', 'ls', '-q', '--filter', `label=com.docker.compose.project=${PROJECT}`);
  for (const v of vols.stdout.split('\n').filter(Boolean)) await docker('volume', 'rm', '-f', v);
}

// --- Reaching the containers ---------------------------------------------------------------

async function containerIp(name: string): Promise<string | undefined> {
  const r = await docker(
    'inspect',
    '-f',
    `{{(index .NetworkSettings.Networks "${PLATFORM_NETWORK}").IPAddress}}`,
    name,
  );
  const ip = r.stdout.trim();
  return r.ok && /^\d+\.\d+\.\d+\.\d+$/.test(ip) ? ip : undefined;
}

let akForward: TcpForward | undefined;
let BASE_URL = '';

async function running(name: string): Promise<boolean> {
  return (await docker('inspect', '-f', '{{.State.Running}}', name)).stdout.trim() === 'true';
}

async function logsOf(names: string[], tail = 60): Promise<string> {
  const out: string[] = [];
  for (const n of names) {
    const r = await docker('logs', '--tail', String(tail), n);
    out.push(`--- ${n}\n${r.stdout}${r.stderr}`);
  }
  return out.join('\n');
}

// --- The Authentik API ---------------------------------------------------------------------

interface ApiResult {
  status: number;
  body: any;
}

async function ak(
  method: string,
  path: string,
  opts: { token?: string; json?: unknown; form?: FormData } = {},
): Promise<ApiResult> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${opts.token ?? BOOTSTRAP_TOKEN}`,
    accept: 'application/json',
  };
  let body: BodyInit | undefined;
  if (opts.json !== undefined) {
    headers['content-type'] = 'application/json';
    body = JSON.stringify(opts.json);
  } else if (opts.form) {
    body = opts.form;
  }
  const res = await fetch(`${BASE_URL}${path}`, {
    method,
    headers,
    body,
    keepalive: false,
    signal: AbortSignal.timeout(30_000),
  });
  const text = await res.text();
  let parsed: any = text;
  try {
    parsed = text ? JSON.parse(text) : undefined;
  } catch {
    // not JSON: keep the text
  }
  return { status: res.status, body: parsed };
}

async function akOk(
  method: string,
  path: string,
  opts: Parameters<typeof ak>[2] = {},
  expected = [200, 201, 204],
): Promise<any> {
  const r = await ak(method, path, opts);
  if (!expected.includes(r.status))
    throw new Error(`${method} ${path} answered ${r.status}: ${JSON.stringify(r.body)}`);
  return r.body;
}

/** Wait until Authentik `version` serves its API and its default flows (the worker's blueprints). */
async function waitForAuthentik(version: string, timeoutMs = 600_000): Promise<void> {
  const start = Date.now();
  let last: string;
  for (;;) {
    try {
      const v = await ak('GET', '/api/v3/admin/version/');
      if (v.status === 200 && v.body?.version_current === version) {
        const flow = await ak('GET', '/api/v3/flows/instances/default-provider-authorization-implicit-consent/');
        if (flow.status === 200) return;
        last = `flows pending (${flow.status})`;
      } else {
        last = `version answered ${v.status} ${JSON.stringify(v.body?.version_current ?? v.body)}`;
      }
    } catch (error) {
      last = error instanceof Error ? error.message : String(error);
    }
    if (Date.now() - start > timeoutMs) {
      throw new Error(
        `Authentik ${version} was not ready in ${timeoutMs} ms (${last})\n${await logsOf(['authentik-server', 'authentik-worker'])}`,
      );
    }
    await Bun.sleep(3_000);
  }
}

/** One SQL statement against the Authentik database, unaligned. */
async function sql(statement: string): Promise<string> {
  const r = await docker(
    'exec',
    'authentik-postgres',
    'psql',
    '-X',
    '-q',
    '-t',
    '-A',
    '-v',
    'ON_ERROR_STOP=1',
    '-U',
    'authentik',
    '-d',
    'authentik',
    '-c',
    statement,
  );
  if (!r.ok) throw new Error(`psql failed: ${r.stderr}`);
  return r.stdout.trim();
}
const dbVersion = () => sql('SELECT version FROM authentik_version_history ORDER BY "timestamp" DESC LIMIT 1');

// --- The seed and its snapshot --------------------------------------------------------------

const provisionerConfig = (over: Partial<AuthConfig> = {}): AuthConfig => ({
  mode: 'authentik',
  authentikUrl: BASE_URL,
  authentikPublicUrl: BASE_URL,
  authentikBootstrapToken: BOOTSTRAP_TOKEN,
  fetchTimeoutMs: 20_000,
  ldapHost: 'authentik-ldap',
  ldapPort: '3389',
  ldapBaseDn: BASE_DN,
  adminEmail: 'owner@upgrade.test',
  ...over,
});

interface Seed {
  alice: { pk: number; uuid: string };
  oidc: { slug: string; providerPk: number; clientId: string; clientSecret: string; redirectUri: string };
  fwd: { slug: string; providerPk: number };
  ldap: { bindDn: string; bindPassword: string; outpostToken: string };
  iconPath: string;
  scopedKey: string;
  sub: string;
  snapshot: Record<string, unknown>;
}
let seed: Seed | undefined;
const seeded = (): Seed => {
  if (!seed) throw new Error('the seed case did not finish');
  return seed;
};

const one = (results: any[], key: string, value: unknown) => {
  const hits = (results ?? []).filter((r) => r[key] === value);
  return hits.length === 1 ? hits[0] : { missing: `${hits.length} results with ${key}=${String(value)}` };
};
const sorted = <T>(xs: readonly T[] | undefined): T[] => [...(xs ?? [])].sort();

async function userView(username: string) {
  const u = one(
    (await akOk('GET', `/api/v3/core/users/?username=${encodeURIComponent(username)}`)).results,
    'username',
    username,
  );
  return { pk: u.pk, uuid: u.uuid, username: u.username, is_active: u.is_active, missing: u.missing };
}
async function groupView(name: string) {
  const g = one((await akOk('GET', `/api/v3/core/groups/?name=${encodeURIComponent(name)}`)).results, 'name', name);
  return { pk: g.pk, users: sorted<number>(g.users), roles: sorted<string>(g.roles), missing: g.missing };
}
async function roleView(name: string) {
  const r = one((await akOk('GET', `/api/v3/rbac/roles/?name=${encodeURIComponent(name)}`)).results, 'name', name);
  if (r.missing) return { missing: r.missing };
  const perms = await akOk('GET', `/api/v3/rbac/permissions/?role=${r.pk}&page_size=200`);
  return { pk: r.pk, permissions: sorted(perms.results.map((p: any) => `${p.app_label}.${p.codename}`)) };
}
async function appView(slug: string) {
  const a = await akOk('GET', `/api/v3/core/applications/${slug}/`);
  return { pk: a.pk, slug: a.slug, name: a.name, provider: a.provider };
}

/**
 * Every object the seed made, by identifier, in a shape every release on the path serves.
 * Two snapshots are equal when nothing was lost, renamed, re-created or re-keyed.
 */
async function snapshot(s: Pick<Seed, 'oidc' | 'fwd'>): Promise<Record<string, unknown>> {
  const oauth = await akOk('GET', `/api/v3/providers/oauth2/${s.oidc.providerPk}/`);
  const proxy = await akOk('GET', `/api/v3/providers/proxy/${s.fwd.providerPk}/`);
  const fwdApp = await appView(s.fwd.slug);
  const bindings = await akOk('GET', `/api/v3/policies/bindings/?target=${fwdApp.pk}`);
  const ldapProviders = await akOk('GET', '/api/v3/providers/ldap/?page_size=100');
  const outposts = await akOk('GET', '/api/v3/outposts/instances/?page_size=100');
  const recovery = await akOk('GET', '/api/v3/flows/instances/hola-recovery/');
  const brand = await akOk('GET', '/api/v3/core/brands/?default=true');
  const token = await akOk('GET', '/api/v3/core/tokens/hola-provisioner-token/');
  const ldapBind = await groupView('hola-ldap-bind');
  return {
    users: await Promise.all(['upgrade-alice', 'upgrade-bob', 'hola-provisioner', 'owner'].map(userView)),
    ldapBindAccounts: await Promise.all(
      ldapBind.users.map(async (pk: number) => {
        const u = await akOk('GET', `/api/v3/core/users/${pk}/`);
        return { pk: u.pk, uuid: u.uuid, username: u.username };
      }),
    ),
    groups: {
      staff: await groupView('upgrade-staff'),
      admins: await groupView('hola-admins'),
      provisioner: await groupView('hola-provisioner'),
      ldapBind,
    },
    roles: { provisioner: await roleView('hola-provisioner'), ldapSearch: await roleView('hola-ldap-search') },
    oauth2: {
      pk: oauth.pk,
      name: oauth.name,
      client_id: oauth.client_id,
      client_secret: oauth.client_secret,
      client_type: oauth.client_type,
      redirect_uris: sorted((oauth.redirect_uris ?? []).map((r: any) => r.url)),
      application: await appView(s.oidc.slug),
    },
    proxy: {
      pk: proxy.pk,
      name: proxy.name,
      external_host: proxy.external_host,
      mode: proxy.mode,
      application: fwdApp,
    },
    forwardAuthGroups: sorted(bindings.results.map((b: any) => b.group)),
    ldapProviders: ldapProviders.results.map((p: any) => ({ pk: p.pk, name: p.name, base_dn: p.base_dn })),
    outposts: outposts.results
      .map((o: any) => ({ pk: o.pk, name: o.name, type: o.type, providers: sorted(o.providers) }))
      .sort((a: any, b: any) => a.name.localeCompare(b.name)),
    recoveryFlow: { pk: recovery.pk, slug: recovery.slug, designation: recovery.designation },
    brandRecovery: brand.results.map((b: any) => ({ brand: b.brand_uuid, flow_recovery: b.flow_recovery })),
    provisionerToken: { identifier: token.identifier, user: token.user, intent: token.intent },
  };
}

/** The authorization-code + PKCE sign-in of `username` to the seeded OAuth2 application. Returns `sub`. */
async function signIn(s: Pick<Seed, 'oidc'>, username: string): Promise<string> {
  const ctx: PkceContext = {
    base: BASE_URL,
    clientId: s.oidc.clientId,
    redirect: s.oidc.redirectUri,
    resource: '',
    password: USER_PASSWORD,
  };
  const got = await authorize(ctx, username, { scope: 'openid profile email', resource: null });
  expect({ user: username, denied: got.denied ?? null, code: Boolean(got.code) }).toEqual({
    user: username,
    denied: null,
    code: true,
  });
  const res = await fetch(`${BASE_URL}/application/o/token/`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    keepalive: false,
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code: got.code!,
      redirect_uri: s.oidc.redirectUri,
      client_id: s.oidc.clientId,
      client_secret: s.oidc.clientSecret,
      code_verifier: got.verifier,
    }),
  });
  const tokens = (await res.json()) as any;
  expect({
    status: res.status,
    access: typeof tokens.access_token,
    id: typeof tokens.id_token,
    error: tokens.error ?? null,
  }).toEqual({
    status: 200,
    access: 'string',
    id: 'string',
    error: null,
  });
  const info = await fetch(`${BASE_URL}/application/o/userinfo/`, {
    headers: { Authorization: `Bearer ${tokens.access_token}` },
    keepalive: false,
  });
  const user = (await info.json()) as any;
  expect({ status: info.status, preferred_username: user.preferred_username }).toEqual({
    status: 200,
    preferred_username: username,
  });
  const sub = claims(tokens.id_token).sub as string;
  expect(user.sub).toBe(sub);
  return sub;
}

/** Bind as the seeded LDAP account and find upgrade-alice, retrying while the outpost starts. */
async function ldapFindsAlice(s: Pick<Seed, 'ldap'>, timeoutMs = 240_000): Promise<void> {
  const start = Date.now();
  let last: LdapProbeResult | string = 'not tried';
  for (;;) {
    const host = await containerIp('authentik-ldap');
    if (host) {
      try {
        last = await ldapBindAndSearch({
          host,
          port: 3389,
          bindDn: s.ldap.bindDn,
          password: s.ldap.bindPassword,
          // The users subtree: Authentik also serves a same-named entry per user under
          // ou=virtual-groups, and this asks for the account itself.
          baseDn: `ou=users,${BASE_DN}`,
          filter: { attribute: 'cn', value: 'upgrade-alice' },
          attributes: ['cn', 'mail'],
        });
        if (last.bindResultCode === 0) break;
      } catch (error) {
        last = error instanceof Error ? error.message : String(error);
      }
    }
    if (Date.now() - start > timeoutMs) {
      throw new Error(
        `the LDAP outpost did not accept the bind in ${timeoutMs} ms: ${JSON.stringify(last)}\n${await logsOf(['authentik-ldap'])}`,
      );
    }
    await Bun.sleep(3_000);
  }
  const result = last as LdapProbeResult;
  expect({ search: result.searchResultCode, dns: result.entries.map((e) => e.dn) }).toEqual({
    search: 0,
    dns: [`cn=upgrade-alice,ou=users,${BASE_DN}`],
  });
  expect(result.entries[0]!.attributes.mail).toEqual(['alice@upgrade.test']);
}

/** The bytes of one file in a container, through `docker cp` (works on a distroless image). */
async function containerFile(container: string, path: string): Promise<Buffer> {
  const proc = Bun.spawn(['docker', 'cp', `${container}:${path}`, '-'], { stdout: 'pipe', stderr: 'pipe' });
  const [tar, err, code] = await Promise.all([
    new Response(proc.stdout).arrayBuffer(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  if (code !== 0) throw new Error(`docker cp ${container}:${path} failed: ${err}`);
  const buf = Buffer.from(tar);
  for (let off = 0; off + 512 <= buf.length;) {
    const size = parseInt(
      buf
        .subarray(off + 124, off + 136)
        .toString('ascii')
        .replace(/\0.*$/, '')
        .trim() || '0',
      8,
    );
    const type = String.fromCharCode(buf[off + 156]!);
    if (type === '0' || type === '\0') return buf.subarray(off + 512, off + 512 + size);
    off += 512 + Math.ceil(size / 512) * 512;
  }
  throw new Error(`docker cp ${container}:${path} returned no regular file`);
}

/** The icon is in the volume where `mountRoot` serves it, and Authentik serves it over HTTP. */
async function expectIcon(s: Pick<Seed, 'iconPath' | 'oidc'>, mountRoot: '/media' | '/data/media'): Promise<void> {
  expect((await containerFile('authentik-server', `${mountRoot}/${s.iconPath}`)).equals(ICON)).toBe(true);
  const app = await akOk('GET', `/api/v3/core/applications/${s.oidc.slug}/`);
  // 2025.10 answers a path with a doubled slash (`/media//public/…`: its FileStorage
  // appends `/<schema>/` to a base URL that already ends in `/`); 2025.12 and later answer
  // `meta_icon_url`, a signed `/files/media/public/…?token=` URL.
  const url = app.meta_icon_url ?? app.meta_icon;
  expect(typeof url).toBe('string');
  const target = new URL(url, BASE_URL);
  target.pathname = target.pathname.replace(/\/{2,}/g, '/');
  expect(target.pathname.endsWith(`/media/${s.iconPath}`)).toBe(true);
  const res = await fetch(target, {
    headers: { Authorization: `Bearer ${BOOTSTRAP_TOKEN}` },
    keepalive: false,
  });
  const bytes = Buffer.from(await res.arrayBuffer());
  expect({ url, status: res.status, same: bytes.equals(ICON) }).toEqual({ url, status: 200, same: true });
}

/**
 * Two behaviours provisioner.ts relies on, measured on the running release:
 * - Authentik's OAuth2 token endpoints are owner-filtered, so the scoped account sees none of
 *   a user's tokens and `deleteMcpAccessTokens` has to use the admin token;
 * - `?managed=` on the polymorphic property-mapping endpoint is a choice filter: a value no
 *   mapping carries answers 400 with a body keyed by `managed`, which `findRoleClaimMapping`
 *   reads as "none carries it".
 */
async function measureProvisionerAssumptions(
  s: Pick<Seed, 'alice' | 'oidc' | 'scopedKey'>,
  release: string,
): Promise<void> {
  // A fresh sign-in, so the user has a live access token (expired ones are swept by the worker).
  await signIn(s, 'upgrade-alice');
  const tokens = `/api/v3/oauth2/access_tokens/?user=${s.alice.pk}&provider=${s.oidc.providerPk}&page_size=100`;
  const asAdmin = await ak('GET', tokens);
  expect({ release, status: asAdmin.status, some: (asAdmin.body?.results?.length ?? 0) > 0 }).toEqual({
    release,
    status: 200,
    some: true,
  });
  const asScoped = await ak('GET', tokens, { token: s.scopedKey });
  const visible =
    asScoped.status === 200 ? asScoped.body.results.length : asScoped.status === 403 ? 0 : `HTTP ${asScoped.status}`;
  expect({ release, scopedSees: visible }).toEqual({ release, scopedSees: 0 });

  const managed = await ak('GET', '/api/v3/propertymappings/all/?managed=goauthentik.io%2Fhola%2Fupgrade-it-none');
  expect({
    release,
    status: managed.status,
    keyedByManaged: typeof managed.body === 'object' && managed.body !== null && 'managed' in managed.body,
    choiceError: JSON.stringify(managed.body).includes('Select a valid choice'),
  }).toEqual({ release, status: 400, keyedByManaged: true, choiceError: true });
}

/** The scoped token the provisioner minted on 2025.10.4 still authenticates and provisions. */
async function expectScopedTokenWorks(s: Pick<Seed, 'scopedKey'>): Promise<void> {
  const me = await ak('GET', '/api/v3/core/users/me/', { token: s.scopedKey });
  expect({ status: me.status, username: me.body?.user?.username, superuser: me.body?.user?.is_superuser }).toEqual({
    status: 200,
    username: 'hola-provisioner',
    superuser: false,
  });
  const pinned = new RealAuthentikProvisionerService(
    provisionerConfig({ authentikApiToken: s.scopedKey, authentikBootstrapToken: undefined }),
  );
  const deploymentId = `dep-upgrade-new-${randomBytes(3).toString('hex')}`;
  const made = await pinned.provision({
    deploymentId,
    appName: 'forgejo',
    mode: 'native-oidc',
    host: 'forgejo.upgrade.test',
    oidc: {
      redirectPath: '/cb',
      scopes: ['openid'],
      env: { issuer: 'I', clientId: 'C', clientSecret: 'S', redirectUri: 'R' },
    },
  });
  expect((await ak('GET', `/api/v3/providers/oauth2/${made.ref.providerPk}/`)).status).toBe(200);
  await pinned.deprovision({ deploymentId, ref: made.ref });
  expect((await ak('GET', `/api/v3/providers/oauth2/${made.ref.providerPk}/`)).status).toBe(404);
}

// --- The script --------------------------------------------------------------------------

function backupOf(result: RunResult): string {
  const path = lastMarker(result.stdout, AUTHENTIK_BACKUP_MARKER);
  if (!path)
    throw new Error(`the script printed no ${AUTHENTIK_BACKUP_MARKER} line\n${result.stdout}\n${result.stderr}`);
  return path;
}

/** The script's `step N/M: Authentik <version>` lines, in order. */
const stepsRun = (stderr: string): string[] =>
  [...stderr.matchAll(/\[authentik-upgrade\] step \d+\/\d+: Authentik (\S+)/g)].map((m) => m[1]!);

const mode = (path: string) => statSync(path).mode & 0o777;

/** The version history in order, with consecutive repeats collapsed. */
async function versionHistory(): Promise<string[]> {
  const rows = (await sql('SELECT version FROM authentik_version_history ORDER BY "timestamp"')).split('\n');
  return rows.filter((v, i) => v && v !== rows[i - 1]);
}

/** Start the pinned release the way install.sh does after the script: up.sh, then the outpost. */
async function startPinned(version: string): Promise<void> {
  await mustInStack('./scripts/up.sh authentik-server authentik-worker', 900_000);
  await waitForAuthentik(version);
  await mustInStack('./scripts/up.sh authentik-ldap', 600_000);
}

/** The Authentik services of the running stack stop the way the DR doc and the script stop them. */
async function stopAuthentik(): Promise<void> {
  await inStack('docker stop authentik-ldap authentik-server authentik-worker 2>/dev/null || true', 180_000);
}

// --- The suite ---------------------------------------------------------------------------

describe('Authentik upgrade walk: prerequisites', () => {
  test('Linux, a Docker daemon with Compose v2, and bash are available (the walk fails without them, never skips)', () => {
    expect(MISSING, `missing: ${MISSING.join(', ')}`).toEqual([]);
  });
});

describe.skipIf(!ready)(`Authentik upgrade walk ${FIRST.version} → ${TARGET.version} (real Docker, #862)`, () => {
  let tmp = '';
  let walkBackup = '';
  let bundleArchive = '';

  beforeAll(async () => {
    expect(TARGET.server).toBe(AUTHENTIK_SERVER_IMAGE);
    await clearOwnLeftovers(true);
    tmp = mkdtempSync(join(tmpdir(), 'hola-akup-'));
    STACK = join(tmp, 'hola');
    mkdirSync(STACK);
    akForward = await forwardTcp(async () => {
      const host = await containerIp('authentik-server');
      return host ? { host, port: 9000 } : undefined;
    });
    BASE_URL = `http://127.0.0.1:${akForward.port}`;
    writeBundle(STACK, 'previous');
    writeEnv({ HOLA_AUTHENTIK_PUBLIC_URL: BASE_URL });
    await mustInStack('./scripts/up.sh authentik-server authentik-worker', 900_000);
    await waitForAuthentik(FIRST.version);
  }, 1_200_000);

  afterAll(async () => {
    if (STACK && existsSync(join(STACK, 'docker-compose.yml'))) {
      await inStack(
        'docker compose --env-file .env -f docker-compose.yml --profile authentik --profile authentik-ldap down -v --remove-orphans --timeout 5',
        300_000,
      );
    }
    await clearOwnLeftovers(false);
    await akForward?.close();
    if (tmp) rmSync(tmp, { recursive: true, force: true });
  }, 600_000);

  test(`seeds ${FIRST.version} through the API and Hola's provisioner`, async () => {
    const svc = new RealAuthentikProvisionerService(provisionerConfig());
    // The scoped account, its role and its group, as hola-server makes them at start-up.
    expect(await svc.healthCheck()).toMatchObject({ healthy: true });
    await svc.ensureAdminGroup('hola-admins');
    expect((await svc.ensureBootstrapAdmin('hola-admins')).recoveryLink).toContain('/if/flow/');

    const users: Record<string, { pk: number; uuid: string }> = {};
    for (const name of ['upgrade-alice', 'upgrade-bob']) {
      const u = await akOk('POST', '/api/v3/core/users/', {
        json: {
          username: name,
          name,
          email: `${name.slice(8)}@upgrade.test`,
          path: 'users',
          type: 'internal',
          is_active: true,
        },
      });
      await akOk('POST', `/api/v3/core/users/${u.pk}/set_password/`, { json: { password: USER_PASSWORD } });
      users[name] = { pk: u.pk, uuid: u.uuid };
    }
    await akOk('POST', '/api/v3/core/groups/', {
      json: { name: 'upgrade-staff', users: [users['upgrade-alice']!.pk] },
    });

    const oidc = await svc.provision({
      deploymentId: 'dep-upgrade-oidc-01',
      appName: 'gitea',
      mode: 'native-oidc',
      host: 'gitea.upgrade.test',
      oidc: {
        redirectPath: '/user/oauth2/authentik/callback',
        scopes: ['openid', 'profile', 'email'],
        env: { issuer: 'ISSUER', clientId: 'CID', clientSecret: 'SECRET', redirectUri: 'REDIRECT' },
      },
    });
    const fwd = await svc.provision({
      deploymentId: 'dep-upgrade-fwd-01',
      appName: 'grafana',
      mode: 'forward-auth',
      host: 'grafana.upgrade.test',
      forwardAuth: { allowedGroups: ['upgrade-staff'] },
    });
    const outpost = await svc.ensureLdapOutpost();
    const ldap = await svc.provision({
      deploymentId: 'dep-upgrade-ldap-01',
      appName: 'nextcloud',
      mode: 'native-ldap',
      host: 'nextcloud.upgrade.test',
      ldap: { env: { host: 'H', port: 'P', bindDn: 'BIND_DN', bindPassword: 'BIND_PW', baseDn: 'BASE_DN' } },
    });

    // A file in media: an application icon. Both ends of the walk keep a file in the
    // media volume at `<tenant schema>/<stored name>`: 2025.10's FileStorage puts it
    // under `/media/public/` (`authentik/root/storages.py`, location = MEDIA_ROOT joined
    // with the schema), and 2025.12 and later under `/data/media/public/`
    // (`authentik/admin/files/backends/file.py`, `{base_dir}/{usage}/{schema}`). The
    // stored name (`application-icons/<file>`) is what the database keeps across the walk.
    const form = new FormData();
    form.append('file', new Blob([ICON], { type: 'image/png' }), 'hola-upgrade-probe.png');
    await akOk('POST', `/api/v3/core/applications/${oidc.ref.applicationSlug}/set_icon/`, { form });
    const storedName = await sql(
      `SELECT meta_icon FROM authentik_core_application WHERE slug = '${oidc.ref.applicationSlug as string}'`,
    );
    expect(storedName).toMatch(/^application-icons\/hola-upgrade-probe[^/]*\.png$/);
    const iconPath = `public/${storedName}`;
    // 2025.10 serves it at the media URL of that same path.
    const icon = String((await akOk('GET', `/api/v3/core/applications/${oidc.ref.applicationSlug}/`)).meta_icon);
    expect(new URL(icon, BASE_URL).pathname.replace(/\/{2,}/g, '/')).toBe(`/media/${iconPath}`);

    // The outpost on the seeded release, started the way install.sh starts it.
    writeEnv({ AUTHENTIK_LDAP_OUTPOST_TOKEN: outpost.token, COMPOSE_PROFILES: 'authentik,authentik-ldap' });
    await mustInStack('./scripts/up.sh authentik-ldap', 600_000);

    const partial = {
      alice: users['upgrade-alice']!,
      oidc: {
        slug: oidc.ref.applicationSlug as string,
        providerPk: oidc.ref.providerPk as number,
        clientId: oidc.env.CID!,
        clientSecret: oidc.env.SECRET!,
        redirectUri: oidc.env.REDIRECT!,
      },
      fwd: { slug: fwd.ref.applicationSlug as string, providerPk: fwd.ref.providerPk as number },
      ldap: { bindDn: ldap.env.BIND_DN!, bindPassword: ldap.env.BIND_PW!, outpostToken: outpost.token },
      iconPath: iconPath!,
      scopedKey: String((await akOk('GET', '/api/v3/core/tokens/hola-provisioner-token/view_key/')).key),
    };
    expect(partial.oidc.redirectUri).toBe('https://gitea.upgrade.test/user/oauth2/authentik/callback');

    // The same checks the later cases make, on the release they start from, so a later
    // failure is a change in Authentik and not a check that never worked.
    const sub = await signIn(partial, 'upgrade-alice');
    await ldapFindsAlice(partial);
    await expectIcon(partial, '/media');
    await expectScopedTokenWorks(partial);
    await measureProvisionerAssumptions(partial, FIRST.version);
    const provisionerRole = await roleView('hola-provisioner');
    expect(provisionerRole.permissions).toEqual(sorted([...PROVISIONER_PERMISSIONS]));
    // 2025.10 has no per-provider grant types.
    expect((await akOk('GET', `/api/v3/providers/oauth2/${partial.oidc.providerPk}/`)).grant_types).toBeUndefined();

    seed = { ...partial, sub, snapshot: await snapshot(partial) };
    expect(JSON.stringify(seed.snapshot)).not.toContain('"missing":"');
  }, 900_000);

  test(`--plan reports ${FIRST.version} → ${TARGET.version} in ${WALK.length} steps, as hola update reads it`, async () => {
    seeded();
    // What `hola update` does first: save the outgoing bundle, then put the new one in place.
    const saved = await mustInStack(saveOutgoingBundleCmd(STACK, '0.10.0'), 60_000);
    bundleArchive = lastMarker(saved.stdout, BUNDLE_BACKUP_MARKER) ?? '';
    expect(basename(bundleArchive)).toMatch(/^pre-update-0\.10\.0-\d{8}T\d{6}Z-compose\.tar\.gz$/);
    writeBundle(STACK, 'current');

    const plan = await inStack(authentikPlanCmd(STACK), 120_000);
    expect({ code: plan.code, stderr: plan.code === 0 ? '' : plan.stderr }).toEqual({ code: 0, stderr: '' });
    expect(parseAuthentikPlan(plan.stdout)).toEqual({
      state: 'steps',
      from: FIRST.version,
      target: TARGET.version,
      steps: WALK,
    });
  }, 300_000);

  test('walks every release line in order, after a backup', async () => {
    seeded();
    const walk = await inStack('./scripts/authentik-upgrade.sh', 2_700_000);
    expect({ code: walk.code, tail: walk.code === 0 ? '' : walk.stderr.slice(-6000) }).toEqual({ code: 0, tail: '' });
    expect(stepsRun(walk.stderr)).toEqual(WALK);
    for (const v of WALK) expect(walk.stderr).toContain(`[authentik-upgrade] step ${v} done`);
    expect(await dbVersion()).toBe(TARGET.version);
    const history = await versionHistory();
    expect(history.slice(history.indexOf(FIRST.version))).toEqual(WALK);

    // The backup was taken before anything was stopped, owner-only, and reads back.
    walkBackup = backupOf(walk);
    expect(basename(walkBackup)).toMatch(
      new RegExp(`^pre-authentik-${FIRST.version.replace(/\./g, '\\.')}-\\d{8}T\\d{6}Z$`),
    );
    expect(walk.stderr.indexOf('backing up the Authentik database')).toBeLessThan(
      walk.stderr.indexOf('stopping authentik-ldap'),
    );
    expect(mode(walkBackup)).toBe(0o700);
    const files = [
      // In code-unit order, as Array#sort leaves readdirSync's list: '-' sorts before '.'.
      'MANIFEST',
      'authentik-certs.tar.gz',
      'authentik-media.tar.gz',
      'authentik-templates.tar.gz',
      'authentik.dump',
    ];
    expect(readdirSync(walkBackup).sort()).toEqual(files);
    for (const f of files) expect({ f, mode: mode(join(walkBackup, f)) }).toEqual({ f, mode: 0o600 });
    expect(readFileSync(join(walkBackup, 'MANIFEST'), 'utf8')).toContain(
      `database_version=${FIRST.version}\ntarget_version=${TARGET.version}\n`,
    );
    const media = await run(['tar', '-tzf', join(walkBackup, 'authentik-media.tar.gz')]);
    expect(media.stdout.split('\n')).toContain(`./${seeded().iconPath}`);
    const restoreList = await run([
      'bash',
      '-c',
      `docker exec -i authentik-postgres pg_restore --list < "${join(walkBackup, 'authentik.dump')}"`,
    ]);
    expect(restoreList.stdout).toContain('authentik_version_history');

    // The script leaves the services stopped; install.sh starts them next.
    for (const c of ['authentik-server', 'authentik-worker', 'authentik-ldap'])
      expect({ c, running: await running(c) }).toEqual({ c, running: false });
  }, 2_800_000);

  test(`keeps everything seeded on ${TARGET.version}`, async () => {
    const s = seeded();
    await startPinned(TARGET.version);
    expect(await snapshot(s)).toEqual(s.snapshot);

    // A provider made before 2026.5 keeps every grant type 2026.5 had, and a user still
    // signs in to it with an authorization code and PKCE, with the same subject.
    const provider = await akOk('GET', `/api/v3/providers/oauth2/${s.oidc.providerPk}/`);
    expect(sorted(provider.grant_types)).toEqual(PRE_2026_5_GRANT_TYPES);
    expect(await signIn(s, 'upgrade-alice')).toBe(s.sub);

    await expectIcon(s, '/data/media');
    await expectScopedTokenWorks(s);
    await ldapFindsAlice(s);
    expect((await akOk('GET', '/api/v3/admin/settings/')).base_url?.replace(/\/$/, '')).toBe(BASE_URL);

    // hola-server's start-up pass on the new release converges onto what is there: the
    // outpost keeps its token and nothing is created twice.
    const svc = new RealAuthentikProvisionerService(provisionerConfig());
    expect(await svc.healthCheck()).toMatchObject({ healthy: true });
    await svc.ensureAdminGroup('hola-admins');
    expect((await svc.ensureLdapOutpost()).token).toBe(s.ldap.outpostToken);
    expect((await svc.ensureBootstrapAdmin('hola-admins')).recoveryLink).toBeTruthy();
    expect((await roleView('hola-provisioner')).permissions).toEqual(sorted([...PROVISIONER_PERMISSIONS]));
    expect(await snapshot(s)).toEqual(s.snapshot);
  }, 1_500_000);

  test(`the provisioner assumptions measured on 2025.10 hold on ${TARGET.version}`, async () => {
    await measureProvisionerAssumptions(seeded(), TARGET.version);
  }, 120_000);

  test('the rollback in DISASTER_RECOVERY.md restores the pre-upgrade backup onto the previous release', async () => {
    const s = seeded();
    expect(walkBackup).not.toBe('');
    expect(bundleArchive).not.toBe('');
    // The doc's commands, verbatim, with its placeholders filled in. Only the last line
    // changes: this stack runs the Authentik services alone, not the whole platform.
    const doc = readFileSync(DR_DOC, 'utf8');
    const section = doc.slice(doc.indexOf('### Rolling back a failed Authentik upgrade'));
    const block = /```bash\n([\s\S]*?)```/.exec(section)?.[1];
    if (!block)
      throw new Error('docs/DISASTER_RECOVERY.md has no bash block under "Rolling back a failed Authentik upgrade"');
    let script = block;
    script = replaceExactly(
      script,
      'pre-authentik-<database version>-<timestamp>',
      basename(walkBackup),
      1,
      'the DR rollback block',
    );
    script = replaceExactly(
      script,
      'pre-update-<old version>-<timestamp>-compose.tar.gz',
      basename(bundleArchive),
      1,
      'the DR rollback block',
    );
    script = replaceExactly(script, 'hola_$v', `${PROJECT}_$v`, 1, 'the DR rollback block');
    script = replaceExactly(
      script,
      '\n./scripts/up.sh\n',
      '\n./scripts/up.sh authentik-server authentik-worker authentik-ldap\n',
      1,
      'the DR rollback block',
    );
    const rollback = await run(['bash', '-c', `set -euo pipefail\n${script}`], {
      cwd: STACK,
      env: { ...stackEnv(), STACK },
      timeoutMs: 900_000,
    });
    expect({ code: rollback.code, tail: rollback.code === 0 ? '' : rollback.stderr.slice(-6000) }).toEqual({
      code: 0,
      tail: '',
    });

    await waitForAuthentik(FIRST.version);
    expect(await dbVersion()).toBe(FIRST.version);
    expect(readFileSync(join(STACK, 'VERSION'), 'utf8').trim()).toBe('0.10.0');
    expect(await snapshot(s)).toEqual(s.snapshot);
    expect(await signIn(s, 'upgrade-alice')).toBe(s.sub);
    await expectIcon(s, '/media');
    await ldapFindsAlice(s);
  }, 1_200_000);

  test(`resumes a walk whose ${KILL_AT} step was killed mid-migration`, async () => {
    const s = seeded();
    expect(await dbVersion()).toBe(FIRST.version);
    // The next `hola update`: the new bundle goes back in place and the script runs again.
    writeBundle(STACK, 'current');
    const proc = Bun.spawn(['bash', './scripts/authentik-upgrade.sh'], {
      cwd: STACK,
      env: { ...process.env, ...stackEnv() },
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'pipe',
    });
    let stderr = '';
    const drain = (async () => {
      const decoder = new TextDecoder();
      for await (const chunk of proc.stderr as ReadableStream<Uint8Array>) stderr += decoder.decode(chunk);
    })();
    const stdout = new Response(proc.stdout as ReadableStream).text();

    // Kill both processes of the step once it has started migrating: the database already
    // reports the step (Authentik records the version before the Django migrations) and the
    // containers are not healthy yet.
    let killedWith = '';
    const deadline = Date.now() + 2_400_000;
    while (!killedWith && Date.now() < deadline && proc.exitCode === null) {
      if (stderr.includes(`starting Authentik ${KILL_AT}`)) {
        const at = await dbVersion().catch(() => '');
        const health = (await docker('inspect', '-f', '{{.State.Health.Status}}', 'authentik-server')).stdout.trim();
        if (stderr.includes(`step ${KILL_AT} done`)) break;
        if (at === KILL_AT && health !== 'healthy') {
          await docker('kill', 'authentik-server', 'authentik-worker');
          killedWith = at;
        }
      }
      await Bun.sleep(1_000);
    }
    if (!killedWith) proc.kill('SIGKILL');
    const code = await proc.exited;
    await drain;
    await stdout;
    expect({ killedWith, done: stderr.includes(`step ${KILL_AT} done`) }).toEqual({ killedWith: KILL_AT, done: false });
    expect(code).toBe(1);
    expect(stderr).toContain(`the Authentik upgrade stopped during: stepping (step ${KILL_AT})`);
    expect(stderr).toContain('Authentik, its LDAP outpost and hola-server are left stopped on purpose');
    const atFailure = await dbVersion();
    expect(WALK.slice(0, WALK.indexOf(KILL_AT) + 1)).toContain(atFailure);
    for (const c of ['authentik-server', 'authentik-worker', 'authentik-ldap'])
      expect({ c, running: await running(c) }).toEqual({ c, running: false });

    // A plain start of the pinned release on the half-walked database is refused by
    // Authentik's own guard, and migrates nothing.
    await mustInStack('./scripts/up.sh authentik-server authentik-worker', 600_000);
    let refused = false;
    for (const until = Date.now() + 300_000; !refused && Date.now() < until; await Bun.sleep(3_000)) {
      refused = (await logsOf(['authentik-server', 'authentik-worker'], 2000)).includes(
        'Major version skips are not allowed',
      );
    }
    await stopAuthentik();
    expect(refused).toBe(true);
    expect(await dbVersion()).toBe(atFailure);

    // The re-run resumes from the database's version and completes.
    const resumed = await inStack('./scripts/authentik-upgrade.sh', 2_400_000);
    expect({ code: resumed.code, tail: resumed.code === 0 ? '' : resumed.stderr.slice(-6000) }).toEqual({
      code: 0,
      tail: '',
    });
    const rest = WALK.slice(WALK.indexOf(atFailure));
    expect(stepsRun(resumed.stderr)).toEqual(rest);
    expect(resumed.stderr).toContain(`Authentik ${atFailure} -> ${TARGET.version} in ${rest.length} step(s)`);
    const resumedBackup = backupOf(resumed);
    expect(resumedBackup).not.toBe(walkBackup);
    expect(basename(resumedBackup)).toStartWith(`pre-authentik-${atFailure}-`);
    expect(await dbVersion()).toBe(TARGET.version);

    await startPinned(TARGET.version);
    expect(await snapshot(s)).toEqual(s.snapshot);
    expect(await signIn(s, 'upgrade-alice')).toBe(s.sub);
    await ldapFindsAlice(s);
    await expectIcon(s, '/data/media');
  }, 3_300_000);
});
