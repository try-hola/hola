/**
 * Seed-time platform-token prefill (declarative-drifting-tiger PR 2, revised by
 * spec 015 / hola#624).
 *
 * A catalog manifest can default an env var to a value containing
 * `${HOLA_APP_HOST}`/`${HOLA_BASE_DOMAIN}` (e.g. vaultwarden's
 * `DOMAIN: "https://${HOLA_APP_HOST}"`).
 *
 * CONTRACT CHANGE (FR-011): the draft used to resolve `${HOLA_APP_HOST}` to
 * `<appId>.<baseDomain>` at seed time — the wrong host for every renamed
 * install and second instance, whose subdomain comes from a name that does
 * not exist yet. The draft now keeps that token LITERAL; materialization
 * resolves it with the deployment's real host (covered in
 * __tests__/deployments/token-prefill.test.ts and named-install-host.test.ts),
 * and the wizard previews it from the name being typed. `${HOLA_BASE_DOMAIN}`
 * is host-independent and still resolves here. `RoutingService` is optional
 * on `RealDraftService` (back-compat) — when absent, both tokens survive.
 */

import { describe, test, expect, beforeEach, afterEach } from 'bun:test';
import { mkdtemp, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';

import { RealDraftService } from '../../services/core/draft';
import { RealStorageService } from '../../services/core/storage';
import { MockRoutingService } from '../../services/core/routing';

type CatalogArg = ConstructorParameters<typeof RealDraftService>[1];
type ValidationArg = ConstructorParameters<typeof RealDraftService>[2];

const TOKENIZED_ENV = [
  { key: 'DOMAIN', value: 'https://${HOLA_APP_HOST}', isSecret: false },
  { key: 'INSTANCE_DOMAIN', value: '${HOLA_BASE_DOMAIN}', isSecret: false },
  { key: 'UNRELATED', value: 'plain-value', isSecret: false },
];

function makeCatalog(): CatalogArg {
  return {
    getApp: async (appId: string) => ({ id: appId, name: 'Vaultwarden', icon: '🔐' }),
    getVersionDetail: async () => ({
      version: '1.0.0',
      defaultEnv: TOKENIZED_ENV,
      defaults: { ports: [], volumes: [] },
    }),
    getVersionDetailByRef: async () => ({
      appId: 'vaultwarden',
      version: '1.0.0',
      defaultEnv: TOKENIZED_ENV,
      defaults: { ports: [], volumes: [] },
    }),
  } as unknown as CatalogArg;
}

function makeValidation(): ValidationArg {
  return {
    validateDraft: async () => ({ ok: true, errors: [], warnings: [] }),
    preflightCheck: async () => ({ ok: true, checks: [] }),
  } as unknown as ValidationArg;
}

describe('Seed-time platform-token prefill (PR2)', () => {
  let dataRoot: string;

  beforeEach(async () => {
    dataRoot = await mkdtemp(join(tmpdir(), 'hola-token-prefill-'));
  });

  afterEach(async () => {
    await rm(dataRoot, { recursive: true, force: true });
  });

  test('createDraft keeps ${HOLA_APP_HOST} literal and resolves ${HOLA_BASE_DOMAIN}', async () => {
    const storage = new RealStorageService({ holaDir: dataRoot });
    const routing = new MockRoutingService({ baseDomain: 'example.com' });
    const drafts = new RealDraftService(storage, makeCatalog(), makeValidation(), undefined, routing);

    const { draftId } = await drafts.createDraft({ appId: 'vaultwarden', version: '1.0.0' });
    const draft = await drafts.getDraft(draftId);

    // The final name is not known yet, so the host stays as intent…
    expect(draft.appEnv.find((e) => e.key === 'DOMAIN')?.value).toBe('https://${HOLA_APP_HOST}');
    // …and the app-id host is never baked in.
    expect(JSON.stringify(draft.appEnv)).not.toContain('vaultwarden.example.com');
    expect(draft.appEnv.find((e) => e.key === 'INSTANCE_DOMAIN')?.value).toBe('example.com');
    // An unrelated value is untouched.
    expect(draft.appEnv.find((e) => e.key === 'UNRELATED')?.value).toBe('plain-value');
  });

  test('the CreateDraftResponse (used to seed the wizard) carries the same values', async () => {
    const storage = new RealStorageService({ holaDir: dataRoot });
    const routing = new MockRoutingService({ baseDomain: 'example.com' });
    const drafts = new RealDraftService(storage, makeCatalog(), makeValidation(), undefined, routing);

    const response = await drafts.createDraft({ appId: 'vaultwarden', version: '1.0.0' });
    expect(response.appEnv.find((e) => e.key === 'DOMAIN')?.value).toBe('https://${HOLA_APP_HOST}');
    expect(response.appEnv.find((e) => e.key === 'INSTANCE_DOMAIN')?.value).toBe('example.com');
  });

  test('install-by-ref (createDraftFromRef) follows the same rule', async () => {
    const storage = new RealStorageService({ holaDir: dataRoot });
    const routing = new MockRoutingService({ baseDomain: 'example.com' });
    const drafts = new RealDraftService(storage, makeCatalog(), makeValidation(), undefined, routing);

    const response = await drafts.createDraft({ ociRef: 'ghcr.io/try-hola/vaultwarden:1.0.0' });
    expect(response.appEnv.find((e) => e.key === 'DOMAIN')?.value).toBe('https://${HOLA_APP_HOST}');
    expect(response.appEnv.find((e) => e.key === 'INSTANCE_DOMAIN')?.value).toBe('example.com');
  });

  test('an operator-typed literal value is kept exactly as typed', async () => {
    const storage = new RealStorageService({ holaDir: dataRoot });
    const routing = new MockRoutingService({ baseDomain: 'example.com' });
    const drafts = new RealDraftService(storage, makeCatalog(), makeValidation(), undefined, routing);

    const { draftId } = await drafts.createDraft({ appId: 'vaultwarden', version: '1.0.0' });
    const draft = await drafts.getDraft(draftId);
    const appEnv = draft.appEnv.map((e) => (e.key === 'DOMAIN' ? { ...e, value: 'https://vault.family.example.org' } : e));
    await drafts.updateDraft(draftId, { appEnv });
    const after = await drafts.getDraft(draftId);
    expect(after.appEnv.find((e) => e.key === 'DOMAIN')?.value).toBe('https://vault.family.example.org');
  });

  test('without a routing service (back-compat), the literal token survives unresolved', async () => {
    const storage = new RealStorageService({ holaDir: dataRoot });
    const drafts = new RealDraftService(storage, makeCatalog(), makeValidation());

    const { draftId } = await drafts.createDraft({ appId: 'vaultwarden', version: '1.0.0' });
    const draft = await drafts.getDraft(draftId);
    expect(draft.appEnv.find((e) => e.key === 'DOMAIN')?.value).toBe('https://${HOLA_APP_HOST}');
  });
});
