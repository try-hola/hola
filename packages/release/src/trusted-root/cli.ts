/**
 * `bun run --cwd packages/release trusted-root [--embedded <path>] [--upstream <path|url>] [--report <file>]`
 *
 * Report-only refresh check for the CLI's embedded Sigstore trusted root (hola#651).
 * Compares `packages/cli/src/lib/trust/sigstore-trusted-root.json` with upstream
 * `sigstore/root-signing` `targets/trusted_root.json` and prints what changed. It never
 * writes the snapshot: refreshing it is a reviewed pull request
 * (`docs/release/ARTIFACT_TRUST.md`, "Refreshing the embedded snapshot").
 *
 * Exit: 0 current, 1 drift, 2 usage error or an input that could not be read or is not a
 * trusted root (a failed fetch is never reported as "current" or as "drift").
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { compareTrustedRoots, renderReport, TrustedRootError, UPSTREAM_TRUSTED_ROOT_URL } from './compare';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
export const EMBEDDED_TRUSTED_ROOT = join(REPO_ROOT, 'packages/cli/src/lib/trust/sigstore-trusted-root.json');

/** A path inside the repository is reported relative to its root (the report becomes an issue body). */
const shown = (source: string): string => {
  if (/^https?:\/\//.test(source)) return source;
  const rel = relative(REPO_ROOT, resolve(source));
  return rel.startsWith('..') || isAbsolute(rel) ? source : rel;
};

export type FetchText = (url: string) => Promise<{ status: number; text(): Promise<string> }>;

export interface Io {
  fetch: FetchText;
  readFile(path: string): string;
  writeFile(path: string, text: string): void;
  out(line: string): void;
  err(line: string): void;
}

const defaultIo: Io = {
  fetch: (url) => fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(30_000) }),
  readFile: (p) => readFileSync(p, 'utf8'),
  writeFile: (p, t) => writeFileSync(p, t),
  out: (l) => console.log(l),
  err: (l) => console.error(l),
};

const USAGE = 'usage: trusted-root [--embedded <path>] [--upstream <path|https-url>] [--report <file>]';

async function load(source: string, io: Io): Promise<string> {
  if (!/^https?:\/\//.test(source)) return io.readFile(source);
  if (!source.startsWith('https://')) throw new TrustedRootError(`${source}: refusing a plain-http source`);
  const res = await io.fetch(source);
  if (res.status !== 200) throw new TrustedRootError(`${source}: HTTP ${res.status}`);
  return res.text();
}

export async function main(argv: string[], io: Io = defaultIo): Promise<number> {
  let embedded = EMBEDDED_TRUSTED_ROOT;
  let upstream = UPSTREAM_TRUSTED_ROOT_URL;
  let report: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    const value = argv[i + 1];
    if ((flag === '--embedded' || flag === '--upstream' || flag === '--report') && value !== undefined) {
      if (flag === '--embedded') embedded = value;
      else if (flag === '--upstream') upstream = value;
      else report = value;
      i++;
    } else {
      io.err(USAGE);
      return 2;
    }
  }

  try {
    const [e, u] = await Promise.all([load(embedded, io), load(upstream, io)]);
    const comparison = compareTrustedRoots(e, u);
    const text = renderReport(comparison, { embedded: shown(embedded), upstream: shown(upstream) });
    if (report) io.writeFile(report, text);
    io.out(text.trimEnd());
    return comparison.status === 'current' ? 0 : 1;
  } catch (e) {
    io.err(`trusted-root: cannot compare: ${(e as Error).message}`);
    return 2;
  }
}

if (import.meta.main) process.exit(await main(process.argv.slice(2)));
