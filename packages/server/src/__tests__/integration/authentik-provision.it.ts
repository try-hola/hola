/**
 * Authentik provisioner — end-to-end against a real Authentik (#102, real daemon)
 *
 * Boots a real Authentik (server + Postgres) in Docker, bootstraps an API token,
 * and drives RealAuthentikProvisionerService against it for all three auth modes,
 * asserting the artifacts actually exist in Authentik via its REST API and are
 * torn down on deprovision. This is the real-world check the unit contract tests
 * (mocked fetch) can't give. Gated on Docker; run via `bun test:integration`.
 *
 * First boot pulls the image + runs migrations, so beforeAll is slow (minutes).
 */

import { describe, test, expect, beforeAll, afterAll } from 'bun:test';
import { exec } from 'child_process';
import { promisify } from 'util';
import { randomBytes } from 'crypto';

import { PROVISIONER_PERMISSIONS, RealAuthentikProvisionerService } from '../../services/core/provisioner';
import type { AuthConfig } from '../../config/auth';
import {
  AUTHENTIK_LDAP_IMAGE,
  AUTHENTIK_SERVER_IMAGE,
  authentikRunFlags,
  freeLocalPort,
} from '../helpers/authentik-image';
import { ldapBindAndSearch, type LdapProbeResult } from '../helpers/ldap-probe';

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

async function detectDocker(): Promise<boolean> {
  const res = await sh('docker version --format "{{.Server.Version}}"', 15_000);
  return res.ok && res.stdout.trim().length > 0;
}

const dockerOk = await detectDocker();
if (!dockerOk) {
  console.warn('[#102] Docker unavailable — skipping Authentik provisioner e2e');
}

// Fixed names/ports for this test run; cleaned up in afterAll.
const NET = 'hola-ak-it';
const PG = 'hola-ak-it-pg';
const SERVER = 'hola-ak-it-server';
const WORKER = 'hola-ak-it-worker';
const LDAP = 'hola-ak-it-ldap';
const HOST_PORT = 9123;
// The image docker-compose.yml pins (server and worker run the same one).
const IMAGE = AUTHENTIK_SERVER_IMAGE;
const PG_IMAGE = 'docker.io/library/postgres:16-alpine';
const SECRET_KEY = randomBytes(40).toString('hex');
const PG_PASS = randomBytes(16).toString('hex');
const BOOTSTRAP_TOKEN = randomBytes(32).toString('hex');
const BASE_URL = `http://localhost:${HOST_PORT}`;
const LDAP_BASE_DN = 'dc=hola,dc=internal';

const config: AuthConfig = {
  mode: 'authentik',
  authentikUrl: BASE_URL,
  authentikPublicUrl: BASE_URL,
  authentikApiToken: BOOTSTRAP_TOKEN,
  fetchTimeoutMs: 15_000,
  ldapHost: 'authentik-ldap',
  ldapPort: '3389',
  ldapBaseDn: LDAP_BASE_DN,
};

/**
 * Start the LDAP outpost (the image docker-compose.yml pins) with `token`, published on
 * a local port, and return that port. The outpost reaches the server by container name,
 * as `authentik-ldap` does in Compose.
 */
async function startLdapOutpost(token: string): Promise<number> {
  const port = freeLocalPort();
  const run = await sh(
    `docker run -d --name ${LDAP} --network ${NET} -p 127.0.0.1:${port}:3389 ` +
      `-e AUTHENTIK_HOST=http://${SERVER}:9000 -e AUTHENTIK_INSECURE=true -e AUTHENTIK_TOKEN=${token} ` +
      AUTHENTIK_LDAP_IMAGE,
    180_000,
  );
  if (!run.ok) throw new Error(`failed to start the LDAP outpost: ${run.stderr}`);
  return port;
}

/**
 * Bind as `bindDn` and search the users subtree for `cn=<cn>`, retrying while the outpost starts and
 * fetches its configuration. Returns the first answer whose bind succeeded; throws with
 * the outpost's log when none did in time.
 */
