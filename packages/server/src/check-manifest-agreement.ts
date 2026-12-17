/**
 * `bun run --cwd packages/server manifest-agreement [--apps-ref <ref> | --schema <path|https-url>]`
 *
 * Checks that the bundle-manifest fields this server reads agree with try-hola/apps'
 * `schemas/manifest.schema.json` (hola#642; rules in `services/core/manifest-contract.ts`,
 * procedure in docs/MANIFEST_AGREEMENT.md). By default it fetches the schema from
 * try-hola/apps at `main` over a public raw.githubusercontent.com GET; `--apps-ref` picks
 * another branch, tag or commit, and `--schema` reads a local checkout instead.
 *
 * Exit: 0 agreement, 1 at least one mismatch, 2 usage error or a schema that could not
 * be read (never reported as agreement).
 */
import { readFileSync } from 'node:fs';

import { checkContractRefAgreement, checkManifestAgreement } from './services/core/manifest-contract';

export const appsSchemaUrl = (ref: string): string => `https://raw.githubusercontent.com/try-hola/apps/${ref}/schemas/manifest.schema.json`;

export type FetchText = (url: string) => Promise<{ status: number; text(): Promise<string> }>;

export interface Io {
  fetch: FetchText;
  readFile(path: string): string;
  out(line: string): void;
  err(line: string): void;
}

const defaultIo: Io = {
  fetch: (url) => fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(30_000) }),
  readFile: (p) => readFileSync(p, 'utf8'),
  out: (l) => console.log(l),
  err: (l) => console.error(l),
};

const USAGE = 'usage: manifest-agreement [--apps-ref <branch|tag|sha>] [--schema <path|https-url>]';
const REF = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/;

export async function main(argv: string[], io: Io = defaultIo): Promise<number> {
  let ref = 'main';
  let schema: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const value = argv[i + 1];
    if (argv[i] === '--apps-ref' && value !== undefined) ref = value;
    else if (argv[i] === '--schema' && value !== undefined) schema = value;
    else {
      io.err(USAGE);
      return 2;
    }
    i++;
  }
  if (!REF.test(ref) || ref.includes('..')) {
    io.err(`manifest-agreement: --apps-ref ${JSON.stringify(ref)} is not a branch, tag or commit name`);
    return 2;
  }
  const source = schema ?? appsSchemaUrl(ref);

  let parsed: unknown;
  try {
    let text: string;
    if (/^https?:\/\//.test(source)) {
      if (!source.startsWith('https://')) throw new Error('refusing a plain-http source');
      const res = await io.fetch(source);
      if (res.status !== 200) throw new Error(`HTTP ${res.status}`);
      text = await res.text();
    } else {
      text = io.readFile(source);
    }
    parsed = JSON.parse(text);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error('not a JSON Schema object');
  } catch (e) {
    io.err(`manifest-agreement: cannot read the apps manifest schema from ${source}: ${(e as Error).message}`);
    return 2;
  }

  const findings = [...checkManifestAgreement(parsed), ...checkContractRefAgreement(parsed)];
  for (const f of findings) io.out(`MISMATCH ${f.path} [${f.rule}]: ${f.detail}`);
  io.out(
    findings.length === 0
      ? `manifest agreement: OK against ${source}`
      : `manifest agreement: ${findings.length} mismatch(es) against ${source}; see docs/MANIFEST_AGREEMENT.md`,
  );
  return findings.length === 0 ? 0 : 1;
}

if (import.meta.main) process.exit(await main(process.argv.slice(2)));
