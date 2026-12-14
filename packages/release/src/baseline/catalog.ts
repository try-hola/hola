import type { CatalogBaseline, Unverified } from './types';

export interface CatalogSource {
  /** Returns the apps repo head sha and the parsed catalog.json. Throws on any failure. */
  fetch(): Promise<{ sha: string; catalog: unknown }>;
}

/** Default source: `git ls-remote` for the sha, then raw.githubusercontent.com for catalog.json. */
export const remoteCatalogSource: CatalogSource = {
  async fetch() {
    const proc = Bun.spawn(['git', 'ls-remote', 'https://github.com/try-hola/apps', 'HEAD'], { stdout: 'pipe', stderr: 'pipe' });
    const [out, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
    const sha = out.split(/\s+/)[0] ?? '';
    if (code !== 0 || !/^[0-9a-f]{40}$/.test(sha)) throw new Error(`git ls-remote try-hola/apps failed (exit ${code})`);
    const res = await fetch(`https://raw.githubusercontent.com/try-hola/apps/${sha}/catalog.json`);
    if (!res.ok) throw new Error(`catalog.json fetch failed: HTTP ${res.status}`);
    return { sha, catalog: await res.json() };
  },
};

interface CatalogEntry {
  versions?: { channel?: string }[];
}

/** An entry is stable-channel when any version has channel absent or "stable" (ADR 0005). */
export function summarizeCatalog(sha: string, catalog: unknown, now: string): CatalogBaseline {
  const apps = (catalog as { apps?: CatalogEntry[] } | null)?.apps;
  if (!Array.isArray(apps)) throw new Error('catalog.json has no "apps" array');
  const stable = apps.filter((a) => (a.versions ?? []).some((v) => v.channel === undefined || v.channel === 'stable'));
  return { repo: 'try-hola/apps', sha, entries: apps.length, stableChannelEntries: stable.length, fetchedAt: now };
}

export async function loadCatalog(source: CatalogSource, now: string): Promise<CatalogBaseline | Unverified> {
  try {
    const { sha, catalog } = await source.fetch();
    return summarizeCatalog(sha, catalog, now);
  } catch (e) {
    return { status: 'unverified', error: (e as Error).message, at: now };
  }
}
