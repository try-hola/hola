import { HolaSdk } from '@hola/sdk';
import { STABLE_CHANNEL, qualificationWasNote } from '@hola/shared';
import type { CatalogApp, GetCatalogAppsResponse } from '@hola/shared';

import { maybeNotifyUpdate } from '../../lib/update-notice';
import { connectionHint } from '../../lib/saved-credentials';

export interface CatalogOptions {
  /** Force the server to re-fetch its catalog sources before listing (#464).
   *  The server caches the index for 24h by default, so a version published
   *  moments ago is otherwise invisible — to `hola catalog` and to `hola
   *  upgrade` alike. */
  refresh?: boolean;
  category?: string;
  source?: string;
  limit?: number | string;
  json?: boolean;
}

/**
 * Qualification suffix for an official-catalog app (spec 017), e.g.
 * `  [Verified 2026-12-20]`, `  [Experimental · 2 limitations]`,
 * `  [Community (previously verified)]`. Official apps with no record read
 * `[Not assessed]`; apps from other sources get none (they are badged by
 * source instead). The level is the server's — already lowered for this host.
 */
export function qualificationSuffix(app: Pick<CatalogApp, 'source' | 'qualification'>): string {
  if (app.source && app.source !== 'hola') return '';
  const q = app.qualification;
  if (!q) return '  [Not assessed]';
  let label: string;
  if (q.level === 'verified') label = q.assessedAt ? `Verified ${q.assessedAt}` : 'Verified';
  else if (q.level === 'experimental') {
    const n = q.limitations.length;
    label = n ? `Experimental · ${n} limitation${n === 1 ? '' : 's'}` : 'Experimental';
  } else label = 'Community';
  // Same note as the dashboard pill; a lowered level never says "Verified" (FR-016, #686).
  const note = qualificationWasNote(q);
  return `  [${label}${note ? ` (${note})` : ''}]`;
}

/** List/search the app catalog (GET /api/catalog/apps). */
export async function runCatalog(
  query: string | undefined,
  opts: CatalogOptions,
  injected?: { sdk?: HolaSdk },
): Promise<void> {
  const sdk = injected?.sdk ?? new HolaSdk();
  try {
    if (opts.refresh) {
      const res = (await sdk.catalog.refresh(true)) as { sources?: Array<{ id: string; ok: boolean; error?: string }> };
      for (const src of res.sources ?? []) {
        if (!opts.json)
          console.log(src.ok ? `Refreshed ${src.id}` : `Could not refresh ${src.id}: ${src.error ?? 'unknown error'}`);
      }
    }
    const limit = opts.limit !== undefined ? Number(opts.limit) : 100;
    const res = (await sdk.catalog.apps({
      q: query,
      category: opts.category,
      source: opts.source,
      page: 1,
      limit: Number.isFinite(limit) ? limit : 100,
    })) as GetCatalogAppsResponse;

    if (opts.json) {
      console.log(JSON.stringify(res, null, 2));
      return;
    }

    if (!res.items.length) {
      console.log('No apps found. (Is HOLA_CATALOG_URL set on the server?)');
      await maybeNotifyUpdate(sdk, opts);
      return;
    }

    const idWidth = Math.max(3, ...res.items.map((a) => a.id.length));
    for (const app of res.items) {
      // Badge apps from a non-default source so their origin/trust is visible.
      const badge = app.source && app.source !== 'hola' ? `  [${app.source}·${app.trust}]` : '';
      // #428: apps offering a channel beyond stable, e.g. "(channels: rc)".
      const nonStableChannels = (app.channels ?? []).filter((c) => c !== STABLE_CHANNEL);
      const channels = nonStableChannels.length ? `  (channels: ${nonStableChannels.join(', ')})` : '';
      console.log(
        `${app.icon || '📦'} ${app.id.padEnd(idWidth)}  ${app.description}${badge}${channels}${qualificationSuffix(app)}`,
      );
    }
    console.log(`\n${res.total} app(s). Install with: hola install <id> [--source <source>]`);
    await maybeNotifyUpdate(sdk, opts);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`Catalog list failed: ${msg}`);
    if (/fetch failed|ECONNREFUSED|network|connect/i.test(msg)) console.error(connectionHint());
    process.exitCode = 1;
  }
}