async function ldapBindAndFind(
  port: number,
  bindDn: string,
  password: string,
  cn: string,
  timeoutMs = 180_000,
): Promise<LdapProbeResult> {
  const start = Date.now();
  let last: LdapProbeResult | string;
  for (;;) {
    try {
      last = await ldapBindAndSearch({
        host: '127.0.0.1',
        port,
        bindDn,
        password,
        // The users subtree: Authentik also serves a same-named entry per user under
        // ou=virtual-groups, and this asks for the account itself.
        baseDn: `ou=users,${LDAP_BASE_DN}`,
        filter: { attribute: 'cn', value: cn },
        attributes: ['cn'],
      });
      if (last.bindResultCode === 0) return last;
    } catch (error) {
      last = error instanceof Error ? error.message : String(error);
    }
    if (Date.now() - start > timeoutMs) {
      const logs = await sh(`docker logs --tail 30 ${LDAP}`, 15_000);
      throw new Error(
        `the LDAP outpost did not accept the bind of ${bindDn} in ${timeoutMs} ms: ${JSON.stringify(last)}\n${logs.stdout}${logs.stderr}`,
      );
    }
    await new Promise((r) => setTimeout(r, 3_000));
  }
}

/** Authenticated GET against Authentik; returns { status, body }. */
async function akGet(path: string): Promise<{ status: number; body: unknown }> {
  const res = await fetch(`${BASE_URL}${path}`, { headers: { Authorization: `Bearer ${BOOTSTRAP_TOKEN}` } });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : undefined };
}

