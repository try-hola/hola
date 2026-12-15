import { describe, expect, it } from 'bun:test';
import type { CreateDraftRequest } from '@hola/shared';

import { BundleUnavailableError, mapErrorToResponse } from '../../middleware/error-mapping';
import { CatalogMissError, createDraftFresh } from '../../services/core/draft-fresh';

type Refresh = Array<{ id: string; name: string; ok: boolean; error?: string }>;

function harness(outcomes: Array<'ok' | Error>, refresh: () => Promise<Refresh> = async () => [{ id: 'hola', name: 'Hola', ok: true }]) {
  const calls = { create: 0, refresh: 0 };
  return {
    calls,
    services: {
      drafts: {
        createDraft: async () => {
          const o = outcomes[calls.create++];
          if (o instanceof Error) throw o;
          return { draftId: 'drf_1' } as never;
        },
      },
      catalog: { refresh: async (force?: boolean) => { expect(force).toBe(true); calls.refresh++; return refresh(); } },
    },
  };
}

const req = { appId: 'gitea', version: '1.2.3' } as CreateDraftRequest;
const vnf = () => new BundleUnavailableError('VERSION_NOT_FOUND: gitea@1.2.3', 'VERSION_NOT_FOUND');

describe('createDraftFresh (spec 016, #614)', () => {
  it('does not refresh when the first attempt succeeds', async () => {
    const h = harness(['ok']);
    expect((await createDraftFresh(h.services, req)).draftId).toBe('drf_1');
    expect(h.calls).toEqual({ create: 1, refresh: 0 });
  });

  it('refreshes once on VERSION_NOT_FOUND and succeeds against the fresh catalog', async () => {
    const h = harness([vnf(), 'ok']);
    const reasons: string[] = [];
    expect((await createDraftFresh(h.services, req, (r) => reasons.push(r))).draftId).toBe('drf_1');
    expect(h.calls).toEqual({ create: 2, refresh: 1 });
    expect(reasons).toEqual(['VERSION_NOT_FOUND']);
  });

  it('reports catalogRefreshed: true when the version is still missing after the refresh', async () => {
    const h = harness([vnf(), vnf()]);
    const err = await createDraftFresh(h.services, req).catch((e) => e);
    expect(err).toBeInstanceOf(CatalogMissError);
    expect(err.code).toBe('VERSION_NOT_FOUND');
    expect(err.details).toEqual({ catalogRefreshed: true });
    expect(h.calls).toEqual({ create: 2, refresh: 1 });
    const { status, body } = mapErrorToResponse(err);
    expect(status).toBe(404);
    expect(body.error.details).toEqual({ catalogRefreshed: true });
  });

  it('keeps the original error and says the refresh failed when it throws', async () => {
    const h = harness([vnf()], async () => { throw new Error('catalog unreachable'); });
    const err = await createDraftFresh(h.services, req).catch((e) => e);
    expect(err.code).toBe('VERSION_NOT_FOUND');
    expect(err.message).toContain('gitea@1.2.3');
    expect(err.details).toEqual({ catalogRefreshed: false, refreshError: 'catalog unreachable' });
    expect(h.calls).toEqual({ create: 1, refresh: 1 });
  });

  it('names the sources whose refresh failed', async () => {
    const h = harness([vnf(), vnf()], async () => [{ id: 'myorg', name: 'My org', ok: false, error: 'HTTP 503' }]);
    const err = await createDraftFresh(h.services, req).catch((e) => e);
    expect(err.details).toEqual({ catalogRefreshed: true, refreshError: 'myorg: HTTP 503' });
  });

  it('treats APP_NOT_FOUND the same way and maps it to a 404 instead of a 500', async () => {
    const h = harness([new Error('APP_NOT_FOUND'), new Error('APP_NOT_FOUND')]);
    const err = await createDraftFresh(h.services, { appId: 'nope' } as CreateDraftRequest).catch((e) => e);
    expect(err.code).toBe('APP_NOT_FOUND');
    expect(err.message).toBe("App 'nope' is not in the catalog");
    expect(mapErrorToResponse(err).status).toBe(404);
    expect(h.calls.refresh).toBe(1);
  });

  it('never refreshes for any other error', async () => {
    const boom = new Error('registry denied');
    const h = harness([boom]);
    expect(await createDraftFresh(h.services, req).catch((e) => e)).toBe(boom);
    expect(h.calls.refresh).toBe(0);
  });

  it('never refreshes for install-from-ref', async () => {
    const h = harness([vnf()]);
    await createDraftFresh(h.services, { ociRef: 'ghcr.io/x/y:1' } as CreateDraftRequest).catch(() => {});
    expect(h.calls.refresh).toBe(0);
  });
});
