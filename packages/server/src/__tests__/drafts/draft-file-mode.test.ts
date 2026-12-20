/**
 * A draft's `draft.json` and its finalized `manifest.json` hold the same
 * resolved settings, generated secrets included, as a release's
 * `manifest.json` (#735), so they are written `0600` too.
 *
 * `RealStorageService` over a `mkdtemp` dir: `MockStorageService` keeps
 * content in a Map and only logs the mode, so a mode assertion against it
 * would assert nothing.
 */
import { describe, test, expect, beforeEach, afterEach } from 'bun:test';
import { mkdtemp, rm, stat } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';

import { RealDraftService } from '../../services/core/draft';
import { RealStorageService } from '../../services/core/storage';

type CatalogArg = ConstructorParameters<typeof RealDraftService>[1];
type ValidationArg = ConstructorParameters<typeof RealDraftService>[2];

const catalog = {
  getApp: async (appId: string) => ({ id: appId, name: 'Demo App', icon: '🧪' }),
  getVersionDetail: async () => ({
    defaultEnv: [{ key: 'DB_PASSWORD', value: 'seeded-secret-value', isSecret: true }],
    defaults: { ports: [], volumes: [] },
  }),
} as unknown as CatalogArg;

const validation = {
  validateDraft: async () => ({ ok: true, errors: [], warnings: [] }),
  preflightCheck: async () => ({ ok: true, checks: [] }),
} as unknown as ValidationArg;

async function modeOf(path: string): Promise<number> {
  return (await stat(path)).mode & 0o777;
}

describe('draft files that hold secrets are written 0600', () => {
  let dataRoot: string;

  beforeEach(async () => {
    dataRoot = await mkdtemp(join(tmpdir(), 'hola-draft-mode-'));
  });

  afterEach(async () => {
    await rm(dataRoot, { recursive: true, force: true });
  });

  test('draft.json and the finalized manifest.json', async () => {
    const drafts = new RealDraftService(new RealStorageService({ holaDir: dataRoot }), catalog, validation);
    const { draftId } = await drafts.createDraft({ appId: 'demoapp', version: '1.0.0' });
    await drafts.updateDraft(draftId, { composeOverride: 'services:\n  demoapp:\n    image: demoapp:1.0.0\n' });

    const draftPath = join(dataRoot, 'drafts', draftId, 'draft.json');
    expect(await Bun.file(draftPath).text()).toContain('seeded-secret-value');
    expect(await modeOf(draftPath)).toBe(0o600);

    await drafts.finalizeDraft(draftId);
    const finalizedDir = join(dataRoot, 'drafts', draftId, 'finalized');
    expect(await Bun.file(join(finalizedDir, 'manifest.json')).text()).toContain('seeded-secret-value');
    expect(await modeOf(join(finalizedDir, 'manifest.json'))).toBe(0o600);
    expect(await modeOf(join(finalizedDir, 'compose-override.yml'))).toBe(0o600);
    expect(await modeOf(draftPath)).toBe(0o600);
  });
});
