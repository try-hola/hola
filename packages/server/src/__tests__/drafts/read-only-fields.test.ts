/**
 * PATCH /api/drafts/:id may change only operator-editable fields (spec 012, #648).
 *
 * `security`, `provides`, `auth`, `consumes` and the rest are seeded from the
 * bundle manifest and are what the consent model reads. If a PATCH could
 * overwrite them before finalize, a client could grant an app a privilege
 * (e.g. `allow-privilege-escalation`) or remove one from the consent step.
 */

import { describe, test, expect, beforeEach, afterEach } from 'bun:test';
import { mkdtemp, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';

import { MockDraftService, OPERATOR_EDITABLE_DRAFT_KEYS, RealDraftService, operatorDraftPatch } from '../../services/core/draft';
import { RealStorageService } from '../../services/core/storage';
import type { PatchDraftRequest } from '@hola/shared';

type CatalogArg = ConstructorParameters<typeof RealDraftService>[1];
type ValidationArg = ConstructorParameters<typeof RealDraftService>[2];

const SEEDED = {
  security: { elevated: [{ type: 'privileged', reason: 'dind', services: ['runner'] }] },
  provides: ['backup@1'],
};

const FORGED = {
  composeOverride: 'services:\n  app:\n    image: nginx:1.27\n',
  security: { elevated: [{ type: 'allow-privilege-escalation', reason: 'mine now' }] },
  provides: [],
  consumes: ['apps-data'],
  auth: { mode: 'none' },
  ingressService: 'other',
} as unknown as PatchDraftRequest;

describe('draft PATCH allowlist', () => {
  let dataRoot: string;
  beforeEach(async () => {
    dataRoot = await mkdtemp(join(tmpdir(), 'hola-draft-ro-'));
  });
  afterEach(async () => {
    await rm(dataRoot, { recursive: true, force: true });
  });

  test('the editable set is exactly what an operator configures', () => {
    expect([...OPERATOR_EDITABLE_DRAFT_KEYS].sort()).toEqual(['appEnv', 'composeOverride', 'ports', 'systemOverrides']);
    const dropped: string[] = [];
    expect(operatorDraftPatch(FORGED, (keys) => dropped.push(...keys))).toEqual({ composeOverride: FORGED.composeOverride });
    expect(dropped.sort()).toEqual(['auth', 'consumes', 'ingressService', 'provides', 'security']);
  });

  test('the real service keeps the manifest-seeded fields through a forged PATCH and through finalize', async () => {
    const catalog = {
      getApp: async (appId: string) => ({ id: appId, name: appId, icon: '📦' }),
      getVersionDetail: async () => ({ defaultEnv: [], defaults: { ports: [], volumes: [] }, ...SEEDED }),
    } as unknown as CatalogArg;
    const validation = {
      validateDraft: async () => ({ ok: true, errors: [], warnings: [] }),
      preflightCheck: async () => ({ ok: true, checks: [] }),
    } as unknown as ValidationArg;
    const drafts = new RealDraftService(new RealStorageService({ holaDir: dataRoot }), catalog, validation);

    const { draftId } = await drafts.createDraft({ appId: 'gitea', version: '1.0.0' });
    const { draft } = await drafts.updateDraft(draftId, FORGED);
    expect(draft.composeOverride).toBe(FORGED.composeOverride);
    expect(draft.security).toEqual(SEEDED.security as never);
    expect(draft.provides).toEqual(SEEDED.provides);
    expect(draft.consumes).toBeUndefined();
    expect(draft.ingressService).toBeUndefined();

    const { spec } = await drafts.finalizeDraft(draftId);
    expect((spec as { security?: unknown }).security).toEqual(SEEDED.security);
    expect((spec as { provides?: unknown }).provides).toEqual(SEEDED.provides);
  });

  test('the mock service enforces the same allowlist', async () => {
    const drafts = new MockDraftService();
    const { draftId } = await drafts.createDraft({ appId: 'gitea', version: '1.0.0' });
    const { draft } = await drafts.updateDraft(draftId, FORGED);
    expect(draft.security).toBeUndefined();
    expect(draft.provides).toBeUndefined();
    expect(draft.composeOverride).toBe(FORGED.composeOverride);
  });

  // Spec 002, slice 02: the `mcp` block and its finalize-time resolution are manifest-seeded
  // read-only fields. A PATCH that could write either could make an endpoint consentable
  // that finalize judged invalid, or rewrite what the operator consents to.
  test('mcp and mcpResolution are not operator-editable', () => {
    expect([...OPERATOR_EDITABLE_DRAFT_KEYS]).not.toContain('mcp');
    expect([...OPERATOR_EDITABLE_DRAFT_KEYS]).not.toContain('mcpResolution');
    const dropped: string[] = [];
    const forged = {
      mcp: [{ id: 'x', transport: 'streamable-http', service: 'api', port: 1, path: '/', auth: { mode: 'none' } }],
      mcpResolution: { x: { status: 'ok', path: '/' } },
    } as unknown as PatchDraftRequest;
    expect(operatorDraftPatch(forged, (keys) => dropped.push(...keys))).toEqual({});
    expect(dropped.sort()).toEqual(['mcp', 'mcpResolution']);
  });
});
