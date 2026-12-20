import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

import { runCatalog } from '../commands/catalog/catalog';
import type { HolaSdk } from '@hola/sdk';

function makeSdk(items: Array<{ id: string; name: string; description: string; icon: string; channels?: string[] }>) {
  return {
    catalog: {
      apps: vi.fn(async () => ({ items, page: 1, limit: 100, total: items.length })),
      refresh: vi.fn(async () => ({ success: true, sources: [{ id: 'hola', name: 'Hola', ok: true }] })),
    },
  };
}

describe('catalog', () => {
  let logs: string[];
  beforeEach(() => {
    process.exitCode = 0;
    logs = [];
    vi.spyOn(console, 'log').mockImplementation((m?: unknown) => {
      logs.push(String(m));
    });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    process.exitCode = 0;
  });

  it('lists apps and passes the query through to the catalog endpoint', async () => {
    const sdk = makeSdk([{ id: 'gitea', name: 'Gitea', description: 'Git service', icon: '🍵' }]);
    await runCatalog('git', { category: 'apps' }, { sdk: sdk as unknown as HolaSdk });

    expect(sdk.catalog.apps).toHaveBeenCalledWith({ q: 'git', category: 'apps', page: 1, limit: 100 });
    expect(logs.join('\n')).toContain('gitea');
    expect(logs.join('\n')).toContain('Git service');
  });

  it('emits JSON with --json', async () => {
    const sdk = makeSdk([{ id: 'gitea', name: 'Gitea', description: 'Git service', icon: '🍵' }]);
    await runCatalog(undefined, { json: true }, { sdk: sdk as unknown as HolaSdk });
    const parsed = JSON.parse(logs.join('\n'));
    expect(parsed.items[0].id).toBe('gitea');
  });

  it('handles an empty catalog', async () => {
    const sdk = makeSdk([]);
    await runCatalog(undefined, {}, { sdk: sdk as unknown as HolaSdk });
    expect(logs.join('\n')).toMatch(/No apps found/i);
  });

  // #428
  it('shows a (channels: rc) suffix for an app with a non-stable channel', async () => {
    const sdk = makeSdk([
      { id: 'demo', name: 'Demo', description: 'Demo app', icon: '📦', channels: ['stable', 'rc'] },
    ]);
    await runCatalog(undefined, {}, { sdk: sdk as unknown as HolaSdk });
    expect(logs.join('\n')).toContain('(channels: rc)');
  });

  it('shows no channels suffix for an app on stable only', async () => {
    const sdk = makeSdk([{ id: 'demo', name: 'Demo', description: 'Demo app', icon: '📦', channels: ['stable'] }]);
    await runCatalog(undefined, {}, { sdk: sdk as unknown as HolaSdk });
    expect(logs.join('\n')).not.toContain('channels:');
  });
  // --- --refresh (#464) -------------------------------------------------------

  it('--refresh re-fetches the sources before listing, and says which', async () => {
    // The server caches its catalog index for 24h, so a version published moments
    // ago is invisible without this — to `catalog` and to `upgrade` alike.
    const sdk = makeSdk([{ id: 'gitea', name: 'Gitea', description: 'Git service', icon: '🍵' }]);
    await runCatalog(undefined, { refresh: true }, { sdk: sdk as unknown as HolaSdk });

    expect(sdk.catalog.refresh).toHaveBeenCalledWith(true);
    expect(logs.join('\n')).toContain('Refreshed hola');
    expect(sdk.catalog.apps).toHaveBeenCalled();
  });

  it('without --refresh it never refreshes', async () => {
    const sdk = makeSdk([{ id: 'gitea', name: 'Gitea', description: 'Git service', icon: '🍵' }]);
    await runCatalog(undefined, {}, { sdk: sdk as unknown as HolaSdk });
    expect(sdk.catalog.refresh).not.toHaveBeenCalled();
  });

  it('a source that fails to refresh is named, and the listing still happens', async () => {
    const sdk = makeSdk([{ id: 'gitea', name: 'Gitea', description: 'Git service', icon: '🍵' }]);
    sdk.catalog.refresh = vi.fn(async () => ({
      success: false,
      sources: [{ id: 'pofallon', name: 'p', ok: false, error: 'HTTP 404' }],
    }));
    await runCatalog(undefined, { refresh: true }, { sdk: sdk as unknown as HolaSdk });

    expect(logs.join('\n')).toContain('Could not refresh pofallon: HTTP 404');
    expect(sdk.catalog.apps).toHaveBeenCalled();
  });

  it('an unreachable server gets the saved-credentials hint, not just "set HOLA_API_URL" (#620)', async () => {
    const errs: string[] = [];
    vi.spyOn(console, 'error').mockImplementation((m?: unknown) => {
      errs.push(String(m));
    });
    const sdk = {
      catalog: {
        apps: vi.fn(async () => {
          throw new Error('fetch failed');
        }),
      },
    };
    await runCatalog(undefined, {}, { sdk: sdk as unknown as HolaSdk });
    expect(process.exitCode).toBe(1);
    expect(errs.join('\n')).toContain('could not reach the Hola API');
    expect(errs.join('\n')).toMatch(/hola credentials --host|source /);
  });
});

