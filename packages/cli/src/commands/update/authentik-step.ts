// Authentik release-line stepping, as `hola update` sees it (#862).
//
// The work happens on the host, in the bundle's `scripts/authentik-upgrade.sh`, which
// `install.sh` runs before `up.sh`. Everything it decides comes from the Authentik
// database and the bundle's `authentik-upgrade-path.json`, so the CLI does not carry a
// copy of the path: after the new bundle is extracted it asks the script for the plan
// (`--plan`, which changes nothing), shows it, and asks for confirmation on a terminal.
//
// Because the plan is read from the NEW bundle, the outgoing bundle's files are saved
// first (`saveOutgoingBundleCmd`). That archive is the rollback material for the
// compose file, VERSION and IMAGES, and it lets a declined or refused plan put the
// previous bundle back before anything was restarted.

import { shq } from '../../lib/shell-quote';

export const BUNDLE_BACKUP_MARKER = 'HOLA_BUNDLE_BACKUP_PATH=';
export const AUTHENTIK_BACKUP_MARKER = 'HOLA_AUTHENTIK_BACKUP_PATH=';

export type AuthentikPlanState = 'skip' | 'fresh' | 'current' | 'steps' | 'unknown' | 'absent';

export interface AuthentikPlan {
  state: AuthentikPlanState;
  /** The database's version, when it was read. */
  from: string | null;
  /** The version this release pins, when the bundle names one. */
  target: string | null;
  /** The versions the database is stepped through, in order (the last is the target). */
  steps: string[];
}

const STATES: readonly AuthentikPlanState[] = ['skip', 'fresh', 'current', 'steps', 'unknown', 'absent'];

/**
 * Remote command that prints the plan. A bundle without the script (an older bundle
 * given with --tarball-url) has nothing to step and reports `absent`.
 */
export function authentikPlanCmd(dir: string): string {
  return (
    `cd ${shq(dir)} && if [ -x scripts/authentik-upgrade.sh ]; then ./scripts/authentik-upgrade.sh --plan; ` +
    `else echo AUTHENTIK_UPGRADE_STATE=absent; fi`
  );
}

/** Parse the script's `--plan` output; null when it carries no recognisable state. */
export function parseAuthentikPlan(stdout: string): AuthentikPlan | null {
  let state: AuthentikPlanState | null = null;
  let from: string | null = null;
  let target: string | null = null;
  const steps: string[] = [];
  for (const raw of stdout.split('\n')) {
    const line = raw.trim();
    const eq = line.indexOf('=');
    if (eq < 0) continue;
    const key = line.slice(0, eq);
    const value = line.slice(eq + 1).trim();
    if (key === 'AUTHENTIK_UPGRADE_STATE' && (STATES as readonly string[]).includes(value)) {
      state = value as AuthentikPlanState;
    } else if (key === 'AUTHENTIK_UPGRADE_FROM') from = value || null;
    else if (key === 'AUTHENTIK_UPGRADE_TARGET') target = value || null;
    else if (key === 'AUTHENTIK_UPGRADE_STEP' && value) steps.push(value);
  }
  if (!state) return null;
  if (state === 'steps' && steps.length === 0) return null;
  return { state, from, target, steps };
}

/** Whether running install.sh may step the database, so the operator is asked first. */
export function planNeedsConfirmation(plan: AuthentikPlan): boolean {
  return plan.state === 'steps' || plan.state === 'unknown';
}

/** Human description of a plan that steps (or may step) the database. */
export function describePlan(plan: AuthentikPlan): string[] {
  if (plan.state === 'unknown') {
    return [
      `The Authentik database is not running, so its version could not be read.`,
      `install.sh reads it and, if it is on an older release line, steps it to ${plan.target ?? 'the pinned version'}:`,
      `single sign-on is unavailable while it runs, and the Authentik database and volumes are backed up first.`,
    ];
  }
  const n = plan.steps.length;
  return [
    `Authentik ${plan.from} → ${plan.target} in ${n} step${n === 1 ? '' : 's'}: ${plan.steps.join(' → ')}.`,
    `Single sign-on is unavailable until the last step finishes (usually 2–5 minutes per step).`,
    `The Authentik database and its volumes are backed up first, also with --no-backup; hola-server,`,
    `Authentik and its LDAP outpost are stopped while it runs.`,
  ];
}

