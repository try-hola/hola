import type { AppProfileConfig } from '@hola/shared';
import { PROFILE_TOKEN_PREFIX } from '@hola/shared/compose-validate';

/**
 * Narrow-shape coercion for the bundle manifest's optional `profiles` block
 * (#162), mirroring `coerceManifestUpgrade` / `coerceManifestAuth`: unknown or
 * malformed entries are dropped rather than trusted, so a hand-edited manifest
 * can't smuggle arbitrary shapes into the deploy lifecycle.
 *
 * Each entry needs a valid compose profile `key` (the activation token);
 * `label` (falling back to the key), `description` and `default` are optional.
 * An entry with any other field, or with an optional field of the wrong shape,
 * is dropped whole, as the apps schema rejects it (hola#703). `key` is validated against
 * Compose's profile-name grammar so it can be threaded into `COMPOSE_PROFILES`
 * safely. Duplicate keys collapse to the first occurrence. Returns `undefined`
 * when nothing valid is present (the app then has no optional profiles).
 *
 * Two DIFFERENT keys that map to the same `HOLA_PROFILE_<KEY>` variable (#702,
 * e.g. `gpu.cuda` and `gpu-cuda`) are refused with a {@link ManifestProfilesError}
 * rather than dropped: whichever one won, the bundle's `${HOLA_PROFILE_GPU_CUDA}`
 * would answer for the other profile too, so the manifest is ambiguous and only
 * its author can fix it.
 */

// Compose profile names: start alphanumeric, then alphanumerics, `_`, `.`, `-`.
// The apps schema carries this pattern verbatim (`manifest-contract.ts`, hola#703).
export const PROFILE_KEY_RE = /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/;

/** A manifest whose `profiles` block cannot be used as written. */
export class ManifestProfilesError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ManifestProfilesError';
  }
}

/**
 * The Compose environment variable that says whether profile `key` is selected
 * (#702): `HOLA_PROFILE_` + the key uppercased, every character outside
 * `[A-Z0-9]` replaced by `_` (`ollama` → `HOLA_PROFILE_OLLAMA`,
 * `gpu-cuda.v2` → `HOLA_PROFILE_GPU_CUDA_V2`). A bundle reads it as
 * `${HOLA_PROFILE_OLLAMA:-false}`.
 */
export function profileEnvName(key: string): string {
  return `${PROFILE_TOKEN_PREFIX}${key.toUpperCase().replace(/[^A-Z0-9]/g, '_')}`;
}

/**
 * `HOLA_PROFILE_<KEY>` for EVERY declared profile: `"true"` when selected,
 * `"false"` otherwise. A selected key the manifest no longer declares (a newer
 * release dropped it) still reads `"true"`, so the variable never disagrees
 * with `COMPOSE_PROFILES`.
 */
export function profileEnvironment(declared: readonly string[], selected: readonly string[]): Record<string, string> {
  const on = new Set(selected);
  const env: Record<string, string> = {};
  for (const key of declared) env[profileEnvName(key)] = on.has(key) ? 'true' : 'false';
  for (const key of selected) env[profileEnvName(key)] = 'true';
  return env;
}

function asString(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim().length > 0 ? v.trim() : undefined;
}

const PROFILE_FIELDS = new Set(['key', 'label', 'description', 'default']);

/** Every field is one the apps schema declares, and each optional one present has the schema's shape. */
function hasOnlyValidFields(rec: Record<string, unknown>): boolean {
  if (!Object.keys(rec).every((k) => PROFILE_FIELDS.has(k))) return false;
  for (const text of ['label', 'description'] as const) {
    if (Object.hasOwn(rec, text) && asString(rec[text]) === undefined) return false;
  }
  return !Object.hasOwn(rec, 'default') || typeof rec.default === 'boolean';
}

export function coerceManifestProfiles(value: unknown): AppProfileConfig[] | undefined {
  if (!Array.isArray(value)) return undefined;

  const out: AppProfileConfig[] = [];
  const seen = new Set<string>();
  const envOwner = new Map<string, string>();
  for (const raw of value) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const rec = raw as Record<string, unknown>;

    const key = asString(rec.key);
    if (!key || !PROFILE_KEY_RE.test(key) || seen.has(key)) continue;
    // An entry carrying a field the apps schema rejects (an unknown key, a blank or non-string
    // label/description, a non-boolean default) is dropped whole, as the schema rejects it whole
    // (hola#703), rather than kept with the bad field discarded.
    if (!hasOnlyValidFields(rec)) continue;

    const envName = profileEnvName(key);
    const owner = envOwner.get(envName);
    if (owner !== undefined) {
      throw new ManifestProfilesError(
        `Manifest profiles '${owner}' and '${key}' both map to the variable ${envName}; rename one of them.`,
      );
    }

    // A label is what the wizard shows; fall back to the key so a terse manifest
    // still renders something sensible rather than a blank checkbox.
    const label = asString(rec.label) ?? key;
    const description = asString(rec.description);

    seen.add(key);
    envOwner.set(envName, key);
    out.push({
      key,
      label,
      ...(description ? { description } : {}),
      ...(rec.default === true ? { default: true } : {}),
    });
  }

  return out.length ? out : undefined;
}