// --- qualification (spec 017) -------------------------------------------------

describe('catalog: qualification suffix', () => {
  let logs: string[];
  beforeEach(() => {
    process.exitCode = 0;
    logs = [];
    vi.spyOn(console, 'log').mockImplementation((m?: unknown) => {
      logs.push(String(m));
    });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    process.exitCode = 0;
  });

  const app = (id: string, extra: Record<string, unknown>) => ({
    id,
    name: id,
    description: `${id} app`,
    icon: '📦',
    source: 'hola',
    trust: 'verified',
    ...extra,
  });
  const sdkWith = (items: unknown[]) =>
    ({
      catalog: { apps: vi.fn(async () => ({ items, page: 1, limit: 100, total: items.length })), refresh: vi.fn() },
    }) as unknown as HolaSdk;

  it('labels each official app with its level, and badges other sources by source only', async () => {
    await runCatalog(
      undefined,
      {},
      {
        sdk: sdkWith([
          app('immich', {
            qualification: { level: 'verified', criteriaVersion: 1, assessedAt: '2026-12-20', limitations: [] },
          }),
          app('gitea', { qualification: { level: 'community', criteriaVersion: 1, limitations: [] } }),
          app('postiz', {
            qualification: {
              level: 'experimental',
              criteriaVersion: 1,
              limitations: [
                { summary: 'a', severity: 'blocking', issues: [] },
                { summary: 'b', severity: 'informational', issues: [] },
              ],
            },
          }),
          app('mealie', {
            qualification: {
              level: 'community',
              declaredLevel: 'verified',
              criteriaVersion: 1,
              limitations: [],
              invalidated: 'x',
            },
          }),
          app('linkding', {
            qualification: {
              level: 'experimental',
              declaredLevel: 'community',
              criteriaVersion: 1,
              limitations: [{ summary: 'a', severity: 'blocking', issues: [] }],
              invalidated: 'x',
            },
          }),
          app('newapp', {}),
          app('cms', {
            source: 'acme',
            trust: 'community',
            qualification: { level: 'verified', criteriaVersion: 1, assessedAt: '2026-12-20', limitations: [] },
          }),
        ]),
      },
    );
    const line = (id: string) => logs.find((l) => l.includes(` ${id} `)) ?? '';
    expect(line('immich')).toMatch(/\[Verified 2026-12-20\]$/);
    expect(line('gitea')).toMatch(/\[Community\]$/);
    expect(line('postiz')).toMatch(/\[Experimental · 2 limitations\]$/);
    // #686: a lowered level never carries the word "Verified" (FR-016); same wording as the web pill.
    expect(line('mealie')).toMatch(/\[Community \(previously verified\)\]$/);
    expect(line('mealie')).not.toContain('Verified');
    expect(line('linkding')).toMatch(/\[Experimental · 1 limitation \(declared community\)\]$/);
    expect(line('newapp')).toMatch(/\[Not assessed\]$/);
    expect(line('cms')).toMatch(/\[acme·community\]$/);
    expect(line('cms')).not.toContain('Verified');
  });

  it('--json carries the qualification object verbatim', async () => {
    const q = {
      level: 'experimental',
      criteriaVersion: 1,
      limitations: [{ summary: 'a', severity: 'blocking', issues: ['https://github.com/try-hola/apps/issues/134'] }],
    };
    await runCatalog(undefined, { json: true }, { sdk: sdkWith([app('postiz', { qualification: q })]) });
    expect(JSON.parse(logs.join('\n')).items[0].qualification).toEqual(q);
  });
});
