/**
 * Named installs and second instances resolve `${HOLA_APP_HOST}` to THEIR host
 * (spec 015, hola#624).
 *
 * The draft keeps the token literal (the final name is not known when it is
 * seeded); create derives the subdomain from the name; materialization
 * resolves the token in both the compose text and the runtime `.env` from the
 * deployment's real host; and the auth provisioner registers callback URIs on
 * that same host. The app-id host must appear nowhere for a renamed install.
 *
 * The draft service is wired WITH a routing service here — the production
 * shape — which is exactly the case that used to bake `<appId>.<base>` in.
 */

import { describe, test, expect, beforeEach, afterEach } from 'bun:test';
import { mkdtemp, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';

import type { AppAuthConfig } from '@hola/shared';
import { RealDeploymentService } from '../../services/core/deployment';
import { RealDraftService } from '../../services/core/draft';
import { RealStorageService } from '../../services/core/storage';
import { RealRoutingService } from '../../services/core/routing';
import { RealDatabaseService } from '../../services/core/database';
import { RealLoggingService } from '../../services/core/logging';
import { RealJobService } from '../../services/core/jobs';
import { MockDockerService } from '../../services/core/docker';
import { MockProvisionerService, type ProvisionInput, type ProvisionResult } from '../../services/core/provisioner';

type CatalogArg = ConstructorParameters<typeof RealDraftService>[1];
type ValidationArg = ConstructorParameters<typeof RealDraftService>[2];

const BASE = 'example.com';

/** actual-budget's shape: the compose file hard-wires the server hostname to
 *  the token, and native OIDC registers `/openid/callback`. */
const ACTUAL_AUTH: AppAuthConfig = {
  mode: 'native-oidc',
  oidc: {
    redirectPath: '/openid/callback',
    scopes: ['openid', 'profile', 'email'],
    env: {
      issuer: 'ACTUAL_OPENID_DISCOVERY_URL',
      clientId: 'ACTUAL_OPENID_CLIENT_ID',
      clientSecret: 'ACTUAL_OPENID_CLIENT_SECRET',
    },
  },
};
const ACTUAL_COMPOSE =
  'services:\n  actual:\n    image: actualbudget/actual-server:25.1.0\n' +
  '    environment:\n      ACTUAL_OPENID_SERVER_HOSTNAME: https://${HOLA_APP_HOST}\n';

/** vaultwarden's shape: `DOMAIN` defaults to the token in the env. */
const VAULT_COMPOSE =
  'services:\n  vaultwarden:\n    image: vaultwarden/server:1.32.0\n' +
  '    environment:\n      DOMAIN: ${DOMAIN}\n';

function makeCatalog(): CatalogArg {
  return {
    getApp: async (appId: string) => ({ id: appId, name: appId, icon: 'x' }),
    getVersionDetail: async (appId: string) => (appId === 'actual-budget'
      ? { version: '1.0.0', defaultEnv: [], defaults: { ports: [{ container: 5006, protocol: 'tcp' }], volumes: [] }, auth: ACTUAL_AUTH }
      : {
        version: '1.0.0',
        defaultEnv: [{ key: 'DOMAIN', value: 'https://${HOLA_APP_HOST}', isSecret: false }],
        defaults: { ports: [{ container: 80, protocol: 'tcp' }], volumes: [] },
        multiInstance: true,
      }),
  } as unknown as CatalogArg;
}

function makeValidation(): ValidationArg {
  return {
    validateDraft: async () => ({ ok: true, errors: [], warnings: [] }),
    preflightCheck: async () => ({ ok: true, checks: [] }),
  } as unknown as ValidationArg;
}

class RecordingProvisioner extends MockProvisionerService {
  inputs: ProvisionInput[] = [];
  override async provision(input: ProvisionInput): Promise<ProvisionResult> {
    this.inputs.push(input);
    return super.provision(input);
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

describe('named installs resolve ${HOLA_APP_HOST} to their own host (#624)', () => {
  let dataRoot: string;
  let storage: RealStorageService;
  let jobs: RealJobService;
  let drafts: RealDraftService;
  let deployments: RealDeploymentService;
  let provisioner: RecordingProvisioner;

  beforeEach(async () => {
    dataRoot = await mkdtemp(join(tmpdir(), 'hola-named-host-'));
    storage = new RealStorageService({ holaDir: dataRoot });
    const database = new RealDatabaseService(storage);
    const logging = new RealLoggingService(storage);
    jobs = new RealJobService(database, logging);
    const routing = new RealRoutingService(storage, { baseDomain: BASE });
    drafts = new RealDraftService(storage, makeCatalog(), makeValidation(), undefined, routing);
    provisioner = new RecordingProvisioner();
    deployments = new RealDeploymentService(storage, jobs, new MockDockerService(), drafts, routing, logging, provisioner);
    drafts.setDeploymentsService(deployments);
  });

  afterEach(async () => {
    await rm(dataRoot, { recursive: true, force: true });
  });

  async function install(appId: string, compose: string, name: string, allowMultiple?: boolean) {
    const { draftId } = await drafts.createDraft({ appId, version: '1.0.0' });
    await drafts.updateDraft(draftId, { composeOverride: compose });
    await drafts.finalizeDraft(draftId);
    const created = await deployments.createFromDraft({ draftId, name, allowMultiple });
    const job = await waitForJob(jobs, created.jobId!);
    expect(job.status).toBe('completed');
    const root = `deployments/${created.deploymentId}/runtime`;
    return {
      compose: await storage.readFileAsString(`${root}/docker-compose.yml`),
      dotenv: (await storage.fileExists(`${root}/.env`)) ? await storage.readFileAsString(`${root}/.env`) : '',
    };
  }

  test('a renamed Actual Budget install uses budget.<base> in compose and its OIDC callback', async () => {
    const out = await install('actual-budget', ACTUAL_COMPOSE, 'budget');

    expect(out.compose).toContain(`https://budget.${BASE}`);
    expect(out.compose).not.toContain(`actual-budget.${BASE}`);
    expect(out.compose).not.toContain('HOLA_APP_HOST');

    const oidc = provisioner.inputs.find((i) => i.mode === 'native-oidc');
    expect(oidc?.host).toBe(`budget.${BASE}`);
    // The callback the provisioner registers is built from that host.
    expect(`https://${oidc!.host}${ACTUAL_AUTH.oidc!.redirectPath}`).toBe(`https://budget.${BASE}/openid/callback`);
  });

  test('a first and a second Vaultwarden instance each get their own DOMAIN', async () => {
    const first = await install('vaultwarden', VAULT_COMPOSE, 'vaultwarden');
    const second = await install('vaultwarden', VAULT_COMPOSE, 'vault-family', true);

    expect(first.dotenv).toContain(`DOMAIN="https://vaultwarden.${BASE}"`);
    expect(second.dotenv).toContain(`DOMAIN="https://vault-family.${BASE}"`);
    // The second instance never inherits the first one's (app-id) host.
    expect(second.dotenv).not.toContain(`vaultwarden.${BASE}`);
    expect(second.compose).not.toContain(`vaultwarden.${BASE}`);
    expect(second.dotenv).not.toContain('HOLA_APP_HOST');
  });
});
