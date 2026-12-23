/**
 * `bun run --cwd packages/release artifacts check --catalog <catalog.json> [--out <file>]`
 * Anonymous, read-only GHCR evidence (spec 013 R13). Writes docs/release/artifact-trust.json.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { artifactsCheck, catalogRefs, PLATFORM_REFS } from './check';
import type { Fetch } from './check';

export async function main(argv: string[], fetchImpl: Fetch = fetch as unknown as Fetch): Promise<number> {
  if (argv[0] !== 'check') {
    console.error('usage: artifacts check --catalog <catalog.json> [--out <file>]');
    return 2;
  }
  let catalog: string | undefined;
  let out = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../docs/release/artifact-trust.json');
  for (let i = 1; i < argv.length; i++) {
    if (argv[i] === '--catalog') catalog = argv[++i];
    else if (argv[i] === '--out') out = resolve(argv[++i]!);
  }
  if (!catalog) {
    console.error('artifacts check: --catalog <path to try-hola/apps catalog.json> is required');
    return 2;
  }
  const refs = [...catalogRefs(JSON.parse(readFileSync(catalog, 'utf8'))), ...PLATFORM_REFS];
  const doc = await artifactsCheck(refs, {
    fetch: fetchImpl,
    now: () => new Date().toISOString(),
    command: 'bun run --cwd packages/release artifacts check --catalog <apps>/catalog.json',
  });
  writeFileSync(out, JSON.stringify(doc, null, 2) + '\n');
  console.log(
    `${doc.summary.refs} refs: ${doc.summary.anonymousPullable} anonymously pullable, ${doc.summary.signed} signed; attestations present on ${doc.summary.sbomAttested} (SBOM) and ${doc.summary.scanAttested} (scan), ${doc.summary.grandfathered} grandfathered → ${out}`,
  );
  return 0;
}

if (import.meta.main) process.exit(await main(process.argv.slice(2)));