/** Authenticated POST (the admin token unless another is given); returns { status, body }. */
async function akPost(
  path: string,
  body: unknown,
  token = BOOTSTRAP_TOKEN,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await fetch(`${BASE_URL}${path}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  let parsed: Record<string, unknown> = { text };
  try {
    if (text) parsed = JSON.parse(text) as Record<string, unknown>;
  } catch {
    // not JSON: keep the text
  }
  return { status: res.status, body: parsed };
}

/** Run `fn` while recording `METHOD /pathname` of every request sent meanwhile (the provisioner's). */
async function requestsDuring<T>(fn: () => Promise<T>): Promise<{ result: T; requests: string[] }> {
  const original = globalThis.fetch;
  const requests: string[] = [];
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    requests.push(`${(init?.method ?? 'GET').toUpperCase()} ${url.pathname}`);
    return original(input, init);
  }) as typeof globalThis.fetch;
  try {
    return { result: await fn(), requests };
  } finally {
    globalThis.fetch = original;
  }
}

type Named = { pk: string; name: string };
type GroupView = Named & { roles: string[]; users: number[] };

/** The one role named `name`, and the permissions it holds as `app_label.codename`. */
async function roleNamed(name: string): Promise<{ uuid: string; permissions: Set<string> }> {
  const roles = (await akGet(`/api/v3/rbac/roles/?name=${encodeURIComponent(name)}`)) as {
    status: number;
    body: { results: Named[] };
  };
  expect(roles.status).toBe(200);
  const matching = roles.body.results.filter((r) => r.name === name);
  expect(matching.length).toBe(1);
  const perms = (await akGet(`/api/v3/rbac/permissions/?role=${matching[0].pk}&page_size=200`)) as {
    status: number;
    body: { results: Array<{ app_label: string; codename: string }> };
  };
  expect(perms.status).toBe(200);
  return { uuid: matching[0].pk, permissions: new Set(perms.body.results.map((p) => `${p.app_label}.${p.codename}`)) };
}

/** The one group named `name`, with its roles and members. */
async function groupNamed(name: string): Promise<GroupView> {
  const groups = (await akGet(`/api/v3/core/groups/?name=${encodeURIComponent(name)}`)) as {
    status: number;
    body: { results: GroupView[] };
  };
  expect(groups.status).toBe(200);
  const matching = groups.body.results.filter((g) => g.name === name);
  expect(matching.length).toBe(1);
  return matching[0];
}

/**
 * The provisioner account holds exactly PROVISIONER_PERMISSIONS through group
 * `hola-provisioner`, which carries role `hola-provisioner`. Returns the account's pk.
 */
async function expectProvisionerShape(): Promise<number> {
  const users = (await akGet('/api/v3/core/users/?username=hola-provisioner')) as {
    body: { results: Array<{ pk: number; is_superuser: boolean }> };
  };
  expect(users.body.results.length).toBe(1);
  const account = users.body.results[0];
  expect(account.is_superuser).toBe(false);

  const role = await roleNamed('hola-provisioner');
  expect([...role.permissions].sort()).toEqual([...PROVISIONER_PERMISSIONS].sort());
  const group = await groupNamed('hola-provisioner');
  expect(group.roles).toContain(role.uuid);
  expect(group.users).toContain(account.pk);
  return account.pk;
}

const SCOPED_CONFIG = (): AuthConfig => ({
  ...config,
  authentikApiToken: undefined,
  authentikBootstrapToken: BOOTSTRAP_TOKEN,
});

// Authentik's default flows/providers are created by a worker blueprint task that
// lags the API coming up: `/api/v3/admin/version/` answers OK well before
// `default-provider-authorization-implicit-consent` exists. Every provisioning mode
// resolves that authorization flow, so gate readiness on its existence too —
// otherwise a fast first test races the blueprint and 404s. Keeps the suite
// deterministic regardless of how quickly the API socket opens.
const AUTHZ_FLOW_SLUG = 'default-provider-authorization-implicit-consent';

async function waitForApi(timeoutMs = 300_000): Promise<void> {
  const start = Date.now();
  let apiReady = false;
  for (;;) {
    try {
      if (!apiReady) {
        const res = await fetch(`${BASE_URL}/api/v3/admin/version/`, {
          headers: { Authorization: `Bearer ${BOOTSTRAP_TOKEN}` },
          signal: AbortSignal.timeout(5_000),
        });
        apiReady = res.ok;
      }
      if (apiReady) {
        // Default authorization flow blueprint applied yet?
        const flow = await fetch(`${BASE_URL}/api/v3/flows/instances/${AUTHZ_FLOW_SLUG}/`, {
          headers: { Authorization: `Bearer ${BOOTSTRAP_TOKEN}` },
          signal: AbortSignal.timeout(5_000),
        });
        if (flow.ok) return;
      }
    } catch {
      // not up yet
    }
    if (Date.now() - start > timeoutMs) {
      const logs = await sh(`docker logs --tail 40 ${SERVER}`, 15_000);
      throw new Error(
        `Authentik not ready in ${timeoutMs}ms (api=${apiReady}, default flows pending). Last server logs:\n${logs.stdout}\n${logs.stderr}`,
      );
    }
    await new Promise((r) => setTimeout(r, 3_000));
  }
}

describe.skipIf(!dockerOk)('Authentik provisioner (real daemon)', () => {
  // Shared Authentik env for server + worker.
  const akEnv =
    `-e AUTHENTIK_SECRET_KEY=${SECRET_KEY} ` +
    `-e AUTHENTIK_POSTGRESQL__HOST=${PG} -e AUTHENTIK_POSTGRESQL__USER=authentik ` +
    `-e AUTHENTIK_POSTGRESQL__PASSWORD=${PG_PASS} -e AUTHENTIK_POSTGRESQL__NAME=authentik ` +
    `-e AUTHENTIK_BOOTSTRAP_TOKEN=${BOOTSTRAP_TOKEN} -e AUTHENTIK_BOOTSTRAP_PASSWORD=${PG_PASS} ` +
    authentikRunFlags(BASE_URL).join(' ');

  beforeAll(async () => {
    // Clean any leftovers from a prior aborted run.
    await sh(
      `docker rm -f ${LDAP} ${SERVER} ${WORKER} ${PG} 2>/dev/null; docker network rm ${NET} 2>/dev/null`,
      30_000,
    );
    await sh(`docker network create ${NET}`, 30_000);

    const pg = await sh(
      `docker run -d --name ${PG} --network ${NET} ` +
        `-e POSTGRES_USER=authentik -e POSTGRES_PASSWORD=${PG_PASS} -e POSTGRES_DB=authentik ${PG_IMAGE}`,
      120_000,
    );
    if (!pg.ok) throw new Error(`failed to start postgres: ${pg.stderr}`);

    const server = await sh(
      `docker run -d --name ${SERVER} --network ${NET} -p ${HOST_PORT}:9000 ${akEnv} ${IMAGE} server`,
      180_000,
    );
    if (!server.ok) throw new Error(`failed to start authentik-server: ${server.stderr}`);

    // The worker runs the bootstrap task that creates the akadmin user + API token,
    // so the API rejects the bootstrap token until the worker has run. Required.
    const worker = await sh(`docker run -d --name ${WORKER} --network ${NET} ${akEnv} ${IMAGE} worker`, 180_000);
    if (!worker.ok) throw new Error(`failed to start authentik-worker: ${worker.stderr}`);

    await waitForApi();
  }, 600_000);

  afterAll(async () => {
    await sh(
      `docker rm -f ${LDAP} ${SERVER} ${WORKER} ${PG} 2>/dev/null; docker network rm ${NET} 2>/dev/null`,
      60_000,
    );
  });

  test('native-oidc: provisions a real OAuth2 provider + application, then tears them down', async () => {
    const svc = new RealAuthentikProvisionerService(config);
    const result = await svc.provision({
      deploymentId: 'dep-oidc-0001abcd',
      appName: 'gitea',
      mode: 'native-oidc',
      host: 'gitea.example.com',
      oidc: {
        redirectPath: '/user/oauth2/authentik/callback',
        scopes: ['openid', 'profile', 'email'],
        env: { issuer: 'ISSUER', clientId: 'CID', clientSecret: 'SECRET', redirectUri: 'REDIRECT' },
      },
    });

    expect(result.ref.providerPk).toBeDefined();
    // The provider really exists and carries the credentials Hola generated.
    const provider = (await akGet(`/api/v3/providers/oauth2/${result.ref.providerPk}/`)) as {
      status: number;
      body: { client_id: string; redirect_uris: Array<{ url: string }>; grant_types: string[] };
    };
    expect(provider.status).toBe(200);
    expect(provider.body.client_id).toBe(result.env.CID);
    expect(JSON.stringify(provider.body.redirect_uris)).toContain(
      'https://gitea.example.com/user/oauth2/authentik/callback',
    );
    // Authentik 2026.5+ refuses a grant type the provider does not list, and a provider
    // created through the API without the list gets an empty one.
    expect([...provider.body.grant_types].sort()).toEqual(['authorization_code', 'refresh_token']);

    // The application exists and points at the provider.
    const app = await akGet(`/api/v3/core/applications/${result.ref.applicationSlug}/`);
    expect(app.status).toBe(200);

    // Deprovision removes both.
    await svc.deprovision({ deploymentId: 'dep-oidc-0001abcd', ref: result.ref });
    expect((await akGet(`/api/v3/providers/oauth2/${result.ref.providerPk}/`)).status).toBe(404);
    expect((await akGet(`/api/v3/core/applications/${result.ref.applicationSlug}/`)).status).toBe(404);
  }, 120_000);

  test('forward-auth: provisions a proxy provider and binds the embedded outpost', async () => {
    const svc = new RealAuthentikProvisionerService(config);
    const result = await svc.provision({
      deploymentId: 'dep-fwd-0002abcd',
      appName: 'grafana',
      mode: 'forward-auth',
      host: 'grafana.example.com',
    });

    expect(result.ref.providerPk).toBeDefined();
    expect(result.middleware?.outpostUrl).toBe(BASE_URL);

    // Proxy provider exists with the app's external host.
    const provider = (await akGet(`/api/v3/providers/proxy/${result.ref.providerPk}/`)) as {
      status: number;
      body: { external_host: string };
    };
    expect(provider.status).toBe(200);
    expect(provider.body.external_host).toBe('https://grafana.example.com');

    // The embedded outpost now lists the provider.
    const outpost = (await akGet(`/api/v3/outposts/instances/${result.ref.outpostPk}/`)) as {
      status: number;
      body: { providers: number[] };
    };
    expect(outpost.status).toBe(200);
    expect(outpost.body.providers).toContain(result.ref.providerPk!);

    await svc.deprovision({ deploymentId: 'dep-fwd-0002abcd', ref: result.ref });
    expect((await akGet(`/api/v3/providers/proxy/${result.ref.providerPk}/`)).status).toBe(404);
    // And the outpost no longer lists it.
    const after = (await akGet(`/api/v3/outposts/instances/${result.ref.outpostPk}/`)) as {
      status: number;
      body: { providers: number[] };
    };
    expect(after.body.providers).not.toContain(result.ref.providerPk!);
  }, 120_000);

  // Regression for #267: `hola restart`/redeploy of a forward-auth app re-runs
  // provisioning with the persisted ref (the idempotent reuse path), which PATCHes
  // the existing proxy provider. Authentik's ProxyProvider serializer validates the
  // payload against `attrs.get("mode", ProxyMode.PROXY)`, so a PATCH that omits
  // `mode` is validated as PROXY — which rejects a forward-auth provider's
  // (correctly empty) internal_host with HTTP 400. The reuse PATCH must resend
  // `mode: forward_single`. This drives the real reuse path end-to-end: without the
  // fix the second provision throws 400; with it, the provider is updated in place.
  test('forward-auth reuse (restart/redeploy): re-provisioning with the saved ref succeeds and refreshes the host', async () => {
    const svc = new RealAuthentikProvisionerService(config);
    const deploymentId = 'dep-fwd-reuse-0003';

    // First install.
    const first = await svc.provision({
      deploymentId,
      appName: 'uptimekuma',
      mode: 'forward-auth',
      host: 'uptimekuma.example.com',
    });
    expect(first.ref.providerPk).toBeDefined();
    expect(first.ref.mode).toBe('forward-auth');

    // Restart/redeploy: same deployment, now carrying the persisted ref, and a new
    // external host (proves the PATCH actually applied). This is the exact call
    // `runLifecycleJob`'s restart branch makes via `provisionAuth`.
    const second = await svc.provision({
      deploymentId,
      appName: 'uptimekuma',
      mode: 'forward-auth',
      host: 'uptimekuma-2.example.com',
      existingRef: first.ref,
    });

    // Same provider reused (not a new one), host refreshed, middleware still emitted.
    expect(second.ref.providerPk).toBe(first.ref.providerPk);
    expect(second.middleware?.outpostUrl).toBe(BASE_URL);

    const provider = (await akGet(`/api/v3/providers/proxy/${first.ref.providerPk}/`)) as {
      status: number;
      body: { external_host: string; internal_host: string; mode: string };
    };
    expect(provider.status).toBe(200);
    expect(provider.body.external_host).toBe('https://uptimekuma-2.example.com');
    // Still a forward-auth provider (empty internal_host), not silently flipped to proxy.
    expect(provider.body.internal_host).toBe('');

    await svc.deprovision({ deploymentId, ref: second.ref });
    expect((await akGet(`/api/v3/providers/proxy/${first.ref.providerPk}/`)).status).toBe(404);
  }, 120_000);

  test('the Base URL system setting is the origin passed as AUTHENTIK_WEB__BASE_URL', async () => {
    // Authentik 2026.11 does not start on an instance without one; Compose sets it from
    // HOLA_AUTHENTIK_PUBLIC_URL, this suite from the origin it reaches Authentik at.
    const settings = (await akGet('/api/v3/admin/settings/')) as { status: number; body: { base_url?: string } };
    expect(settings.status).toBe(200);
    expect(settings.body.base_url?.replace(/\/$/, '')).toBe(BASE_URL);
  }, 60_000);

  test('every permission the provisioner role holds names exactly one Authentik permission', async () => {
    for (const perm of PROVISIONER_PERMISSIONS) {
      const [app, codename] = perm.split('.');
      const found = (await akGet(`/api/v3/rbac/permissions/?codename=${codename}&content_type__app_label=${app}`)) as {
        status: number;
        body: { results: unknown[] };
      };
      expect(found.status).toBe(200);
      expect({ perm, matches: found.body.results.length }).toEqual({ perm, matches: 1 });
    }
  }, 120_000);

  test('an install upgraded from direct grants converges onto the role, and its old grant is left alone', async () => {
    // What installs made by earlier releases hold: the hola-provisioner account with
    // its permissions assigned to it directly. On Authentik 2025.12 and later that
    // endpoint is gone and the upgrade has moved the grant to ak-migrated-role--user-<pk>.
    const legacySet = [...PROVISIONER_PERMISSIONS];
    const created = await akPost('/api/v3/core/users/service_account/', {
      name: 'hola-provisioner',
      create_group: false,
    });
    expect(created.status).toBe(200);
    const userPk = created.body.user_pk as number;
    const direct = await akPost(`/api/v3/rbac/permissions/assigned_by_users/${userPk}/assign/`, {
      permissions: [...legacySet, 'authentik_core.assign_user_permissions'],
    });
    let migratedRole: string | undefined;
    if (direct.status === 404 || direct.status === 405) {
      const role = await akPost('/api/v3/rbac/roles/', { name: `ak-migrated-role--user-${userPk}` });
      expect(role.status).toBe(201);
      migratedRole = role.body.pk as string;
      expect(
        (await akPost(`/api/v3/rbac/permissions/assigned_by_roles/${migratedRole}/assign/`, { permissions: legacySet }))
          .status,
      ).toBe(200);
      expect((await akPost(`/api/v3/rbac/roles/${migratedRole}/add_user/`, { pk: userPk })).status).toBe(204);
    } else {
      expect(direct.status).toBe(200);
    }

    const svc = new RealAuthentikProvisionerService(SCOPED_CONFIG());
    const oidc = await svc.provision({
      deploymentId: 'dep-upgraded-oidc-01',
      appName: 'gitea',
      mode: 'native-oidc',
      host: 'upgraded.example.com',
      oidc: {
        redirectPath: '/cb',
        scopes: ['openid'],
        env: { issuer: 'I', clientId: 'C', clientSecret: 'S', redirectUri: 'R' },
      },
    });
    expect((await akGet(`/api/v3/providers/oauth2/${oidc.ref.providerPk}/`)).status).toBe(200);
    await svc.deprovision({ deploymentId: 'dep-upgraded-oidc-01', ref: oidc.ref });

    expect(await expectProvisionerShape()).toBe(userPk);
    if (migratedRole) {
      expect((await akGet(`/api/v3/rbac/roles/${migratedRole}/`)).status).toBe(200);
    } else {
      const held = (await akGet(`/api/v3/rbac/permissions/?user=${userPk}&page_size=200`)) as {
        body: { results: Array<{ codename: string }> };
      };
      expect(held.body.results.some((p) => p.codename === 'add_application')).toBe(true);
    }

    // A second process changes nothing: still one role, one group, one membership. It
    // reads the role's permissions and, the role holding them all, makes no assign POST.
    const second = await requestsDuring(() => new RealAuthentikProvisionerService(SCOPED_CONFIG()).healthCheck());
    expect(second.result.healthy).toBe(true);
    expect(second.requests).toContain('GET /api/v3/rbac/permissions/');
    expect(second.requests.filter((r) => r.startsWith('POST ') && r.endsWith('/assign/'))).toEqual([]);
    expect(await expectProvisionerShape()).toBe(userPk);
  }, 180_000);

  test('the scoped account cannot grant itself, or anyone, a permission', async () => {
    const svc = new RealAuthentikProvisionerService(SCOPED_CONFIG());
    expect((await svc.healthCheck()).healthy).toBe(true);
    const key = (await akGet('/api/v3/core/tokens/hola-provisioner-token/view_key/')) as { body: { key: string } };
    expect(key.body.key).toBeTruthy();
    const { uuid } = await roleNamed('hola-provisioner');

    expect(
      (
        await akPost(
          `/api/v3/rbac/permissions/assigned_by_roles/${uuid}/assign/`,
          { permissions: ['authentik_core.add_token'] },
          key.body.key,
        )
      ).status,
    ).toBe(403);
    expect((await akPost('/api/v3/rbac/roles/', { name: 'hola-it-escalation' }, key.body.key)).status).toBe(403);
  }, 120_000);

  test('scoped-token bootstrap: self-mints a non-superuser token and provisions with it', async () => {
    // No direct API token — force the self-bootstrap path from the admin token.
    const svc = new RealAuthentikProvisionerService({
      ...config,
      authentikApiToken: undefined,
      authentikBootstrapToken: BOOTSTRAP_TOKEN,
    });

    // native-oidc through the scoped token (exercises provider/app/flows/scope mappings).
    const oidc = await svc.provision({
      deploymentId: 'dep-scoped-oidc-01',
      appName: 'gitea',
      mode: 'native-oidc',
      host: 'g.example.com',
      oidc: {
        redirectPath: '/cb',
        scopes: ['openid', 'email'],
        env: { issuer: 'I', clientId: 'C', clientSecret: 'S', redirectUri: 'R' },
      },
    });
    expect((await akGet(`/api/v3/providers/oauth2/${oidc.ref.providerPk}/`)).status).toBe(200);
    await svc.deprovision({ deploymentId: 'dep-scoped-oidc-01', ref: oidc.ref });

    // native-ldap through the scoped token (exercises create_user + set_password + joining
    // the search group, which the start-up pass ensures with the admin token).
    await svc.ensureLdapOutpost();
    const ldap = await svc.provision({
      deploymentId: 'dep-scoped-ldap-01',
      appName: 'nextcloud',
      mode: 'native-ldap',
      host: 'nc.example.com',
      ldap: { env: { host: 'H', port: 'P', bindDn: 'BIND_DN', bindPassword: 'BIND_PW', baseDn: 'BASE_DN' } },
    });
    expect((await akGet(`/api/v3/core/users/${ldap.ref.bindAccountPk}/`)).status).toBe(200);
    expect((await groupNamed('hola-ldap-bind')).users).toContain(ldap.ref.bindAccountPk!);
    await svc.deprovision({ deploymentId: 'dep-scoped-ldap-01', ref: ldap.ref });

    // The bootstrapped service account exists, is NOT a superuser, and holds its
    // permissions through group hola-provisioner and its role.
    await expectProvisionerShape();
  }, 180_000);

  test('forward-auth with allowedGroups through the scoped token: creates the group, binds it, then deprovisions (#621)', async () => {
    // Scoped token only (minted from the admin token): the policy-binding calls need
    // the view/add/delete_policybinding permissions in PROVISIONER_PERMISSIONS.
    const svc = new RealAuthentikProvisionerService({
      ...config,
      authentikApiToken: undefined,
      authentikBootstrapToken: BOOTSTRAP_TOKEN,
    });
    const result = await svc.provision({
      deploymentId: 'dep-fwdgrp-0001abcd',
      appName: 'grafana',
      mode: 'forward-auth',
      host: 'grafana-groups.example.com',
      forwardAuth: { allowedGroups: ['hola-it-finance'] },
    });
    const slug = result.ref.applicationSlug as string;

    const app = (await akGet(`/api/v3/core/applications/${slug}/`)) as { status: number; body: { pk: string } };
    expect(app.status).toBe(200);
    const group = (await akGet('/api/v3/core/groups/?name=hola-it-finance')) as {
      body: { results: Array<{ pk: string }> };
    };
    expect(group.body.results.length).toBe(1);

    // The binding really exists: this application is bound to that group.
    const bindings = (await akGet(`/api/v3/policies/bindings/?target=${app.body.pk}`)) as {
      status: number;
      body: { results: Array<{ group: string | null }> };
    };
    expect(bindings.status).toBe(200);
    expect(bindings.body.results.map((b) => b.group)).toEqual([group.body.results[0].pk]);

    // Reusing the saved ref (restart path) reconciles idempotently: still one binding.
    await svc.provision({
      deploymentId: 'dep-fwdgrp-0001abcd',
      appName: 'grafana',
      mode: 'forward-auth',
      host: 'grafana-groups.example.com',
      forwardAuth: { allowedGroups: ['hola-it-finance'] },
      existingRef: result.ref,
    });
    const again = (await akGet(`/api/v3/policies/bindings/?target=${app.body.pk}`)) as {
      body: { results: unknown[] };
    };
    expect(again.body.results.length).toBe(1);

    await svc.deprovision({ deploymentId: 'dep-fwdgrp-0001abcd', ref: result.ref });
    expect((await akGet(`/api/v3/core/applications/${slug}/`)).status).toBe(404);
    // Remove the group this test created.
    await fetch(`${BASE_URL}/api/v3/core/groups/${group.body.results[0].pk}/`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${BOOTSTRAP_TOKEN}` },
    });
  }, 120_000);

  test('native-ldap: provisions a real bind service account, then deletes it', async () => {
    // The compose stack passes the admin token too; with it, the search group is
    // ensured on the first LDAP deploy even before the start-up pass ran.
    const svc = new RealAuthentikProvisionerService({ ...config, authentikBootstrapToken: BOOTSTRAP_TOKEN });
    const result = await svc.provision({
      deploymentId: 'dep-ldap-0003abcd',
      appName: 'nextcloud',
      mode: 'native-ldap',
      host: 'nextcloud.example.com',
      ldap: {
        env: { host: 'H', port: 'P', bindDn: 'BIND_DN', bindPassword: 'BIND_PW', baseDn: 'BASE_DN' },
      },
    });

    expect(result.ref.bindAccountPk).toBeDefined();
    expect(result.env.BIND_DN).toMatch(/^cn=hola-nextcloud-.*,ou=users,dc=hola,dc=internal$/);

    // The bind user really exists.
    const user = await akGet(`/api/v3/core/users/${result.ref.bindAccountPk}/`);
    expect(user.status).toBe(200);

    // ...and searches the directory through group hola-ldap-bind, whose role
    // hola-ldap-search holds exactly that permission.
    const role = await roleNamed('hola-ldap-search');
    expect([...role.permissions]).toEqual(['authentik_providers_ldap.search_full_directory']);
    const group = await groupNamed('hola-ldap-bind');
    expect(group.roles).toContain(role.uuid);
    expect(group.users).toContain(result.ref.bindAccountPk!);

    // ...and the app can really use it: the outpost accepts the bind with the DN and
    // password Hola hands the app, and the search finds the directory's users. The
    // outpost runs the provider's bind flow for every bind, so a bind flow that
    // refuses an unauthenticated request ("Flow does not apply to current user.")
    // fails here with result code 49.
    const outpost = await svc.ensureLdapOutpost();
    const provider = (await akGet('/api/v3/providers/ldap/?name__iexact=hola-ldap')) as {
      body: { results: Array<{ authorization_flow: string }> };
    };
    const bindFlow = (await akGet(
      `/api/v3/flows/instances/?flow_uuid=${provider.body.results[0]!.authorization_flow}`,
    )) as {
      body: { results: Array<{ slug: string; designation: string; authentication: string }> };
    };
    expect(bindFlow.body.results.map((f) => [f.slug, f.designation, f.authentication])).toEqual([
      ['default-authentication-flow', 'authentication', 'none'],
    ]);
    const port = await startLdapOutpost(outpost.token);
    const found = await ldapBindAndFind(port, result.env.BIND_DN!, result.env.BIND_PW!, 'akadmin');
    expect({ search: found.searchResultCode, dns: found.entries.map((e) => e.dn) }).toEqual({
      search: 0,
      dns: [`cn=akadmin,ou=users,${LDAP_BASE_DN}`],
    });
    // A wrong password is refused: the bind really checks the credentials.
    const refused = await ldapBindAndSearch({
      host: '127.0.0.1',
      port,
      bindDn: result.env.BIND_DN!,
      password: `${result.env.BIND_PW!}-wrong`,
      baseDn: LDAP_BASE_DN,
      filter: { attribute: 'cn', value: 'akadmin' },
      attributes: ['cn'],
    });
    expect({ bind: refused.bindResultCode, entries: refused.entries.length }).toEqual({ bind: 49, entries: 0 });

    // A redeploy keeps it there, without a second role or group.
    await svc.provision({
      deploymentId: 'dep-ldap-0003abcd',
      appName: 'nextcloud',
      mode: 'native-ldap',
      host: 'nextcloud.example.com',
      ldap: { env: { host: 'H', port: 'P', bindDn: 'BIND_DN', bindPassword: 'BIND_PW', baseDn: 'BASE_DN' } },
      existingRef: result.ref,
    });
    expect((await groupNamed('hola-ldap-bind')).users).toContain(result.ref.bindAccountPk!);
    await roleNamed('hola-ldap-search');

    await svc.deprovision({ deploymentId: 'dep-ldap-0003abcd', ref: result.ref });
    expect((await akGet(`/api/v3/core/users/${result.ref.bindAccountPk}/`)).status).toBe(404);
    await sh(`docker rm -f ${LDAP}`, 60_000);
  }, 600_000);

  test('scoped-token bootstrap admin: creates the missing recovery flow and mints a link', async () => {
    // Authentik 2025.x ships NO recovery flow, so the provisioner must create one.
    // Use the self-bootstrapped scoped token (not the superuser admin token) so this
    // also verifies the scoped permission set can add the flow + stage bindings.
    const svc = new RealAuthentikProvisionerService({
      ...config,
      authentikApiToken: undefined,
      authentikBootstrapToken: BOOTSTRAP_TOKEN,
      adminEmail: 'recovery-it@example.com',
    });

    // Precondition: confirm Authentik really ships no recovery flow out of the box.
    const before = (await akGet('/api/v3/flows/instances/?designation=recovery')) as {
      status: number;
      body: { results: unknown[] };
    };
    expect(before.body.results.length).toBe(0);

    await svc.ensureAdminGroup('hola-admins');
    const result = await svc.ensureBootstrapAdmin('hola-admins');

    expect(result.recoveryLink).toBeTruthy();
    expect(result.recoveryLink).toContain('/if/flow/');
    // Lands on the dashboard after set-password+login, not Authentik's app library.
    expect(new URL(result.recoveryLink!).searchParams.get('next')).toBe('/application/launch/hola-dashboard/');

    // The recovery flow now exists, is bound to the default brand, and has the two
    // reused stages (prompt + user-write) PLUS the appended Login stage so setting
    // the password also signs the operator in.
    const after = (await akGet('/api/v3/flows/instances/?designation=recovery')) as {
      status: number;
      body: { results: Array<{ pk: string; slug: string }> };
    };
    const flow = after.body.results.find((f) => f.slug === 'hola-recovery');
    expect(flow).toBeDefined();
    const brand = (await akGet('/api/v3/core/brands/?default=true')) as {
      status: number;
      body: { results: Array<{ flow_recovery: string | null }> };
    };
    expect(brand.body.results[0].flow_recovery).toBe(flow!.pk);
    const bindings = (await akGet(`/api/v3/flows/bindings/?target=${flow!.pk}`)) as {
      status: number;
      body: { results: Array<{ stage: string; order: number }> };
    };
    expect(bindings.body.results.length).toBe(3);
    // The final (highest-order) binding is Authentik's user_login stage, so
    // setting the password also signs the operator in. Resolve it the same way
    // the code does: /api/v3/stages/all/ filtered by component (it ignores
    // name__iexact and lists a password stage first — the original bug).
    const lastStage = [...bindings.body.results].sort((a, b) => b.order - a.order)[0].stage;
    const allStages = (await akGet('/api/v3/stages/all/')) as {
      status: number;
      body: { results: Array<{ pk: string; name: string; component: string }> };
    };
    const expectedLogin = allStages.body.results.find(
      (s) => s.component === 'ak-stage-user-login-form' && s.name === 'default-authentication-login',
    );
    expect(expectedLogin).toBeDefined();
    expect(lastStage).toBe(expectedLogin!.pk);
  }, 180_000);
});
