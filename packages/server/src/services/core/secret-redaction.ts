/**
 * Redaction of an app's known secret values from text shown to principals that
 * may not read secrets (spec 012, US4).
 *
 * F03 stopped the Configuration tab handing a read-only user every app's
 * database password; the same values still reached that user verbatim through
 * the log routes whenever an app (or Compose, or a lifecycle step) echoed them.
 * The logs are the app's own output, so redaction is by VALUE: every secret
 * Hola itself knows for the deployment is replaced wherever it appears.
 *
 * Known secrets are what Hola wrote into the app's runtime configuration under a
 * secret-looking key (app env marked secret, OIDC client secrets, contract
 * tokens, LDAP bind passwords) — read from the materialized runtime files, so a
 * value is covered whatever path injected it. Values shorter than
 * `MIN_SECRET_LENGTH` are skipped: redacting `true` or a port number would
 * shred every line and protect nothing.
 */

import { parse } from 'yaml';

import type { StorageService } from './storage';

export const REDACTED = '[REDACTED]';
export const MIN_SECRET_LENGTH = 8;

const SECRET_KEY = /password|passwd|secret|token|key|credential|private|auth/i;

/** Whether an env key names a secret (the same reading the compose parser uses for `isSecret`, plus `passwd`). */
export function isSecretKey(key: string): boolean {
  return SECRET_KEY.test(key);
}

/** Replace every occurrence of every known secret (longest first, so a secret containing another is redacted whole). */
export function redactKnownSecrets(text: string, secrets: readonly string[]): string {
  if (!text) return text;
  let out = text;
  for (const s of [...new Set(secrets)].filter((v) => v.length >= MIN_SECRET_LENGTH).sort((a, b) => b.length - a.length)) {
    if (out.includes(s)) out = out.split(s).join(REDACTED);
  }
  return out;
}

function envEntries(env: unknown): Array<[string, string]> {
  if (Array.isArray(env)) {
    return env
      .filter((e): e is string => typeof e === 'string' && e.includes('='))
      .map((e) => [e.slice(0, e.indexOf('=')), e.slice(e.indexOf('=') + 1)]);
  }
  if (env && typeof env === 'object') {
    return Object.entries(env as Record<string, unknown>)
      .filter(([, v]) => typeof v === 'string' || typeof v === 'number')
      .map(([k, v]) => [k, String(v)]);
  }
  return [];
}

/** Secret values under secret-looking keys in a materialized compose (every service). */
export function secretsFromCompose(composeYaml: string): string[] {
  let doc: { services?: Record<string, { environment?: unknown }> };
  try {
    doc = (parse(composeYaml) ?? {}) as typeof doc;
  } catch {
    return [];
  }
  const out: string[] = [];
  for (const svc of Object.values(doc.services ?? {})) {
    for (const [k, v] of envEntries(svc?.environment)) if (isSecretKey(k) && v) out.push(v);
  }
  return out;
}

/** Secret values under secret-looking keys in a dotenv file. */
export function secretsFromDotenv(text: string): string[] {
  const out: string[] = [];
  for (const line of text.split('\n')) {
    const m = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!m || !isSecretKey(m[1])) continue;
    let v = m[2].trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    if (v) out.push(v);
  }
  return out;
}

/**
 * Every secret value Hola knows for one deployment: its runtime compose, its
 * runtime `.env`, and the app-env values marked secret (`extra`). Missing files
 * contribute nothing; this never throws.
 */
export async function knownSecretValues(storage: StorageService, deploymentId: string, extra: readonly string[] = []): Promise<string[]> {
  const read = async (rel: string) => {
    try {
      return (await storage.fileExists(rel)) ? await storage.readFileAsString(rel) : '';
    } catch {
      return '';
    }
  };
  const base = `deployments/${deploymentId}/runtime`;
  return [
    ...secretsFromCompose(await read(`${base}/docker-compose.yml`)),
    ...secretsFromDotenv(await read(`${base}/.env`)),
    ...extra.filter(Boolean),
  ];
}
