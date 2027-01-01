/**
 * Auth provisioning lifecycle tests (epic #89, PR1).
 *
 * Verifies that when a catalog app declares a `native-oidc` auth block, the
 * deploy lifecycle provisions an OIDC client, injects the returned env into the
 * materialized compose (ingress service), persists the provisioned ref, reuses
 * it on re-deploy, tears it down on delete (but not on stop), and fails the
 * deploy cleanly when provisioning fails. Uses a spy provisioner — no network.
 */

import { describe, test, expect, beforeEach, afterEach } from 'bun:test';
import { mkdtemp, rm, readFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { parse } from 'yaml';

import { RealDeploymentService } from '../../services/core/deployment';
import { RealDraftService } from '../../services/core/draft';
import { RealStorageService } from '../../services/core/storage';
import { RealRoutingService } from '../../services/core/routing';
import { RealDatabaseService } from '../../services/core/database';
import { RealLoggingService } from '../../services/core/logging';
import { RealJobService } from '../../services/core/jobs';
import { MockDockerService, type DockerService } from '../../services/core/docker';
import { ProvisioningError } from '../../middleware/error-mapping';
import { NoneProvisionerService } from '../../services/core/provisioner';
import { RealContractTokenService } from '../../services/auth/contract-tokens';
import type {
  ProvisionerService,
  ProvisionInput,
  ProvisionResult,
  DeprovisionInput,
  PlatformOidcInput,
  PlatformOidcResult,
} from '../../services/core/provisioner';
import type { AppAuthConfig } from '@hola/shared';

type CatalogArg = ConstructorParameters<typeof RealDraftService>[1];
type ValidationArg = ConstructorParameters<typeof RealDraftService>[2];

const OIDC_AUTH: AppAuthConfig = {
  mode: 'native-oidc',
  oidc: {
    redirectPath: '/user/oauth2/authentik/callback',
    scopes: ['openid', 'profile', 'email'],
    env: {
      issuer: 'GITEA_OIDC_ISSUER',
      clientId: 'GITEA_OIDC_CLIENT_ID',
      clientSecret: 'GITEA_OIDC_CLIENT_SECRET',
      redirectUri: 'GITEA_OIDC_REDIRECT',
    },
  },
};

function makeCatalog(auth?: AppAuthConfig, consumes?: string[], provides?: string[]): CatalogArg {
  return {
    getApp: async (appId: string) => ({ id: appId, name: 'Gitea', icon: '🍵' }),
    getVersionDetail: async () => ({
      defaultEnv: [],
      defaults: { ports: [{ host: 3000, container: 3000, protocol: 'tcp' as const }], volumes: [] },
      auth,
      consumes,
      provides,
    }),
  } as unknown as CatalogArg;
}

function makeValidation(): ValidationArg {
  return {
    validateDraft: async () => ({ ok: true, errors: [], warnings: [] }),
    preflightCheck: async () => ({ ok: true, checks: [] }),
  } as unknown as ValidationArg;
}

const COMPOSE = 'services:\n  gitea:\n    image: gitea/gitea:1.21.0\n';

/** Records every provision/deprovision call; can be told to fail the next provision. */
class SpyProvisioner implements ProvisionerService {
  provisions: ProvisionInput[] = [];
  deprovisions: DeprovisionInput[] = [];
  failNext = false;

  async healthCheck() {
    return { healthy: true, lastCheck: new Date() };
  }

  async waitUntilReady() {
    return { ready: true, boundMs: 0 };
  }

  assertCanProvisionAuthMode(): void {
    // Spy backs every mode (it has a real provider in these tests).
  }

  // MCP OAuth (spec 002 slice 04): not exercised by these tests.
  async ensureMcpResource(): Promise<never> {
    throw new ProvisioningError('not used by this spy');
  }
  async setMcpAccess(): Promise<{ username?: string }> {
    return {};
  }
  async deleteMcpAccessTokens(): Promise<void> {}

  async provision(input: ProvisionInput): Promise<ProvisionResult> {
    this.provisions.push(input);
    if (this.failNext) throw new ProvisioningError('simulated provisioning failure');
    if (input.mode === 'native-oidc' && input.oidc) {
      const redirectUri = `https://${input.host}${input.oidc.redirectPath}`;
      const issuer = 'https://auth.example.com/application/o/gitea-x/';
      const names = input.oidc.env;
      const env = names
        ? {
            [names.issuer]: issuer,
            [names.clientId]: 'cid-123',
            [names.clientSecret]: 'csecret-456',
            ...(names.redirectUri ? { [names.redirectUri]: redirectUri } : {}),
          }
        : {};
      return {
        env,
        credentials: { clientId: 'cid-123', clientSecret: 'csecret-456', issuer, redirectUri },
        ref: input.existingRef ?? {
          mode: 'native-oidc',
          providerPk: 42,
          applicationSlug: 'gitea-x',
          clientId: 'cid-123',
        },
      };
    }
    if (input.mode === 'forward-auth') {
      return {
        env: {},
        ref: input.existingRef ?? { mode: 'forward-auth', providerPk: 7, applicationSlug: 'gitea-x', outpostPk: 1 },
        middleware: { name: 'ak-gitea-x', outpostUrl: 'http://authentik-server:9000' },
      };
    }
    if (input.mode === 'native-ldap' && input.ldap) {
      const e = input.ldap.env;
      return {
        env: {
          [e.host]: 'authentik-ldap',
          [e.port]: '3389',
          [e.bindDn]: 'cn=svc,ou=users,dc=hola,dc=internal',
          [e.bindPassword]: 'ldap-pw',
          [e.baseDn]: 'dc=hola,dc=internal',
        },
        ref: input.existingRef ?? { mode: 'native-ldap', bindAccountPk: 9 },
      };
    }
    return { env: {}, ref: { mode: input.mode } };
  }

  async deprovision(input: DeprovisionInput): Promise<void> {
    this.deprovisions.push(input);
  }

  async provisionPlatformOidc(input: PlatformOidcInput): Promise<PlatformOidcResult> {
    const clientId = 'dashboard-cid';
    return {
      issuer: 'https://auth.example.com/application/o/hola-dashboard/',
      clientId,
      redirectUri: `https://${input.host}${input.redirectPath}`,
      audience: clientId,
    };
  }

  async ensureAdminGroup(): Promise<void> {}

  async ensureBootstrapAdmin(): Promise<{ created: boolean; recoveryLink?: string }> {
    return { created: false };
  }

  async ensureLdapOutpost(): Promise<{ token: string; baseDn: string }> {
    return { token: 'spy-ldap-outpost-token', baseDn: 'dc=hola,dc=internal' };
  }
}

async function waitForJob(jobs: RealJobService, id: string, timeoutMs = 5000) {
  const start = Date.now();
  for (;;) {
    const job = await jobs.getJob(id);
    if (job && (job.status === 'completed' || job.status === 'failed')) return job;
    if (Date.now() - start > timeoutMs) throw new Error(`Job ${id} did not finish (last status: ${job?.status})`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

describe('Auth provisioning lifecycle', () => {
  let dataRoot: string;

  beforeEach(async () => {
    dataRoot = await mkdtemp(join(tmpdir(), 'hola-auth-'));
  });

  afterEach(async () => {
    await rm(dataRoot, { recursive: true, force: true });
  });

  function makeSystem(
    opts: {
      auth?: AppAuthConfig;
      consumes?: string[];
      provides?: string[];
      provisioner?: ProvisionerService;
      docker?: DockerService;
      withContractTokens?: boolean;
    } = {},
  ) {
    const storage = new RealStorageService({ holaDir: dataRoot });
    const database = new RealDatabaseService(storage);
    const logging = new RealLoggingService(storage);
    const jobs = new RealJobService(database, logging);
    const routing = new RealRoutingService(storage, { baseDomain: 'local.hola' });
    const drafts = new RealDraftService(
      storage,
      makeCatalog(opts.auth, opts.consumes, opts.provides),
      makeValidation(),
    );
    const provisioner = opts.provisioner ?? new SpyProvisioner();
    const docker = opts.docker ?? new MockDockerService();
    const contractTokens = opts.withContractTokens ? new RealContractTokenService(storage) : undefined;
    const deployments = new RealDeploymentService(
      storage,
      jobs,
      docker,
      drafts,
      routing,
      logging,
      provisioner,
      undefined,
      undefined,
      undefined,
      contractTokens,
    );
    return { storage, jobs, drafts, deployments, provisioner, contractTokens };
  }

  // A provider whose contract work runs in a SECOND service — the shape
  // `restore@1` forces, since Backrest has no restore-triggered hook (#509).
  const MULTI_SERVICE_COMPOSE =
    'services:\n  gitea:\n    image: gitea/gitea:1.0.0\n  sidekick:\n    image: gitea/gitea:1.0.0\n    environment:\n      MY_KNOB: "true"\n';

  async function finalizedMultiServiceDraft(drafts: RealDraftService): Promise<string> {
    const { draftId } = await drafts.createDraft({ appId: 'gitea', version: '1.0.0' });
    await drafts.updateDraft(draftId, { composeOverride: MULTI_SERVICE_COMPOSE });
    await drafts.finalizeDraft(draftId);
    return draftId;
  }

  async function finalizedDraft(drafts: RealDraftService): Promise<string> {
    const { draftId } = await drafts.createDraft({ appId: 'gitea', version: '1.0.0' });
    await drafts.updateDraft(draftId, { composeOverride: COMPOSE });
    await drafts.finalizeDraft(draftId);
    return draftId;
  }

  async function readMaterializedEnv(
    storage: RealStorageService,
    deploymentId: string,
  ): Promise<Record<string, unknown>> {
    const raw = await storage.readFileAsString(`deployments/${deploymentId}/runtime/docker-compose.yml`);
    const doc = parse(raw) as { services?: Record<string, { environment?: Record<string, unknown> }> };
    return doc.services?.gitea?.environment ?? {};
  }

  test('native-oidc: provisions, injects env into the ingress service, persists the ref', async () => {
    const sys = makeSystem({ auth: OIDC_AUTH });
    const spy = sys.provisioner as SpyProvisioner;

    const created = await sys.deployments.createFromDraft({ draftId: await finalizedDraft(sys.drafts), name: 'gitea' });
    const job = await waitForJob(sys.jobs, created.jobId!);
    expect(job.status).toBe('completed');

    // Provisioner was called once with the app's host + oidc mapping.
    expect(spy.provisions).toHaveLength(1);
    expect(spy.provisions[0].mode).toBe('native-oidc');
    expect(spy.provisions[0].host).toBe('gitea.local.hola');
    expect(spy.provisions[0].existingRef).toBeUndefined();

    // Env was injected onto the ingress service under the app's expected names.
    const env = await readMaterializedEnv(sys.storage, created.deploymentId);
    expect(env.GITEA_OIDC_CLIENT_ID).toBe('cid-123');
    expect(env.GITEA_OIDC_CLIENT_SECRET).toBe('csecret-456');
    expect(env.GITEA_OIDC_REDIRECT).toBe('https://gitea.local.hola/user/oauth2/authentik/callback');
    expect(env.GITEA_OIDC_ISSUER).toBe('https://auth.example.com/application/o/gitea-x/');

    // The provisioned ref is persisted on the deployment metadata.
    const meta = JSON.parse(await sys.storage.readFileAsString(`deployments/${created.deploymentId}/metadata.json`));
    expect(meta.metadata.auth.mode).toBe('native-oidc');
    expect(meta.metadata.auth.ref.providerPk).toBe(42);
  });

  test('materializes appEnv + provisioned env into a runtime .env so Compose ${VAR} interpolation resolves', async () => {
    const sys = makeSystem({ auth: OIDC_AUTH });

    // A draft whose compose DERIVES values via `${VAR}` interpolation: an internal
    // DB password from the app's own env, and an OIDC discovery URL from the
    // provisioned issuer (the exact pattern mealie uses). Without a runtime .env
    // these resolve to blank.
    const { draftId } = await sys.drafts.createDraft({ appId: 'gitea', version: '1.0.0' });
    await sys.drafts.updateDraft(draftId, {
      composeOverride:
        'services:\n  gitea:\n    image: gitea/gitea:1.21.0\n' +
        '    environment:\n' +
        '      DB_PASSWORD: "${POSTGRES_PASSWORD}"\n' +
        '      OIDC_CONFIG_URL: "${GITEA_OIDC_ISSUER}.well-known/openid-configuration"\n',
      appEnv: [{ key: 'POSTGRES_PASSWORD', value: 's3cr3t #1', isSecret: true }],
    });
    await sys.drafts.finalizeDraft(draftId);

    const created = await sys.deployments.createFromDraft({ draftId, name: 'gitea' });
    const job = await waitForJob(sys.jobs, created.jobId!);
    expect(job.status).toBe('completed');

    // The runtime .env carries BOTH the app env and the provisioned auth env, quoted
    // so a value with a space/`#` survives.
    const dotenv = await sys.storage.readFileAsString(`deployments/${created.deploymentId}/runtime/.env`);
    expect(dotenv).toContain('POSTGRES_PASSWORD="s3cr3t #1"');
    expect(dotenv).toContain('GITEA_OIDC_ISSUER="https://auth.example.com/application/o/gitea-x/"');
  });

  test('resolves ${HOLA_USER_EMAIL} in the materialized compose to the installing user email + persists installedBy', async () => {
    const sys = makeSystem();
    const { draftId } = await sys.drafts.createDraft({ appId: 'gitea', version: '1.0.0' });
    await sys.drafts.updateDraft(draftId, {
      composeOverride:
        'services:\n  gitea:\n    image: gitea/gitea:1.21.0\n' +
        '    environment:\n' +
        '      ADMIN_EMAIL: "${HOLA_USER_EMAIL}"\n',
    });
    await sys.drafts.finalizeDraft(draftId);

    const created = await sys.deployments.createFromDraft({
      draftId,
      name: 'gitea',
      installedBy: { email: 'operator@example.com', name: 'Operator' },
    });
    const job = await waitForJob(sys.jobs, created.jobId!);
    expect(job.status).toBe('completed');

    const env = await readMaterializedEnv(sys.storage, created.deploymentId);
    expect(env.ADMIN_EMAIL).toBe('operator@example.com');

    // Persisted on metadata so the async deploy job (no request context) resolves it.
    const meta = JSON.parse(await sys.storage.readFileAsString(`deployments/${created.deploymentId}/metadata.json`));
    expect(meta.metadata.installedBy.email).toBe('operator@example.com');
  });

  test('resolves ${HOLA_USER_EMAIL} to an empty string when the installer has no email (admin-key / CLI install)', async () => {
    const sys = makeSystem();
    const { draftId } = await sys.drafts.createDraft({ appId: 'gitea', version: '1.0.0' });
    await sys.drafts.updateDraft(draftId, {
      composeOverride:
        'services:\n  gitea:\n    image: gitea/gitea:1.21.0\n' +
        '    environment:\n' +
        '      ADMIN_EMAIL: "${HOLA_USER_EMAIL}"\n',
    });
    await sys.drafts.finalizeDraft(draftId);

    // No installedBy — the token must resolve to empty rather than a literal token.
    const created = await sys.deployments.createFromDraft({ draftId, name: 'gitea' });
    const job = await waitForJob(sys.jobs, created.jobId!);
    expect(job.status).toBe('completed');

    const env = await readMaterializedEnv(sys.storage, created.deploymentId);
    // Resolves to empty (YAML may render an empty scalar as null) — the key point is
    // it's NOT the literal token. Apps that need a value use the `:-` fallback form.
    expect(env.ADMIN_EMAIL ?? '').toBe('');
  });

  test('resolves ${HOLA_USER_EMAIL} in appEnv VALUES too, so a defaultEnv default paired with a compose `:-` fallback works', async () => {
    const sys = makeSystem();
    const { draftId } = await sys.drafts.createDraft({ appId: 'gitea', version: '1.0.0' });
    // The app sets ADMIN_EMAIL's default to the token and reads it back with a
    // fallback (the Directus pattern) — the token lives in the env VALUE, not the
    // compose text, so it must be resolved when writing the runtime .env.
    await sys.drafts.updateDraft(draftId, {
      composeOverride:
        'services:\n  gitea:\n    image: gitea/gitea:1.21.0\n' +
        '    environment:\n' +
        '      ADMIN_EMAIL: "${ADMIN_EMAIL:-admin@example.com}"\n',
      appEnv: [{ key: 'ADMIN_EMAIL', value: '${HOLA_USER_EMAIL}', isSecret: false }],
    });
    await sys.drafts.finalizeDraft(draftId);

    // With an operator email the .env carries it verbatim (Compose uses it).
    const withEmail = await sys.deployments.createFromDraft({
      draftId,
      name: 'gitea',
      installedBy: { email: 'op@example.com' },
    });
    expect((await waitForJob(sys.jobs, withEmail.jobId!)).status).toBe('completed');
    const dotenv = await sys.storage.readFileAsString(`deployments/${withEmail.deploymentId}/runtime/.env`);
    expect(dotenv).toContain('ADMIN_EMAIL="op@example.com"');
  });

  test('${HOLA_USER_EMAIL} appEnv default resolves to empty (so the compose `:-` fallback applies) with no installer email', async () => {
    const sys = makeSystem();
    const { draftId } = await sys.drafts.createDraft({ appId: 'gitea', version: '1.0.0' });
    await sys.drafts.updateDraft(draftId, {
      composeOverride: 'services:\n  gitea:\n    image: gitea/gitea:1.21.0\n',
      appEnv: [{ key: 'ADMIN_EMAIL', value: '${HOLA_USER_EMAIL}', isSecret: false }],
    });
    await sys.drafts.finalizeDraft(draftId);

    const created = await sys.deployments.createFromDraft({ draftId, name: 'gitea' });
    expect((await waitForJob(sys.jobs, created.jobId!)).status).toBe('completed');
    const dotenv = await sys.storage.readFileAsString(`deployments/${created.deploymentId}/runtime/.env`);
    // Present but empty → Compose's `${ADMIN_EMAIL:-…}` fallback takes over.
    expect(dotenv).toContain('ADMIN_EMAIL=""');
  });

  test('exposes HOLA_USER_EMAIL as a runtime .env interpolation var so `${HOLA_USER_EMAIL:-fallback}` resolves (the Directus form)', async () => {
    const sys = makeSystem();
    const { draftId } = await sys.drafts.createDraft({ appId: 'gitea', version: '1.0.0' });
    // The recommended form: no wizard field, the fallback lives in the compose and
    // Compose (not the server) applies it — so the token expression is left intact
    // in the materialized compose and resolved from the runtime .env variable.
    await sys.drafts.updateDraft(draftId, {
      composeOverride:
        'services:\n  gitea:\n    image: gitea/gitea:1.21.0\n' +
        '    environment:\n' +
        '      ADMIN_EMAIL: "${HOLA_USER_EMAIL:-admin@example.com}"\n',
    });
    await sys.drafts.finalizeDraft(draftId);

    const created = await sys.deployments.createFromDraft({
      draftId,
      name: 'gitea',
      installedBy: { email: 'op@example.com' },
    });
    expect((await waitForJob(sys.jobs, created.jobId!)).status).toBe('completed');

    // The runtime .env supplies the variable Compose interpolates...
    const dotenv = await sys.storage.readFileAsString(`deployments/${created.deploymentId}/runtime/.env`);
    expect(dotenv).toContain('HOLA_USER_EMAIL="op@example.com"');
    // ...and the `:-` expression is preserved verbatim (NOT text-substituted), so
    // Compose applies the fallback itself.
    const raw = await sys.storage.readFileAsString(`deployments/${created.deploymentId}/runtime/docker-compose.yml`);
    expect(raw).toContain('${HOLA_USER_EMAIL:-admin@example.com}');
  });

  test('resolves ${HOLA_USER_USERNAME} three ways — bare in compose, in appEnv values, and as a `:-` interpolation var', async () => {
    const sys = makeSystem();
    const { draftId } = await sys.drafts.createDraft({ appId: 'gitea', version: '1.0.0' });
    await sys.drafts.updateDraft(draftId, {
      composeOverride:
        'services:\n  gitea:\n    image: gitea/gitea:1.21.0\n' +
        '    environment:\n' +
        '      BARE: "${HOLA_USER_USERNAME}"\n' +
        '      FALLBACK: "${HOLA_USER_USERNAME:-}"\n',
      appEnv: [{ key: 'SEED_ADMIN', value: '${HOLA_USER_USERNAME}', isSecret: false }],
    });
    await sys.drafts.finalizeDraft(draftId);

    const created = await sys.deployments.createFromDraft({
      draftId,
      name: 'gitea',
      installedBy: { email: 'op@example.com', username: 'op', via: 'principal' },
    });
    expect((await waitForJob(sys.jobs, created.jobId!)).status).toBe('completed');

    const env = await readMaterializedEnv(sys.storage, created.deploymentId);
    expect(env.BARE).toBe('op');
    const dotenv = await sys.storage.readFileAsString(`deployments/${created.deploymentId}/runtime/.env`);
    expect(dotenv).toContain('HOLA_USER_USERNAME="op"');
    expect(dotenv).toContain('SEED_ADMIN="op"');
    const raw = await sys.storage.readFileAsString(`deployments/${created.deploymentId}/runtime/docker-compose.yml`);
    expect(raw).toContain('${HOLA_USER_USERNAME:-}');
    const meta = JSON.parse(await sys.storage.readFileAsString(`deployments/${created.deploymentId}/metadata.json`));
    expect(meta.metadata.installedBy).toEqual({ email: 'op@example.com', username: 'op', via: 'principal' });
  });

  test('${HOLA_USER_USERNAME} resolves to empty when nobody is attributable — an app must read that as "no admin to seed"', async () => {
    const sys = makeSystem();
    const { draftId } = await sys.drafts.createDraft({ appId: 'gitea', version: '1.0.0' });
    await sys.drafts.updateDraft(draftId, {
      composeOverride:
        'services:\n  gitea:\n    image: gitea/gitea:1.21.0\n' +
        '    environment:\n' +
        '      BARE: "${HOLA_USER_USERNAME}"\n',
      appEnv: [{ key: 'SEED_ADMIN', value: '${HOLA_USER_USERNAME}', isSecret: false }],
    });
    await sys.drafts.finalizeDraft(draftId);

    // An email-only installer (a record from before usernames were captured) has
    // no username either.
    const created = await sys.deployments.createFromDraft({
      draftId,
      name: 'gitea',
      installedBy: { email: 'op@example.com' },
    });
    expect((await waitForJob(sys.jobs, created.jobId!)).status).toBe('completed');
    const env = await readMaterializedEnv(sys.storage, created.deploymentId);
    expect(env.BARE ?? '').toBe('');
    const dotenv = await sys.storage.readFileAsString(`deployments/${created.deploymentId}/runtime/.env`);
    expect(dotenv).toContain('HOLA_USER_USERNAME=""');
    expect(dotenv).toContain('SEED_ADMIN=""');
  });

  test('native-oidc credentialsFile: writes the provisioned OIDC creds JSON into the data root before start (for a bundle sidecar to render)', async () => {
    const prev = process.env.HOLA_APPS_BIND_ROOT;
    process.env.HOLA_APPS_BIND_ROOT = join(dataRoot, 'apps');
    try {
      const auth: AppAuthConfig = {
        mode: 'native-oidc',
        oidc: {
          redirectPath: '/auth/login',
          scopes: ['openid', 'profile', 'email'],
          extraRedirectUris: ['https://${HOLA_APP_HOST}/user-settings', 'app.immich:///oauth-callback'],
          credentialsFile: { path: 'oidc.json' },
        },
      };
      const sys = makeSystem({ auth });
      const created = await sys.deployments.createFromDraft({
        draftId: await finalizedDraft(sys.drafts),
        name: 'gitea',
      });
      expect((await waitForJob(sys.jobs, created.jobId!)).status).toBe('completed');

      // A GENERIC creds file (not the app's config format) was written under
      // <HOLA_APPS_BIND_ROOT>/<deploymentId>/ (the host path ${HOLA_APP_DATA} maps to).
      const file = join(process.env.HOLA_APPS_BIND_ROOT, created.deploymentId, 'oidc.json');
      const doc = JSON.parse(await readFile(file, 'utf-8')) as {
        issuer: string;
        clientId: string;
        clientSecret: string;
        redirectUri: string;
      };
      expect(doc.clientId).toBe('cid-123');
      expect(doc.clientSecret).toBe('csecret-456');
      expect(doc.issuer).toBe('https://auth.example.com/application/o/gitea-x/');
      expect(doc.redirectUri).toBe('https://gitea.local.hola/auth/login');

      // The provisioner received the extra redirect URIs to register on the client.
      const spy = sys.provisioner as SpyProvisioner;
      expect(spy.provisions[0].oidc?.extraRedirectUris).toEqual([
        'https://${HOLA_APP_HOST}/user-settings',
        'app.immich:///oauth-callback',
      ]);
    } finally {
      if (prev === undefined) delete process.env.HOLA_APPS_BIND_ROOT;
      else process.env.HOLA_APPS_BIND_ROOT = prev;
    }
  });

  test('resolves install tokens (${HOLA_APP_HOST} / ${HOLA_BASE_DOMAIN}) in app env', async () => {
    const sys = makeSystem({ auth: undefined });
    const compose = [
      'services:',
      '  gitea:',
      '    image: gitea/gitea:1.21.0',
      '    environment:',
      '      ROOT_URL: https://${HOLA_APP_HOST}/',
      '      ALLOWED_HOST: ${HOLA_APP_HOST}',
      '      BASE: ${HOLA_BASE_DOMAIN}',
      '',
    ].join('\n');
    const { draftId } = await sys.drafts.createDraft({ appId: 'gitea', version: '1.0.0' });
    await sys.drafts.updateDraft(draftId, { composeOverride: compose });
    await sys.drafts.finalizeDraft(draftId);

    const created = await sys.deployments.createFromDraft({ draftId, name: 'gitea' });
    expect((await waitForJob(sys.jobs, created.jobId!)).status).toBe('completed');

    const env = await readMaterializedEnv(sys.storage, created.deploymentId);
    // baseDomain is local.hola, app is gitea -> host gitea.local.hola
    expect(env.ROOT_URL).toBe('https://gitea.local.hola/');
    expect(env.ALLOWED_HOST).toBe('gitea.local.hola');
    expect(env.BASE).toBe('local.hola');
  });

  test('applies platform defaults (restart/logging/no-new-privileges) to every service, app wins', async () => {
    const sys = makeSystem({ auth: undefined });
    // app sets its own restart on one service; a second (non-ingress) service has none.
    const compose = [
      'services:',
      '  gitea:',
      '    image: gitea/gitea:1.21.0',
      '    restart: always',
      '  db:',
      '    image: postgres:16',
      '',
    ].join('\n');
    const { draftId } = await sys.drafts.createDraft({ appId: 'gitea', version: '1.0.0' });
    await sys.drafts.updateDraft(draftId, { composeOverride: compose });
    await sys.drafts.finalizeDraft(draftId);

    const created = await sys.deployments.createFromDraft({ draftId, name: 'gitea' });
    expect((await waitForJob(sys.jobs, created.jobId!)).status).toBe('completed');

    const raw = await sys.storage.readFileAsString(`deployments/${created.deploymentId}/runtime/docker-compose.yml`);
    const doc = parse(raw) as { services: Record<string, Record<string, unknown>> };

    // App's restart is kept; default fills the service that had none.
    expect(doc.services.gitea.restart).toBe('always');
    expect(doc.services.db.restart).toBe('unless-stopped');
    // Logging + hardening applied to BOTH services (defaults on).
    for (const svc of ['gitea', 'db']) {
      expect(doc.services[svc].logging).toEqual({
        driver: 'json-file',
        options: { 'max-size': '10m', 'max-file': '3' },
      });
      expect(doc.services[svc].security_opt).toEqual(['no-new-privileges:true']);
    }
  });

  test('writes registry.json into consumers (consumes: app-registry) on app-set change', async () => {
    const prev = process.env.HOLA_APPS_BIND_ROOT;
    process.env.HOLA_APPS_BIND_ROOT = join(dataRoot, 'apps');
    try {
      const sys = makeSystem({ consumes: ['app-registry'] });
      const finalizeFor = async (appId: string): Promise<string> => {
        const { draftId } = await sys.drafts.createDraft({ appId, version: '1.0.0' });
        await sys.drafts.updateDraft(draftId, { composeOverride: COMPOSE });
        await sys.drafts.finalizeDraft(draftId);
        return draftId;
      };

      // A registry consumer (e.g. a dashboard) installs first... (distinct apps
      // so their routing hosts don't collide).
      const consumer = await sys.deployments.createFromDraft({
        draftId: await finalizeFor('homepage'),
        name: 'homepage',
      });
      expect((await waitForJob(sys.jobs, consumer.jobId!)).status).toBe('completed');
      // ...then a second app installs, which must show up in the consumer's feed.
      const other = await sys.deployments.createFromDraft({ draftId: await finalizeFor('gitea'), name: 'gitea' });
      expect((await waitForJob(sys.jobs, other.jobId!)).status).toBe('completed');

      const feed = join(process.env.HOLA_APPS_BIND_ROOT, consumer.deploymentId, 'registry.json');
      const doc = JSON.parse(await readFile(feed, 'utf-8')) as {
        version: number;
        apps: Array<{ name: string; url?: string; status: string }>;
      };
      expect(doc.version).toBe(1); // versioned feed
      const names = doc.apps.map((a) => a.name);
      expect(names).toEqual(['gitea', 'homepage']); // sorted, both present
      expect(doc.apps.find((a) => a.name === 'gitea')?.url).toBe('https://gitea.local.hola');

      // The same feed in `app-registry/`, the directory a bundle mounts without
      // the rest of its data root (NESTED_BIND_SOURCE).
      const mountable = join(process.env.HOLA_APPS_BIND_ROOT, consumer.deploymentId, 'app-registry', 'registry.json');
      expect(await readFile(mountable, 'utf-8')).toBe(await readFile(feed, 'utf-8'));
    } finally {
      if (prev === undefined) delete process.env.HOLA_APPS_BIND_ROOT;
      else process.env.HOLA_APPS_BIND_ROOT = prev;
    }
  });

  test('no apps-data capability: no apps-root mount injected', async () => {
    const sys = makeSystem({ auth: undefined });
    const created = await sys.deployments.createFromDraft({ draftId: await finalizedDraft(sys.drafts), name: 'gitea' });
    expect((await waitForJob(sys.jobs, created.jobId!)).status).toBe('completed');
    const raw = await sys.storage.readFileAsString(`deployments/${created.deploymentId}/runtime/docker-compose.yml`);
    expect(raw).not.toContain(':ro');
  });

  test('provides: backup@1 + consent injects the apps-data mount and records the grant (ADR 0004)', async () => {
    const prev = process.env.HOLA_APPS_BIND_ROOT;
    const base = join(dataRoot, 'apps');
    process.env.HOLA_APPS_BIND_ROOT = base;
    try {
      const sys = makeSystem({ auth: undefined, provides: ['backup@1'] });
      const created = await sys.deployments.createFromDraft({
        draftId: await finalizedDraft(sys.drafts),
        name: 'gitea',
        grants: ['backup@1'],
      });
      expect((await waitForJob(sys.jobs, created.jobId!)).status).toBe('completed');

      const raw = await sys.storage.readFileAsString(`deployments/${created.deploymentId}/runtime/docker-compose.yml`);
      const doc = parse(raw) as { services: Record<string, { volumes?: string[] }> };
      expect(doc.services.gitea.volumes).toContain(`${base}:${base}:ro`);

      // The consent is persisted on the install, not re-derived from the manifest —
      // so what this app is allowed to read stays auditable after the fact.
      const stored = await sys.storage.readFileAsString(`deployments/${created.deploymentId}/metadata.json`);
      expect(JSON.parse(stored).grantedContracts).toEqual(['backup@1']);
    } finally {
      if (prev === undefined) delete process.env.HOLA_APPS_BIND_ROOT;
      else process.env.HOLA_APPS_BIND_ROOT = prev;
    }
  });

  test('provides: backup@1 without consent is refused before any state is created', async () => {
    // Fail closed: a backup app installed without the access it needs looks
    // healthy and protects nothing, which the operator finds out at restore time.
    const sys = makeSystem({ auth: undefined, provides: ['backup@1'] });
    const draftId = await finalizedDraft(sys.drafts);

    await expect(sys.deployments.createFromDraft({ draftId, name: 'gitea' })).rejects.toThrow(/backup@1/);

    expect((await sys.deployments.listDeployments({})).items).toHaveLength(0);
  });

  test('consenting to a grant the manifest never declared grants nothing', async () => {
    // Consent answers a declaration; it can't request privilege on the app's
    // behalf. An app that declares no provider role gets no mount, whatever the
    // caller sends.
    const sys = makeSystem({ auth: undefined });
    const created = await sys.deployments.createFromDraft({
      draftId: await finalizedDraft(sys.drafts),
      name: 'gitea',
      grants: ['backup@1'],
    });
    expect((await waitForJob(sys.jobs, created.jobId!)).status).toBe('completed');

    const raw = await sys.storage.readFileAsString(`deployments/${created.deploymentId}/runtime/docker-compose.yml`);
    expect(raw).not.toContain(':ro');
    const stored = await sys.storage.readFileAsString(`deployments/${created.deploymentId}/metadata.json`);
    expect(JSON.parse(stored).grantedContracts).toBeUndefined();
  });

  test('every service in the materialised compose carries the platform labels (spec 004, FR-030)', async () => {
    const sys = makeSystem({ auth: undefined });
    const created = await sys.deployments.createFromDraft({
      draftId: await finalizedDraft(sys.drafts),
      name: 'My Gitea',
    });
    expect((await waitForJob(sys.jobs, created.jobId!)).status).toBe('completed');

    const raw = await sys.storage.readFileAsString(`deployments/${created.deploymentId}/runtime/docker-compose.yml`);
    const doc = parse(raw) as { services: Record<string, { labels?: Record<string, string> }> };
    expect(doc.services.gitea.labels).toMatchObject({
      'sh.hola.app': 'gitea',
      'sh.hola.deployment': created.deploymentId,
      'sh.hola.name': 'My Gitea',
    });
  });

  describe('contract credentials reach every service the app declares (#509)', () => {
    // Ingress-only injection was enough for `backup@1`, whose provider scripts
    // run inside the ingress container because Backrest invokes them itself. A
    // provider that must POLL needs its own long-running service, and that
    // service was getting the grant's elevated mounts with no credential to use
    // them: consent recorded, token withheld, provider half inoperable. Found on
    // the first live DR rehearsal — nothing in either unit suite exercised a
    // second container asking the broker for work.
    test('a non-ingress service receives HOLA_CONTRACT_TOKEN and HOLA_API_URL', async () => {
      const sys = makeSystem({ auth: undefined, provides: ['backup@1'], withContractTokens: true });
      const created = await sys.deployments.createFromDraft({
        draftId: await finalizedMultiServiceDraft(sys.drafts),
        name: 'gitea',
        grants: ['backup@1'],
      });
      expect((await waitForJob(sys.jobs, created.jobId!)).status).toBe('completed');

      const raw = await sys.storage.readFileAsString(`deployments/${created.deploymentId}/runtime/docker-compose.yml`);
      const doc = parse(raw) as { services: Record<string, { environment?: Record<string, string> }> };

      for (const svc of ['gitea', 'sidekick']) {
        expect(doc.services[svc]?.environment?.HOLA_CONTRACT_TOKEN).toMatch(/^hct_/);
        expect(doc.services[svc]?.environment?.HOLA_API_URL).toBeTruthy();
      }
      // the second service's own declared env survives the merge
      expect(doc.services.sidekick?.environment?.MY_KNOB).toBe('true');
    });

    test('those same services join the hola network, and ONLY ingress keeps the routing alias', async () => {
      // `legacy` (rollback) mode; the `enforce` counterpart is in network-isolation.test.ts (spec 012).
      const prevIsolation = process.env.HOLA_APP_NETWORK_ISOLATION;
      process.env.HOLA_APP_NETWORK_ISOLATION = 'legacy';
      let sys: ReturnType<typeof makeSystem>;
      try {
        sys = makeSystem({ auth: undefined, provides: ['backup@1'], withContractTokens: true });
      } finally {
        if (prevIsolation === undefined) delete process.env.HOLA_APP_NETWORK_ISOLATION;
        else process.env.HOLA_APP_NETWORK_ISOLATION = prevIsolation;
      }
      const created = await sys.deployments.createFromDraft({
        draftId: await finalizedMultiServiceDraft(sys.drafts),
        name: 'gitea',
        grants: ['backup@1'],
      });
      expect((await waitForJob(sys.jobs, created.jobId!)).status).toBe('completed');

      const raw = await sys.storage.readFileAsString(`deployments/${created.deploymentId}/runtime/docker-compose.yml`);
      const doc = parse(raw) as {
        networks?: Record<string, unknown>;
        services: Record<string, { networks?: Record<string, { aliases?: string[] }> }>;
      };

      // A token with no route to hola-server is as useless as no token.
      expect(doc.services.gitea?.networks?.hola).toBeDefined();
      expect(doc.services.sidekick?.networks?.hola).toBeDefined();
      expect(doc.networks?.hola).toMatchObject({ external: true });

      // The alias belongs to ingress ALONE: on a second container it would make
      // Traefik round-robin the app's public traffic onto something that does
      // not serve it.
      expect(doc.services.gitea?.networks?.hola?.aliases?.length ?? 0).toBeGreaterThan(0);
      expect(doc.services.sidekick?.networks?.hola?.aliases).toBeUndefined();
    });

    test('enforce (spec 012): those services join the app network, the contract gateway is attached to it, nothing joins hola', async () => {
      const docker = new MockDockerService();
      for (const c of ['traefik', 'hola-server', 'authentik-ldap', 'authentik-server', 'hola-contracts'])
        docker.containerAttachments.set(c, new Set(['hola']));
      const sys = makeSystem({ auth: undefined, provides: ['backup@1'], withContractTokens: true, docker });
      const created = await sys.deployments.createFromDraft({
        draftId: await finalizedMultiServiceDraft(sys.drafts),
        name: 'gitea',
        grants: ['backup@1'],
      });
      expect((await waitForJob(sys.jobs, created.jobId!)).status).toBe('completed');

      const raw = await sys.storage.readFileAsString(`deployments/${created.deploymentId}/runtime/docker-compose.yml`);
      const doc = parse(raw) as {
        networks?: Record<string, unknown>;
        services: Record<
          string,
          { networks?: Record<string, { aliases?: string[] }>; environment?: Record<string, string> }
        >;
      };
      expect(doc.networks?.hola).toBeUndefined();
      expect(doc.services.gitea?.networks?.hola).toBeUndefined();
      expect(doc.services.sidekick?.networks?.hola).toBeUndefined();
      // The token still reaches both services, and the host their API URL names
      // is on their network — as the contract gateway, which forwards only
      // `/api/contracts/`; the API server itself is not attached (hola#660).
      expect(doc.services.sidekick?.environment?.HOLA_CONTRACT_TOKEN).toMatch(/^hct_/);
      const network = `app-${created.deploymentId}`;
      expect(docker.containerAttachments.get('hola-contracts')!.has(network)).toBe(true);
      const apiHost = new URL(doc.services.sidekick!.environment!.HOLA_API_URL).hostname;
      expect(docker.attachAliases.get(`hola-contracts@${network}`)).toEqual([apiHost]);
      expect(docker.containerAttachments.get('hola-server')!.has(network)).toBe(false);
      // The alias belongs to ingress alone.
      expect(doc.services.gitea?.networks?.default?.aliases?.length ?? 0).toBeGreaterThan(0);
      expect(doc.services.sidekick?.networks?.default?.aliases).toBeUndefined();
    });

    test("auth env stays INGRESS-ONLY — it configures the app's front door, not every container", async () => {
      const sys = makeSystem({ auth: OIDC_AUTH, provides: ['backup@1'], withContractTokens: true });
      const created = await sys.deployments.createFromDraft({
        draftId: await finalizedMultiServiceDraft(sys.drafts),
        name: 'gitea',
        grants: ['backup@1'],
      });
      expect((await waitForJob(sys.jobs, created.jobId!)).status).toBe('completed');

      const raw = await sys.storage.readFileAsString(`deployments/${created.deploymentId}/runtime/docker-compose.yml`);
      const doc = parse(raw) as { services: Record<string, { environment?: Record<string, string> }> };
      const ingressEnv = doc.services.gitea?.environment ?? {};
      const otherEnv = doc.services.sidekick?.environment ?? {};

      const authKeys = Object.keys(ingressEnv).filter((k) => k.startsWith('GITEA_OIDC_'));
      expect(authKeys.length).toBeGreaterThan(0);
      for (const k of authKeys) expect(otherEnv).not.toHaveProperty(k);
      // ...while the contract token reached both.
      expect(otherEnv.HOLA_CONTRACT_TOKEN).toMatch(/^hct_/);
    });
  });

  describe('container-logs@1 grant (spec 004, US4)', () => {
    const prevServerImage = process.env.HOLA_SERVER_IMAGE;
    const prevDockerSocket = process.env.HOLA_DOCKER_SOCKET;
    const prevVersion = process.env.HOLA_VERSION;

    afterEach(() => {
      if (prevServerImage === undefined) delete process.env.HOLA_SERVER_IMAGE;
      else process.env.HOLA_SERVER_IMAGE = prevServerImage;
      if (prevDockerSocket === undefined) delete process.env.HOLA_DOCKER_SOCKET;
      else process.env.HOLA_DOCKER_SOCKET = prevDockerSocket;
      if (prevVersion === undefined) delete process.env.HOLA_VERSION;
      else process.env.HOLA_VERSION = prevVersion;
    });

    test('granted: the sidecar is injected with the resolved image/socket, DOCKER_HOST on the app service, no contract token', async () => {
      process.env.HOLA_SERVER_IMAGE = 'ghcr.io/try-hola/server:9.9.9';
      process.env.HOLA_DOCKER_SOCKET = '/custom/docker.sock';
      const sys = makeSystem({ auth: undefined, provides: ['container-logs@1'], withContractTokens: true });
      const created = await sys.deployments.createFromDraft({
        draftId: await finalizedDraft(sys.drafts),
        name: 'gitea',
        grants: ['container-logs@1'],
      });
      expect((await waitForJob(sys.jobs, created.jobId!)).status).toBe('completed');

      const raw = await sys.storage.readFileAsString(`deployments/${created.deploymentId}/runtime/docker-compose.yml`);
      const doc = parse(raw) as {
        services: Record<string, { image?: string; volumes?: string[]; environment?: Record<string, string> }>;
      };
      expect(doc.services['hola-docker-proxy']).toBeDefined();
      expect(doc.services['hola-docker-proxy'].image).toBe('ghcr.io/try-hola/server:9.9.9');
      expect(doc.services['hola-docker-proxy'].volumes).toContain('/custom/docker.sock:/var/run/docker.sock:ro');
      expect(doc.services.gitea.environment?.DOCKER_HOST).toBe('tcp://hola-docker-proxy:2375');

      // No HOLA_CONTRACT_TOKEN anywhere: container-logs@1 is provisioned, not
      // brokered, so it never needs (and never gets) a broker credential.
      expect(raw).not.toContain('HOLA_CONTRACT_TOKEN');
      const envExists = await sys.storage.fileExists(`deployments/${created.deploymentId}/runtime/.env`);
      if (envExists) {
        const dotenv = await sys.storage.readFileAsString(`deployments/${created.deploymentId}/runtime/.env`);
        expect(dotenv).not.toContain('HOLA_CONTRACT_TOKEN');
      }
    });

    test('image falls back to ghcr.io/try-hola/server:${HOLA_VERSION} when HOLA_SERVER_IMAGE is unset', async () => {
      delete process.env.HOLA_SERVER_IMAGE;
      process.env.HOLA_VERSION = '1.2.3';
      const sys = makeSystem({ auth: undefined, provides: ['container-logs@1'] });
      const created = await sys.deployments.createFromDraft({
        draftId: await finalizedDraft(sys.drafts),
        name: 'gitea',
        grants: ['container-logs@1'],
      });
      expect((await waitForJob(sys.jobs, created.jobId!)).status).toBe('completed');

      const raw = await sys.storage.readFileAsString(`deployments/${created.deploymentId}/runtime/docker-compose.yml`);
      const doc = parse(raw) as { services: Record<string, { image?: string }> };
      expect(doc.services['hola-docker-proxy'].image).toBe('ghcr.io/try-hola/server:1.2.3');
    });

    test('socket falls back to /var/run/docker.sock when HOLA_DOCKER_SOCKET is unset', async () => {
      delete process.env.HOLA_DOCKER_SOCKET;
      const sys = makeSystem({ auth: undefined, provides: ['container-logs@1'] });
      const created = await sys.deployments.createFromDraft({
        draftId: await finalizedDraft(sys.drafts),
        name: 'gitea',
        grants: ['container-logs@1'],
      });
      expect((await waitForJob(sys.jobs, created.jobId!)).status).toBe('completed');

      const raw = await sys.storage.readFileAsString(`deployments/${created.deploymentId}/runtime/docker-compose.yml`);
      const doc = parse(raw) as { services: Record<string, { volumes?: string[] }> };
      expect(doc.services['hola-docker-proxy'].volumes).toContain('/var/run/docker.sock:/var/run/docker.sock:ro');
    });

    test('an app that neither provides nor is granted container-logs gets none of it', async () => {
      const sys = makeSystem({ auth: undefined });
      const created = await sys.deployments.createFromDraft({
        draftId: await finalizedDraft(sys.drafts),
        name: 'gitea',
      });
      expect((await waitForJob(sys.jobs, created.jobId!)).status).toBe('completed');
      const raw = await sys.storage.readFileAsString(`deployments/${created.deploymentId}/runtime/docker-compose.yml`);
      expect(raw).not.toContain('hola-docker-proxy');
      expect(raw).not.toContain('DOCKER_HOST');
    });

    test('a backup@1 provider still receives the contract token env (brokered stays brokered)', async () => {
      const sys = makeSystem({ auth: undefined, provides: ['backup@1'], withContractTokens: true });
      const created = await sys.deployments.createFromDraft({
        draftId: await finalizedDraft(sys.drafts),
        name: 'gitea',
        grants: ['backup@1'],
      });
      expect((await waitForJob(sys.jobs, created.jobId!)).status).toBe('completed');
      const raw = await sys.storage.readFileAsString(`deployments/${created.deploymentId}/runtime/docker-compose.yml`);
      expect(raw).toContain('HOLA_CONTRACT_TOKEN');
    });

    test('create without grants for a container-logs@1 provider is refused, naming it', async () => {
      const sys = makeSystem({ auth: undefined, provides: ['container-logs@1'] });
      const draftId = await finalizedDraft(sys.drafts);
      await expect(sys.deployments.createFromDraft({ draftId, name: 'gitea' })).rejects.toThrow(/container-logs@1/);
      expect((await sys.deployments.listDeployments({})).items).toHaveLength(0);
    });

    test('after deleteDeployment of a granted provider, the token store holds no entry and the runtime dir is gone (FR-024)', async () => {
      const sys = makeSystem({ auth: undefined, provides: ['container-logs@1'], withContractTokens: true });
      const created = await sys.deployments.createFromDraft({
        draftId: await finalizedDraft(sys.drafts),
        name: 'gitea',
        grants: ['container-logs@1'],
      });
      expect((await waitForJob(sys.jobs, created.jobId!)).status).toBe('completed');

      await sys.deployments.deleteDeployment(created.deploymentId);

      expect(await sys.storage.fileExists(`deployments/${created.deploymentId}/runtime/docker-compose.yml`)).toBe(
        false,
      );
      const tokenFileExists = await sys.storage.fileExists('config/contract-tokens.json');
      if (tokenFileExists) {
        const raw = await sys.storage.readFileAsString('config/contract-tokens.json');
        expect(
          JSON.parse(raw).tokens.find((t: { deploymentId: string }) => t.deploymentId === created.deploymentId),
        ).toBeUndefined();
      }
    });
  });

  test('no auth block: deploys normally with no provisioning and no injected env', async () => {
    const sys = makeSystem({ auth: undefined });
    const spy = sys.provisioner as SpyProvisioner;

    const created = await sys.deployments.createFromDraft({ draftId: await finalizedDraft(sys.drafts), name: 'gitea' });
    expect((await waitForJob(sys.jobs, created.jobId!)).status).toBe('completed');

    expect(spy.provisions).toHaveLength(0);
    expect(await readMaterializedEnv(sys.storage, created.deploymentId)).toEqual({});
  });

  test('re-deploy reuses the existing ref (idempotent, keyed on deploymentId)', async () => {
    const sys = makeSystem({ auth: OIDC_AUTH });
    const spy = sys.provisioner as SpyProvisioner;

    const created = await sys.deployments.createFromDraft({ draftId: await finalizedDraft(sys.drafts), name: 'gitea' });
    await waitForJob(sys.jobs, created.jobId!);

    // A restart re-runs the deploy path and must reuse the same client.
    const restart = await sys.deployments.executeAction(created.deploymentId, { action: 'restart' });
    await waitForJob(sys.jobs, restart.jobId!);

    expect(spy.provisions).toHaveLength(2);
    expect(spy.provisions[1].existingRef?.providerPk).toBe(42);
  });

  test('forward-auth re-deploy (restart) reuses the provider ref and completes', async () => {
    const FA: AppAuthConfig = { mode: 'forward-auth', forwardAuth: {} };
    const sys = makeSystem({ auth: FA });
    const spy = sys.provisioner as SpyProvisioner;

    const created = await sys.deployments.createFromDraft({ draftId: await finalizedDraft(sys.drafts), name: 'gitea' });
    expect((await waitForJob(sys.jobs, created.jobId!)).status).toBe('completed');

    const restart = await sys.deployments.executeAction(created.deploymentId, { action: 'restart' });
    const restartJob = await waitForJob(sys.jobs, restart.jobId!);

    // Reproduce the VM finding: does a forward-auth restart complete, reusing the ref?
    expect(restartJob.status).toBe('completed');
    expect((await sys.deployments.getDeployment(created.deploymentId)).status).toBe('running');
    expect(spy.provisions).toHaveLength(2);
    expect(spy.provisions[1].mode).toBe('forward-auth');
    expect(spy.provisions[1].existingRef?.providerPk).toBe(7);
  });

  test('deprovision runs on delete but not on stop', async () => {
    const sys = makeSystem({ auth: OIDC_AUTH });
    const spy = sys.provisioner as SpyProvisioner;

    const created = await sys.deployments.createFromDraft({ draftId: await finalizedDraft(sys.drafts), name: 'gitea' });
    await waitForJob(sys.jobs, created.jobId!);

    // Stop does NOT tear down the auth client.
    const stop = await sys.deployments.executeAction(created.deploymentId, { action: 'stop' });
    await waitForJob(sys.jobs, stop.jobId!);
    expect(spy.deprovisions).toHaveLength(0);

    // Delete DOES, with the persisted ref.
    await sys.deployments.deleteDeployment(created.deploymentId);
    expect(spy.deprovisions).toHaveLength(1);
    expect(spy.deprovisions[0].ref?.providerPk).toBe(42);
  });

  test('provisioning failure fails the deploy before any container starts', async () => {
    const spy = new SpyProvisioner();
    spy.failNext = true;
    const sys = makeSystem({ auth: OIDC_AUTH, provisioner: spy });

    const created = await sys.deployments.createFromDraft({ draftId: await finalizedDraft(sys.drafts), name: 'gitea' });
    const job = await waitForJob(sys.jobs, created.jobId!);

    expect(job.status).toBe('failed');
    expect((await sys.deployments.getDeployment(created.deploymentId)).status).toBe('error');
    // No compose was materialized (provisioning threw first).
    expect(await sys.storage.fileExists(`deployments/${created.deploymentId}/runtime/docker-compose.yml`)).toBe(false);

    // The deployment logs endpoint must SURFACE the failure reason. A deploy that
    // dies before any container starts has no container logs (composeLogs is empty),
    // so the endpoint falls back to the lifecycle event log — otherwise the user
    // sees an empty result and can't tell why the install failed.
    const logs = await sys.deployments.getDeploymentLogs(created.deploymentId);
    const text = logs.items.map((i) => i.message).join('\n');
    expect(text).toMatch(/action '\w+' failed: simulated provisioning failure/i);
    // Spec 016 (#618): the response also says no containers exist yet and names
    // the failed job — which survives a restart, unlike the in-memory event log.
    expect(logs.containers).toBe('none');
    expect(logs.lastJobError?.jobId).toBe(created.jobId!);
    expect(logs.lastJobError?.error).toMatch(/simulated provisioning failure/i);
  });

  test('delete of a failed-provisioning deployment cleans up orphaned auth objects by name (#346 Defect 2)', async () => {
    const spy = new SpyProvisioner();
    spy.failNext = true;
    const sys = makeSystem({ auth: OIDC_AUTH, provisioner: spy });

    const created = await sys.deployments.createFromDraft({ draftId: await finalizedDraft(sys.drafts), name: 'gitea' });
    await waitForJob(sys.jobs, created.jobId!);
    expect((await sys.deployments.getDeployment(created.deploymentId)).status).toBe('error');

    // Provisioning threw before a ref was persisted, so any Authentik objects it
    // created before the throw have no recorded pk. A naive delete (ref-only) would
    // strand them forever. Delete must instead ask the backend to clean up by the
    // app's DECLARED mode + deterministic name.
    await sys.deployments.deleteDeployment(created.deploymentId);

    const byName = spy.deprovisions.find((d) => !d.ref);
    expect(byName).toBeDefined();
    expect(byName!.mode).toBe('native-oidc');
    expect(byName!.appName).toBe('gitea');
    expect(byName!.deploymentId).toBe(created.deploymentId);
  });

  test('forward-auth under HOLA_AUTH_MODE=none is rejected up front, creating no error-state deployment', async () => {
    // The None backend (production with no Authentik) cannot gate a forward-auth
    // route. Installing such an app must fail at create time with the clear,
    // actionable error — NOT enqueue a deploy job that tombstones the deployment
    // in `error` state (regression for the uptime-kuma-under-none install bug).
    const FORWARD_AUTH: AppAuthConfig = { mode: 'forward-auth', forwardAuth: {} };
    const sys = makeSystem({ auth: FORWARD_AUTH, provisioner: new NoneProvisionerService() });
    const draftId = await finalizedDraft(sys.drafts);

    await expect(sys.deployments.createFromDraft({ draftId, name: 'gitea' })).rejects.toThrow(
      'which needs an auth backend. Set HOLA_AUTH_MODE=authentik to install it.',
    );

    // No deployment record was created at all — nothing left in `error` state, and
    // no deploy job to run.
    const list = await sys.deployments.listDeployments({});
    expect(list.total).toBe(0);
    expect(list.items).toHaveLength(0);
    expect(await sys.jobs.listJobs()).toHaveLength(0);
  });

  test('native-oidc under HOLA_AUTH_MODE=none installs fine (app keeps its own login)', async () => {
    // Contrast with forward-auth: native-oidc runs without a backend (the app has
    // its own login), so the None backend must NOT reject it up front.
    const sys = makeSystem({ auth: OIDC_AUTH, provisioner: new NoneProvisionerService() });
    const created = await sys.deployments.createFromDraft({ draftId: await finalizedDraft(sys.drafts), name: 'gitea' });
    expect((await waitForJob(sys.jobs, created.jobId!)).status).toBe('completed');
  });

  test('delete tolerates a deprovision failure (orphan logged, delete proceeds)', async () => {
    const failingDeprovision = new (class extends SpyProvisioner {
      override async deprovision(input: DeprovisionInput): Promise<void> {
        await super.deprovision(input);
        throw new ProvisioningError('simulated deprovision failure');
      }
    })();
    const sys = makeSystem({ auth: OIDC_AUTH, provisioner: failingDeprovision });

    const created = await sys.deployments.createFromDraft({ draftId: await finalizedDraft(sys.drafts), name: 'gitea' });
    await waitForJob(sys.jobs, created.jobId!);

    // Deletion resolves (does not throw) despite the deprovision error, and the
    // teardown was still attempted exactly once with the persisted ref.
    await expect(sys.deployments.deleteDeployment(created.deploymentId)).resolves.toBeUndefined();
    expect(failingDeprovision.deprovisions).toHaveLength(1);
    expect(failingDeprovision.deprovisions[0].ref?.providerPk).toBe(42);
  });

  // --- Post-deploy setup command (e.g. Gitea `gitea admin auth add-oauth`) -----

  const OIDC_SETUP_AUTH: AppAuthConfig = {
    mode: 'native-oidc',
    oidc: {
      redirectPath: '/user/oauth2/authentik/callback',
      scopes: ['openid', 'email'],
      // No `env` — Gitea-style: configured by an in-container command instead.
      setup: {
        user: 'git',
        check: ['gitea', 'admin', 'auth', 'list'],
        checkMatch: 'authentik',
        command: [
          'gitea',
          'admin',
          'auth',
          'add-oauth',
          '--name',
          'authentik',
          '--key',
          '{{clientId}}',
          '--secret',
          '{{clientSecret}}',
          '--auto-discover-url',
          '{{issuer}}.well-known/openid-configuration',
        ],
      },
    },
  };

  /** Docker mock that records composeExec calls and lets a test control the check output. */
  class RecordingDocker extends MockDockerService {
    execCalls: Array<{ service: string; command: string[]; user?: string }> = [];
    checkOutput = '';
    override async composeExec(_p: string, _n: string, service: string, command: string[], opts?: { user?: string }) {
      this.execCalls.push({ service, command, user: opts?.user });
      if (command.includes('list')) return { success: true, output: this.checkOutput };
      return { success: true, output: '[mock] source created' };
    }
  }

  test('post-deploy setup runs the OIDC command with substituted credentials (no env injected)', async () => {
    const docker = new RecordingDocker();
    const sys = makeSystem({ auth: OIDC_SETUP_AUTH, docker });

    const created = await sys.deployments.createFromDraft({ draftId: await finalizedDraft(sys.drafts), name: 'gitea' });
    expect((await waitForJob(sys.jobs, created.jobId!)).status).toBe('completed');

    // The add-oauth command ran in the ingress service as the configured user,
    // with placeholders substituted by the provisioned credentials.
    const addCall = docker.execCalls.find((c) => c.command.includes('add-oauth'));
    expect(addCall).toBeDefined();
    expect(addCall!.service).toBe('gitea');
    expect(addCall!.user).toBe('git');
    expect(addCall!.command).toContain('cid-123');
    expect(addCall!.command).toContain('csecret-456');
    expect(addCall!.command).toContain(
      'https://auth.example.com/application/o/gitea-x/.well-known/openid-configuration',
    );

    // The app has no env mapping, so nothing was injected into the compose.
    expect(await readMaterializedEnv(sys.storage, created.deploymentId)).toEqual({});
  });

  test('forward-auth: gates the route with the Authentik outpost middleware', async () => {
    const sys = makeSystem({ auth: { mode: 'forward-auth', forwardAuth: {} } });
    const spy = sys.provisioner as SpyProvisioner;

    const created = await sys.deployments.createFromDraft({ draftId: await finalizedDraft(sys.drafts), name: 'gitea' });
    expect((await waitForJob(sys.jobs, created.jobId!)).status).toBe('completed');

    expect(spy.provisions[0].mode).toBe('forward-auth');

    // The provisioned middleware persisted on deployment metadata...
    const meta = JSON.parse(await sys.storage.readFileAsString(`deployments/${created.deploymentId}/metadata.json`));
    expect(meta.metadata.auth.mode).toBe('forward-auth');
    expect(meta.metadata.auth.middleware.name).toBe('ak-gitea-x');

    // ...and was emitted into the Traefik dynamic config (gate + outpost router).
    const dyn = await sys.storage.readFileAsString('runtime/traefik/dynamic.yml');
    expect(dyn).toContain('ak-gitea-x');
    expect(dyn).toContain('/outpost.goauthentik.io/auth/traefik');
    expect(dyn).toContain('PathPrefix(`/outpost.goauthentik.io/`)');

    // The route's rule carries forwardAuth so it survives a restart rebuild.
    const map = JSON.parse(await sys.storage.readFileAsString('runtime/traefik/routing-map.json'));
    expect(map['gitea.local.hola'].forwardAuth.name).toBe('ak-gitea-x');

    // Delete tears the provider down.
    await sys.deployments.deleteDeployment(created.deploymentId);
    expect(spy.deprovisions[0].ref?.mode).toBe('forward-auth');
  });

  // --- protectedBypassPaths: secret resolved from the app's OWN appEnv (#89 rework) ---

  test("forward-auth: resolves protectedBypassPaths secret from the app's own appEnv and passes it to the provisioner", async () => {
    const auth: AppAuthConfig = {
      mode: 'forward-auth',
      forwardAuth: { protectedBypassPaths: ['/opds'], bypassAuthPasswordEnv: 'OPDS_BYPASS_PASSWORD' },
    };
    const sys = makeSystem({ auth });
    const spy = sys.provisioner as SpyProvisioner;

    // The password is an ORDINARY generated appEnv secret (defaultEnv `isSecret` +
    // `generate` normally fills this in at install time) — the platform just reads
    // it back, it never generates or persists anything of its own.
    const { draftId } = await sys.drafts.createDraft({ appId: 'gitea', version: '1.0.0' });
    await sys.drafts.updateDraft(draftId, {
      composeOverride: COMPOSE,
      appEnv: [{ key: 'OPDS_BYPASS_PASSWORD', value: 'generated-secret-value', isSecret: true }],
    });
    await sys.drafts.finalizeDraft(draftId);

    const created = await sys.deployments.createFromDraft({ draftId, name: 'gitea' });
    expect((await waitForJob(sys.jobs, created.jobId!)).status).toBe('completed');

    expect(spy.provisions[0].bypassAuthSecret).toBe('generated-secret-value');
  });

  test('forward-auth: bypassAuthPasswordEnv pointing at a missing appEnv key warns and proceeds with no secret', async () => {
    // A misconfigured manifest (the pointer names a key the app never declared in
    // its own defaultEnv) must not fail the deploy — routing.ts already fails
    // closed on the exemption itself when no secret is present.
    const auth: AppAuthConfig = {
      mode: 'forward-auth',
      forwardAuth: { protectedBypassPaths: ['/opds'], bypassAuthPasswordEnv: 'OPDS_BYPASS_PASSWORD' },
    };
    const sys = makeSystem({ auth });
    const spy = sys.provisioner as SpyProvisioner;

    const created = await sys.deployments.createFromDraft({ draftId: await finalizedDraft(sys.drafts), name: 'gitea' });
    expect((await waitForJob(sys.jobs, created.jobId!)).status).toBe('completed');

    expect(spy.provisions[0].bypassAuthSecret).toBeUndefined();
  });

  test("forward-auth: identitySecretEnv resolves from the app's own appEnv onto the GATED router only", async () => {
    const auth: AppAuthConfig = {
      mode: 'forward-auth',
      forwardAuth: { identitySecretEnv: 'IDENTITY_SECRET' },
    };
    const sys = makeSystem({ auth });
    const { draftId } = await sys.drafts.createDraft({ appId: 'gitea', version: '1.0.0' });
    await sys.drafts.updateDraft(draftId, {
      composeOverride: COMPOSE,
      appEnv: [{ key: 'IDENTITY_SECRET', value: 'identity-secret-value', isSecret: true }],
    });
    await sys.drafts.finalizeDraft(draftId);

    const created = await sys.deployments.createFromDraft({ draftId, name: 'gitea' });
    expect((await waitForJob(sys.jobs, created.jobId!)).status).toBe('completed');

    // Persisted on the rule, so a restart rebuild re-emits it.
    const map = JSON.parse(await sys.storage.readFileAsString('runtime/traefik/routing-map.json'));
    expect(map['gitea.local.hola'].forwardAuth.identitySecret).toBe('identity-secret-value');

    const dyn = parse(await sys.storage.readFileAsString('runtime/traefik/dynamic.yml'));
    const gated = dyn.http.routers[created.deploymentId];
    const secretMw = `${created.deploymentId}-identity-secret`;
    expect(gated.middlewares.at(-1)).toBe(secretMw);
    expect(dyn.http.middlewares[secretMw].headers.customRequestHeaders['X-Hola-Identity-Secret']).toBe(
      'identity-secret-value',
    );
    // No other router (outpost, any bypass) carries the proof the gate ran.
    for (const [name, router] of Object.entries(dyn.http.routers as Record<string, { middlewares?: string[] }>)) {
      if (name !== created.deploymentId) expect(router.middlewares ?? []).not.toContain(secretMw);
    }
  });

  test('forward-auth: identitySecretEnv pointing at a missing appEnv key emits no secret (the app then refuses header logins)', async () => {
    const auth: AppAuthConfig = { mode: 'forward-auth', forwardAuth: { identitySecretEnv: 'IDENTITY_SECRET' } };
    const sys = makeSystem({ auth });
    const created = await sys.deployments.createFromDraft({ draftId: await finalizedDraft(sys.drafts), name: 'gitea' });
    expect((await waitForJob(sys.jobs, created.jobId!)).status).toBe('completed');

    const map = JSON.parse(await sys.storage.readFileAsString('runtime/traefik/routing-map.json'));
    expect(map['gitea.local.hola'].forwardAuth.identitySecret).toBeUndefined();
    const dyn = parse(await sys.storage.readFileAsString('runtime/traefik/dynamic.yml'));
    expect(dyn.http.middlewares[`${created.deploymentId}-identity-secret`]).toBeUndefined();
  });

  test('forward-auth: route activation is deferred until the gate is provisioned (no ungated window)', async () => {
    const sys = makeSystem({ auth: { mode: 'forward-auth', forwardAuth: {} } });

    // Create without auto-start: the release is promoted (route activation seam runs)
    // but provisioning hasn't happened yet, so the route must NOT be live ungated.
    const created = await sys.deployments.createFromDraft({
      draftId: await finalizedDraft(sys.drafts),
      name: 'gitea',
      options: { autoStart: false },
    });
    const mapExists = await sys.storage.fileExists('runtime/traefik/routing-map.json');
    const mapBefore = mapExists
      ? JSON.parse(await sys.storage.readFileAsString('runtime/traefik/routing-map.json'))
      : {};
    expect(mapBefore['gitea.local.hola']).toBeUndefined();

    // Once started, provisioning runs and the route appears WITH the gate.
    const start = await sys.deployments.executeAction(created.deploymentId, { action: 'start' });
    expect((await waitForJob(sys.jobs, start.jobId!)).status).toBe('completed');
    const mapAfter = JSON.parse(await sys.storage.readFileAsString('runtime/traefik/routing-map.json'));
    expect(mapAfter['gitea.local.hola']?.forwardAuth?.name).toBe('ak-gitea-x');
  });

  test('fallback: a native-oidc app is also gated behind forward-auth', async () => {
    const sys = makeSystem({ auth: { ...OIDC_AUTH, fallback: 'forward-auth' } });
    const spy = sys.provisioner as SpyProvisioner;

    const created = await sys.deployments.createFromDraft({ draftId: await finalizedDraft(sys.drafts), name: 'gitea' });
    expect((await waitForJob(sys.jobs, created.jobId!)).status).toBe('completed');

    // Both the primary (oidc) and the fallback (forward-auth) were provisioned.
    expect(spy.provisions.map((p) => p.mode)).toEqual(['native-oidc', 'forward-auth']);

    // OIDC env was injected AND the route is gated by the forward-auth middleware.
    const env = await readMaterializedEnv(sys.storage, created.deploymentId);
    expect(env.GITEA_OIDC_CLIENT_ID).toBe('cid-123');
    const map = JSON.parse(await sys.storage.readFileAsString('runtime/traefik/routing-map.json'));
    expect(map['gitea.local.hola']?.forwardAuth?.name).toBe('ak-gitea-x');

    // Both refs persisted; delete tears both down.
    const meta = JSON.parse(await sys.storage.readFileAsString(`deployments/${created.deploymentId}/metadata.json`));
    expect(meta.metadata.auth.ref.providerPk).toBe(42);
    expect(meta.metadata.auth.fallbackRef.mode).toBe('forward-auth');

    await sys.deployments.deleteDeployment(created.deploymentId);
    expect(spy.deprovisions.map((d) => d.ref?.mode).sort()).toEqual(['forward-auth', 'native-oidc']);
  });

  test('native-ldap: injects the bind config into the ingress service', async () => {
    const sys = makeSystem({
      auth: {
        mode: 'native-ldap',
        ldap: {
          env: {
            host: 'LDAP_HOST',
            port: 'LDAP_PORT',
            bindDn: 'LDAP_BIND_DN',
            bindPassword: 'LDAP_BIND_PW',
            baseDn: 'LDAP_BASE_DN',
          },
        },
      },
    });
    const spy = sys.provisioner as SpyProvisioner;

    const created = await sys.deployments.createFromDraft({ draftId: await finalizedDraft(sys.drafts), name: 'gitea' });
    expect((await waitForJob(sys.jobs, created.jobId!)).status).toBe('completed');

    expect(spy.provisions[0].mode).toBe('native-ldap');
    const env = await readMaterializedEnv(sys.storage, created.deploymentId);
    expect(env.LDAP_HOST).toBe('authentik-ldap');
    expect(env.LDAP_BIND_DN).toBe('cn=svc,ou=users,dc=hola,dc=internal');
    expect(env.LDAP_BIND_PW).toBe('ldap-pw');

    await sys.deployments.deleteDeployment(created.deploymentId);
    expect(spy.deprovisions[0].ref?.mode).toBe('native-ldap');
  });

  test('post-deploy setup is idempotent: skips the command when already configured', async () => {
    const docker = new RecordingDocker();
    docker.checkOutput = 'authentik   OAuth2   ...'; // `gitea admin auth list` already lists it
    const sys = makeSystem({ auth: OIDC_SETUP_AUTH, docker });

    const created = await sys.deployments.createFromDraft({ draftId: await finalizedDraft(sys.drafts), name: 'gitea' });
    expect((await waitForJob(sys.jobs, created.jobId!)).status).toBe('completed');

    // The guard matched, so only the check ran — no add-oauth.
    expect(docker.execCalls.some((c) => c.command.includes('add-oauth'))).toBe(false);
    expect(docker.execCalls.some((c) => c.command.includes('list'))).toBe(true);
  });

  test('#854: a first `up` that starts nothing is run once more BEFORE the post-deploy setup, which then configures the app', async () => {
    // The first `up` exits 0 with nothing running, as after an interrupted
    // recreate; the second one starts the app. An exec into a service that is
    // not running fails, as `docker compose exec` does.
    class UpOnSecondDocker extends RecordingDocker {
      ups = 0;
      override async composeUp(...args: Parameters<MockDockerService['composeUp']>) {
        const res = await super.composeUp(...args);
        this.ups++;
        this.healthByProject.set(
          args[1],
          this.ups === 1 ? [] : [{ name: 'gitea', state: 'running', status: 'Up 1 second' }],
        );
        return res;
      }
      override async composeExec(p: string, n: string, service: string, command: string[], opts?: { user?: string }) {
        if (!(this.healthByProject.get(n) ?? []).some((c) => c.state === 'running'))
          return { success: false, output: `service "${service}" is not running` };
        return super.composeExec(p, n, service, command, opts);
      }
    }
    const docker = new UpOnSecondDocker();
    const sys = makeSystem({ auth: OIDC_SETUP_AUTH, docker });
    sys.deployments.authSetupMaxAttempts = 2;
    sys.deployments.authSetupIntervalMs = 0;

    const created = await sys.deployments.createFromDraft({ draftId: await finalizedDraft(sys.drafts), name: 'gitea' });
    const job = await waitForJob(sys.jobs, created.jobId!);
    expect(job.error ?? '').toBe('');
    expect(job.status).toBe('completed');
    expect(docker.ups).toBe(2);
    // The setup ran against the started app, not the empty one.
    expect(docker.execCalls.some((c) => c.command.includes('add-oauth'))).toBe(true);
  });
});