/** Lines the host script printed as errors, without their prefix. */
export function authentikErrors(output: string): string[] {
  return output
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.startsWith('[authentik-upgrade] ERROR:'))
    .map((l) => l.slice('[authentik-upgrade] ERROR:'.length).trim());
}

/** The last value printed behind `marker`, or null. */
export function lastMarker(stdout: string, marker: string): string | null {
  let value: string | null = null;
  for (const line of stdout.split('\n')) {
    const t = line.trim();
    if (t.startsWith(marker)) value = t.slice(marker.length).trim() || null;
  }
  return value;
}

/** The files a compose bundle ships (everything else in the install dir is the operator's). */
const BUNDLE_FILES = [
  'docker-compose.yml',
  'docker-compose.build.yml',
  'docker-compose.dev.yml',
  'docker-compose.dns01.yml',
  'VERSION',
  'IMAGES',
  '.env.example',
  'authentik-upgrade-path.json',
  'scripts',
];

/**
 * Remote command that archives the outgoing bundle's files (compose files, VERSION,
 * IMAGES, scripts) to `<dir>/backups/pre-update-<from>-<ts>-compose.tar.gz`, owner-only,
 * and prints the path behind BUNDLE_BACKUP_MARKER. It holds no secrets (no `.env`), but
 * it is the rollback material for the platform's compose definition, so it is taken on
 * every update, `--no-backup` included. POSIX sh: the host's login shell runs it.
 */
export function saveOutgoingBundleCmd(dir: string, fromVersion: string | null): string {
  const safeFrom = (fromVersion ?? 'unknown').replace(/[^A-Za-z0-9._-]/g, '_');
  return [
    'set -e',
    'umask 077',
    `cd ${shq(dir)}`,
    'mkdir -p backups',
    'ts=$(date -u +%Y%m%dT%H%M%SZ)',
    `archive="$PWD/backups/pre-update-${safeFrom}-$ts-compose.tar.gz"`,
    'set --',
    `for f in ${BUNDLE_FILES.join(' ')}; do if [ -e "$f" ]; then set -- "$@" "$f"; fi; done`,
    'if [ "$#" -eq 0 ]; then echo "no compose bundle files found" >&2; exit 1; fi',
    'tar czf "$archive" "$@"',
    'chmod 600 "$archive"',
    `echo "${BUNDLE_BACKUP_MARKER}$archive"`,
  ].join('; ');
}

/**
 * Remote command that puts the saved outgoing bundle back over the install dir.
 * Extracting alone would leave behind the top-level bundle files the new release
 * added (its `authentik-upgrade-path.json`, an `IMAGES` or Compose overlay the old
 * release did not ship), so those are removed first. Only names in BUNDLE_FILES,
 * and only when the archive reads back; `scripts/` is left as extracted.
 */
export function restoreOutgoingBundleCmd(dir: string, archive: string): string {
  const topLevelFiles = BUNDLE_FILES.filter((f) => f !== 'scripts');
  return [
    'set -e',
    `own=--no-same-owner`,
    `tar "$own" --version >/dev/null 2>&1 || own=-o`,
    `list=$(tar tzf ${shq(archive)})`,
    `cd ${shq(dir)}`,
    `for f in ${topLevelFiles.join(' ')}; do ` +
      `if [ -f "$f" ] && ! printf '%s\n' "$list" | grep -qx -e "$f" -e "./$f"; then rm -f "$f"; fi; done`,
    `tar xzf ${shq(archive)} "$own" -C ${shq(dir)}`,
  ].join('; ');
}
