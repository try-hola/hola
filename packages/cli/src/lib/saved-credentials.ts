// Saved CLI credentials (spec 016, FR-015, #620).
//
// `hola bootstrap` / `hola credentials` save `hola-<host>.env` (HOLA_API_URL +
// HOLA_TOKEN) — under the CLI config directory now, in the working directory
// before this change. Nothing used to read them, and the connection hint only
// said "set HOLA_API_URL". Now:
//   - with neither variable set in the environment and EXACTLY ONE saved file,
//     the CLI uses it (silently: scripted output stays clean; `hola doctor`
//     reports which source is in use) — if it is in the config directory, or
//     is a private file of this user (see `mayAutoLoad`);
//   - with none or several, nothing is guessed, and the connection hint names
//     the files and how to select one.
// The token is only ever placed in `process.env`; it is never printed.

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface SavedCredentialsProfile {
  /** Absolute path of the saved file. */
  path: string;
  /** Host slug from the file name (`hola-<slug>.env`). */
  host: string;
  /** The API URL it holds, when readable. Never the token. */
  apiUrl?: string;
}

const FILE_RE = /^hola-(.+)\.env$/;

/** `${XDG_CONFIG_HOME:-~/.config}/hola` — where new credentials files are written. */
export function credentialsDir(env: NodeJS.ProcessEnv = process.env): string {
  const base = env.XDG_CONFIG_HOME?.trim() || path.join(env.HOME?.trim() || os.homedir(), '.config');
  return path.join(base, 'hola');
}

/** Parse the two keys we use from an `export KEY=VALUE` file. */
export function parseCredentialsFile(text: string): { HOLA_API_URL?: string; HOLA_TOKEN?: string } {
  const out: { HOLA_API_URL?: string; HOLA_TOKEN?: string } = {};
  for (const raw of text.split('\n')) {
    const m = /^\s*(?:export\s+)?(HOLA_API_URL|HOLA_TOKEN)=(.*)$/.exec(raw);
    if (!m) continue;
    let v = m[2].trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    out[m[1] as 'HOLA_API_URL' | 'HOLA_TOKEN'] = v;
  }
  return out;
}

/**
 * Saved credentials files, from the config directory first and then the
 * current directory (legacy location). De-duplicated by resolved path.
 */
export function discoverSavedCredentials(opts: { dirs?: string[]; env?: NodeJS.ProcessEnv } = {}): SavedCredentialsProfile[] {
  const dirs = opts.dirs ?? [credentialsDir(opts.env), process.cwd()];
  const seen = new Set<string>();
  const found: SavedCredentialsProfile[] = [];
  for (const dir of dirs) {
    let names: string[];
    try {
      if (!existsSync(dir)) continue;
      names = readdirSync(dir);
    } catch {
      continue;
    }
    for (const name of names.sort()) {
      const m = FILE_RE.exec(name);
      if (!m) continue;
      const full = path.resolve(dir, name);
      if (seen.has(full)) continue;
      try {
        if (!statSync(full).isFile()) continue;
        const parsed = parseCredentialsFile(readFileSync(full, 'utf8'));
        if (!parsed.HOLA_API_URL && !parsed.HOLA_TOKEN) continue;
        seen.add(full);
        found.push({ path: full, host: m[1], apiUrl: parsed.HOLA_API_URL });
      } catch {
        // unreadable: not a usable profile
      }
    }
  }
  return found;
}

export type CredentialSource =
  | { kind: 'environment' }
  | { kind: 'saved-file'; path: string; worldReadable: boolean }
  | { kind: 'none'; candidates: SavedCredentialsProfile[] };

let activeSource: CredentialSource | undefined;

/** Which credentials this process is using (for `hola doctor`). */
export function credentialSource(): CredentialSource {
  return activeSource ?? { kind: 'environment' };
}

/**
 * Whether a saved file may be used without the operator naming it. A file in
 * the CLI config directory may. A file found anywhere else — the legacy
 * current-directory location — only when this user owns it and nobody else can
 * read or write it, which is how hola wrote them (0600): otherwise running
 * `hola` inside a directory someone else prepared (a cloned repository, an
 * unpacked archive) would silently point the CLI at their server. Such a file
 * is still listed by the connection hint, to be chosen with `source`.
 */
export function mayAutoLoad(file: string, configDir: string): boolean {
  if (path.dirname(path.resolve(file)) === path.resolve(configDir)) return true;
  try {
    const st = statSync(file);
    const uid = typeof process.getuid === 'function' ? process.getuid() : undefined;
    if (uid === undefined || st.uid !== uid) return false;
    return (st.mode & 0o077) === 0;
  } catch {
    return false;
  }
}

/**
 * If neither `HOLA_API_URL` nor `HOLA_TOKEN` is set and exactly one saved file
 * exists, load it into `env`. Returns the source in use either way.
 */
export function loadSavedCredentialsIntoEnv(
  opts: { env?: NodeJS.ProcessEnv; dirs?: string[] } = {},
): CredentialSource {
  const env = opts.env ?? process.env;
  if (env.HOLA_API_URL?.trim() || env.HOLA_TOKEN?.trim()) {
    activeSource = { kind: 'environment' };
    return activeSource;
  }
  const candidates = discoverSavedCredentials({ dirs: opts.dirs, env });
  if (candidates.length !== 1 || !mayAutoLoad(candidates[0].path, credentialsDir(env))) {
    activeSource = { kind: 'none', candidates };
    return activeSource;
  }
  const only = candidates[0];
  const parsed = parseCredentialsFile(readFileSync(only.path, 'utf8'));
  if (parsed.HOLA_API_URL) env.HOLA_API_URL = parsed.HOLA_API_URL;
  if (parsed.HOLA_TOKEN) env.HOLA_TOKEN = parsed.HOLA_TOKEN;
  let worldReadable = false;
  try {
    worldReadable = (statSync(only.path).mode & 0o044) !== 0;
  } catch {
    // ignore
  }
  activeSource = { kind: 'saved-file', path: only.path, worldReadable };
  return activeSource;
}

/**
 * The hint printed when the API cannot be reached. Names the saved files (never
 * their contents) and how to select one, or how to create one.
 */
export function connectionHint(opts: { env?: NodeJS.ProcessEnv; dirs?: string[] } = {}): string {
  const env = opts.env ?? process.env;
  const url = env.HOLA_API_URL?.trim() || 'http://localhost:3001';
  const lines = [`Hint: could not reach the Hola API at ${url}.`];
  const source = activeSource;
  if (source?.kind === 'saved-file') {
    lines.push(`  Using saved credentials from ${source.path}. If the host moved, re-run: hola credentials --host <user@host>`);
    return lines.join('\n');
  }
  const candidates = discoverSavedCredentials({ dirs: opts.dirs, env });
  if (candidates.length > 0 && !env.HOLA_API_URL?.trim()) {
    lines.push('  Saved credentials found — select one with:');
    for (const c of candidates) lines.push(`    source ${c.path}${c.apiUrl ? `   # ${c.apiUrl}` : ''}`);
  } else {
    lines.push('  Set HOLA_API_URL and HOLA_TOKEN, or fetch them with: hola credentials --host <user@host>');
  }
  return lines.join('\n');
}

/** Reset module state (tests). */
export function resetCredentialSourceForTests(): void {
  activeSource = undefined;
}
