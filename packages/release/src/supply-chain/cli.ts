/**
 * `bun run --cwd packages/release supply-chain grandfather --catalog <catalog.json> [--apps-commit <sha>]`
 * Prints the TypeScript module body on stdout (spec 023).
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

import type { Fetch } from '../artifacts/check';
import { listHash, renderModule, selectGrandfathered } from './grandfather';

function gitHead(dir: string): string {
  const r = Bun.spawnSync(['git', '-C', dir, 'rev-parse', 'HEAD']);
  return r.exitCode === 0 ? r.stdout.toString().trim() : 'unknown';
}

export async function main(argv: string[], fetchImpl: Fetch = fetch as unknown as Fetch): Promise<number> {
  const option = (name: string) => {
    const i = argv.indexOf(name);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const catalog = option('--catalog');
  if (argv[0] !== 'grandfather' || !catalog) {
    console.error('usage: supply-chain grandfather --catalog <catalog.json> [--apps-commit <sha>]');
    return 2;
  }
  const entries = await selectGrandfathered(JSON.parse(readFileSync(catalog, 'utf8')), fetchImpl);
  const meta = {
    generated: new Date().toISOString().slice(0, 10),
    appsCommit: option('--apps-commit') ?? gitHead(dirname(resolve(catalog))),
  };
  process.stdout.write(renderModule(entries, meta));
  console.error(`${entries.length} grandfathered references; list sha256 ${listHash(entries)}`);
  return 0;
}

if (import.meta.main) process.exit(await main(process.argv.slice(2)));
