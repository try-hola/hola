/**
 * Platform compatibility enforcement (spec 015, hola#417).
 *
 * A bundle version may declare `minHolaVersion`, the oldest Hola release it runs
 * on. The verdict itself is the pure `checkPlatformCompat` in `@hola/shared`;
 * this module adds the two server-side concerns:
 *
 * 1. **Which version is "running".** `getHolaVersion()` prefers `HOLA_VERSION`,
 *    which is the compose image TAG — and `_common.sh` defaults that to
 *    `latest` when no VERSION file exists. A tag is not a version: compared as
 *    one it reads as 0.0.0 and would refuse every floored bundle on an
 *    unpinned-but-current host. So for compatibility the tag is used only when
 *    it IS a version; otherwise the image's own `package.json` version (the
 *    build's real version); otherwise `unknown`, which refuses floored bundles
 *    (fail closed). `getHolaVersion()` itself is left alone — other callers
 *    display it.
 *
 * 2. **How a refusal is raised.** One typed `ValidationError` (400) whose
 *    `details.code` clients key on, raised by `assertPlatformCompat` at every
 *    enforcement point (draft preflight reports it as a check instead):
 *    `finalizeDraft`, `createFromDraft` and `promote`, each BEFORE any state is
 *    written. Start/stop/restart/rollback are deliberately not gated: no new
 *    release activates, and refusing would strand a running app after a host
 *    downgrade (FR-004).
 */

import { readFileSync } from 'fs';
import { join } from 'path';

import { checkPlatformCompat, isValidHolaVersion, type PlatformCompatResult } from '@hola/shared';

import { ValidationError } from '../../middleware/error-mapping';

/** `details.code` of a platform-compatibility refusal. */
export type PlatformCompatErrorCode = 'HOLA_VERSION_TOO_OLD' | 'MIN_HOLA_VERSION_MALFORMED' | 'HOLA_VERSION_UNKNOWN';

const ERROR_CODE: Record<Exclude<PlatformCompatResult, { ok: true }>['code'], PlatformCompatErrorCode> = {
  'hola-version-too-old': 'HOLA_VERSION_TOO_OLD',
  'min-hola-version-malformed': 'MIN_HOLA_VERSION_MALFORMED',
  'hola-version-unknown': 'HOLA_VERSION_UNKNOWN',
};

// The image's own package.json cannot change while the process runs, so it
// is read once (#649): `runningHolaVersion()` is called per catalog entry.
// The cache holds the outcome, a missing or unreadable file included.
let packageVersionCache: { value: string | undefined } | undefined;
let packageVersionReads = 0;

function packageVersion(): string | undefined {
  if (packageVersionCache) return packageVersionCache.value;
  packageVersionReads += 1;
  let value: string | undefined;
  try {
    const pkgPath = join(import.meta.dir, '../../../package.json');
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as { version?: unknown };
    value = typeof pkg.version === 'string' ? pkg.version : undefined;
  } catch {
    value = undefined;
  }
  packageVersionCache = { value };
  return value;
}

/** Test seam: how many times package.json has been read. */
export function packageVersionReadsForTests(): number {
  return packageVersionReads;
}

let override: string | undefined;

/** Test seam: pin the running version (pass `undefined` to restore resolution). */
export function setRunningHolaVersionForTests(version: string | undefined): void {
  override = version;
}

/**
 * The running Hola version for compatibility decisions: a valid `HOLA_VERSION`,
 * else a valid server `package.json` version, else `unknown`.
 */
export function runningHolaVersion(env: NodeJS.ProcessEnv = process.env): string {
  if (override !== undefined) return override;
  const fromEnv = env.HOLA_VERSION?.trim();
  if (fromEnv && isValidHolaVersion(fromEnv)) return fromEnv;
  const fromPkg = packageVersion();
  if (fromPkg && isValidHolaVersion(fromPkg)) return fromPkg;
  return 'unknown';
}

/** The running host's verdict for a declared floor (absent ⇒ compatible). */
export function platformCompatFor(minHolaVersion: string | undefined, running: string = runningHolaVersion()): PlatformCompatResult {
  return checkPlatformCompat(running, minHolaVersion);
}

/**
 * Refuse (throw) when the running host cannot honour a declared floor. The
 * error's `details` carry `{ code, required, running }` plus, when the caller
 * knows one, `newestCompatible` — the newest version of the app this host can
 * install instead.
 */
export function assertPlatformCompat(
  minHolaVersion: string | undefined,
  opts: { running?: string; appId?: string; version?: string; newestCompatible?: string } = {},
): void {
  const verdict = platformCompatFor(minHolaVersion, opts.running ?? runningHolaVersion());
  if (verdict.ok) return;
  const subject = opts.appId ? `'${opts.appId}'${opts.version ? ` ${opts.version}` : ''}: ` : '';
  const instead = opts.newestCompatible ? ` The newest version this host can install is ${opts.newestCompatible}.` : '';
  throw new ValidationError(`${subject}${verdict.message}${instead}`, {
    code: ERROR_CODE[verdict.code],
    required: verdict.required,
    running: verdict.running,
    ...(opts.newestCompatible ? { newestCompatible: opts.newestCompatible } : {}),
  });
}
