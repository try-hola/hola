#!/usr/bin/env bash
# Carry an existing Authentik database through each release line in turn (#862).
#
# Authentik does not support skipping a release line: every `major.minor` line
# between the one the database is on and the one the compose file pins must be
# run, in order, at its latest patch. From 2026.8 the migrate step itself refuses
# a skip. `scripts/install.sh` runs this script before `scripts/up.sh`, so an
# update whose compose pin moves several lines ahead walks the database forward
# one line at a time instead of jumping straight to the new pin.
#
# The steps come from ../authentik-upgrade-path.json (see the format notes in
# docs/OPERATIONS.md, "Upgrading Authentik"). Every decision is derived from the
# database, never from a marker file: the version in `authentik_version_history`
# says where the database is, so a re-run after a failed step resumes from there.
#
#   ./scripts/authentik-upgrade.sh          plan, preflight, back up, step
#   ./scripts/authentik-upgrade.sh --plan   print the plan only, change nothing
#
# Nothing to do (exit 0) when SSO is off, for a fresh database, and when the
# database is already on the pinned release line (a patch move, which `up.sh`
# does itself). Everything else fails closed with a message that names the
# backup, and leaves Authentik, its LDAP outpost and hola-server stopped once
# they have been stopped.
#
# `--plan` prints, on stdout, one KEY=VALUE per line:
#   AUTHENTIK_UPGRADE_STATE=skip|fresh|current|steps|unknown
#   AUTHENTIK_UPGRADE_FROM=<database version>     (when it was read)
#   AUTHENTIK_UPGRADE_TARGET=<pinned version>
#   AUTHENTIK_UPGRADE_STEP=<version>              (once per step, in order)
# and exits non-zero, with the reason on stderr, when the database cannot be
# upgraded by this release. `unknown` means the database container is not
# running, so the version could not be read without starting it.
#
# Each step runs the real server and worker service definitions with the step's
# image through a throwaway Compose override, plus whatever an older release
# needs that the definition (written for the pinned release) no longer carries;
# see step_service_extras.
#
# Tunables (environment): HOLA_AUTHENTIK_UPGRADE_STEP_TIMEOUT (seconds per step,
# default 1200), HOLA_AUTHENTIK_UPGRADE_DB_TIMEOUT (seconds to wait for the
# database, default 120), HOLA_AUTHENTIK_UPGRADE_POLL_INTERVAL (seconds, default
# 5), HOLA_AUTHENTIK_UPGRADE_IMAGE_SPACE_MB (free space needed for one image,
# default 1536), HOLA_AUTHENTIK_UPGRADE_MIN_FREE_MB (extra margin, default 512)
# and HOLA_AUTHENTIK_BACKUP_DIR (default <stack>/backups).
set -euo pipefail

SCRIPT_DIR=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" &> /dev/null && pwd)
# shellcheck source=_common.sh source-path=SCRIPTDIR
source "$SCRIPT_DIR/_common.sh"

MODE=run
case "${1:-}" in
  "") ;;
  --plan) MODE=plan ;;
  -h|--help) awk 'NR > 1 && /^#/ { sub(/^# ?/, ""); print; next } NR > 1 { exit }' "$SCRIPT_DIR/${BASH_SOURCE[0]##*/}"; exit 0 ;;
  *) echo "[authentik-upgrade] unknown argument: $1 (expected --plan or nothing)" >&2; exit 2 ;;
esac

PATH_FILE="$ROOT_DIR/authentik-upgrade-path.json"
BACKUP_ROOT="${HOLA_AUTHENTIK_BACKUP_DIR:-$ROOT_DIR/backups}"
STEP_TIMEOUT="${HOLA_AUTHENTIK_UPGRADE_STEP_TIMEOUT:-1200}"
DB_TIMEOUT="${HOLA_AUTHENTIK_UPGRADE_DB_TIMEOUT:-120}"
POLL="${HOLA_AUTHENTIK_UPGRADE_POLL_INTERVAL:-5}"
IMAGE_SPACE_MB="${HOLA_AUTHENTIK_UPGRADE_IMAGE_SPACE_MB:-1536}"
MIN_FREE_MB="${HOLA_AUTHENTIK_UPGRADE_MIN_FREE_MB:-512}"
for knob in STEP_TIMEOUT DB_TIMEOUT POLL IMAGE_SPACE_MB MIN_FREE_MB; do
  [[ "${!knob}" =~ ^[0-9]+$ ]] || { echo "[authentik-upgrade] $knob must be a whole number, got '${!knob}'" >&2; exit 2; }
done

PG=authentik-postgres
# Containers stopped for the whole run (by their fixed names, which also covers
# the LDAP outpost when its compose profile is not active yet). hola-server is
# stopped so the old provisioner cannot write to an intermediate Authentik.
CONTAINERS_TO_STOP=(authentik-ldap authentik-server authentik-worker hola-server)
# Log lines that mean a step can never finish, so waiting out the timeout is pointless.
FATAL_LOG='Major version skips are not allowed|DuplicateNameError|migration inconsistency|Migration error|Multi-tenancy has been removed'

log()  { echo "[authentik-upgrade] $*" >&2; }
mark() { echo "$1=$2"; }

# --- Failure reporting ----------------------------------------------------------
# PHASE says how far the run got, so the message on failure can say what state
# the host is in. STOPPED flips once the services are stopped; from then on a
# failure leaves them stopped on purpose (see docs/DISASTER_RECOVERY.md).
PHASE=plan
STOPPED=0
DB_VERSION=""
CURRENT_STEP=""
BACKUP_PATH=""
STEP_DIR=""

fail() {
  log "ERROR: $*"
  exit 1
}

on_exit() {
  local status=$?
  [[ -n "$STEP_DIR" ]] && rm -rf "$STEP_DIR"
  (( status == 0 )) && return 0
  [[ "$MODE" == run ]] || return 0
  [[ "$PHASE" == plan ]] && return 0
  local at
  at=$(read_db_version 2>/dev/null || true)
  log "ERROR: the Authentik upgrade stopped during: ${PHASE}${CURRENT_STEP:+ (step $CURRENT_STEP)}."
  log "ERROR: the Authentik database is at ${at:-${DB_VERSION:-an unknown version}}."
  if [[ -n "$BACKUP_PATH" ]]; then
    log "ERROR: backup taken before any change: $BACKUP_PATH"
  else
    log "ERROR: no backup was taken in this run; earlier ones are under $BACKUP_ROOT (pre-authentik-*)."
  fi
  if (( STOPPED )); then
    # A failed step leaves its containers behind, and `restart: unless-stopped`
    # would keep restarting an intermediate Authentik against the database. Stop
    # them so the message below is true; their logs stay readable.
    local c
    for c in authentik-server authentik-worker; do
      docker inspect "$c" > /dev/null 2>&1 || continue
      docker stop "$c" > /dev/null 2>&1 || log "ERROR: could not stop $c; stop it with 'docker stop $c'."
    done
    log "ERROR: Authentik, its LDAP outpost and hola-server are left stopped on purpose."
    log "ERROR: Fix the cause and re-run 'hola update' (or ./scripts/install.sh) to resume from ${at:-the current version},"
  else
    log "ERROR: Nothing was stopped; the running stack is unchanged. Fix the cause and re-run 'hola update',"
  fi
  log "ERROR: or roll back as described in docs/DISASTER_RECOVERY.md, \"Rolling back a failed Authentik upgrade\"."
}
trap on_exit EXIT

# --- Helpers --------------------------------------------------------------------
dc() {
  if [[ -f "$ENV_FILE" ]]; then
    docker compose --env-file "$ENV_FILE" "${COMPOSE_FILES[@]}" "$@"
  else
    docker compose "${COMPOSE_FILES[@]}" "$@"
  fi
}

# One SQL statement against the Authentik database over the container's local
# socket (no password on any command line). Unaligned, tuples only.
psql_q() {
  docker exec "$PG" psql -X -q -t -A -v ON_ERROR_STOP=1 -U authentik -d authentik -c "$1"
}

# The version of the newest row in authentik_version_history; empty for a fresh
# database (no table or no row, the same rule as upstream's own guard). Non-zero
# when the database cannot be queried.
read_db_version() {
  local exists
  exists=$(psql_q "SELECT to_regclass('public.authentik_version_history') IS NOT NULL") || return 1
  [[ "$exists" == t ]] || { echo ""; return 0; }
  psql_q 'SELECT version FROM authentik_version_history ORDER BY "timestamp" DESC LIMIT 1'
}

VERSION_RE='^([0-9]{4})\.([0-9]{1,2})\.([0-9]+)$'
# ver_cmp A B -> prints -1, 0 or 1 (both must match VERSION_RE or LINE form YYYY.M).
ver_key() {
  local a b c
  IFS=. read -r a b c <<< "$1"
  printf '%04d%03d%06d' "$((10#$a))" "$((10#$b))" "$((10#${c:-0}))"
}
ver_cmp() {
  local x y
  x=$(ver_key "$1"); y=$(ver_key "$2")
  if [[ "$x" < "$y" ]]; then echo -1; elif [[ "$x" > "$y" ]]; then echo 1; else echo 0; fi
}
line_of() { local a b; IFS=. read -r a b _ <<< "$1"; echo "$a.$b"; }

# --- The upgrade path -----------------------------------------------------------
# Each step sits on ONE line, in a fixed key order, so the file can be read
# without jq or python on the host. packages/server/src/__tests__/routing/
# authentik-upgrade-path.test.ts keeps the file in this form.
STEP_RE='^[[:space:]]*\{"line": "([0-9]{4}\.[0-9]{1,2})", "version": "([0-9]{4}\.[0-9]{1,2}\.[0-9]+)", "server": "(ghcr\.io/goauthentik/server:[A-Za-z0-9._-]+@sha256:[0-9a-f]{64})", "ldap": "(ghcr\.io/goauthentik/ldap:[A-Za-z0-9._-]+@sha256:[0-9a-f]{64})"\},?[[:space:]]*$'
P_LINES=(); P_VERSIONS=(); P_SERVERS=()
load_path() {
  [[ -f "$PATH_FILE" ]] || fail "$PATH_FILE is missing; the compose bundle is incomplete."
  grep -qE '^[[:space:]]*"format": 1,[[:space:]]*$' "$PATH_FILE" || fail "$PATH_FILE is not format 1."
  local l
  while IFS= read -r l || [[ -n "$l" ]]; do
    l=${l%$'\r'}
    [[ "$l" == *'"version"'* ]] || continue
    [[ "$l" =~ $STEP_RE ]] || fail "$PATH_FILE: malformed step line: $l"
    local line=${BASH_REMATCH[1]} version=${BASH_REMATCH[2]} server=${BASH_REMATCH[3]}
    [[ "$(line_of "$version")" == "$line" ]] || fail "$PATH_FILE: $version is not on line $line."
    if (( ${#P_LINES[@]} > 0 )) && [[ "$(ver_cmp "${P_LINES[-1]}" "$line")" != -1 ]]; then
      fail "$PATH_FILE: line $line does not come after ${P_LINES[-1]}."
    fi
    P_LINES+=("$line"); P_VERSIONS+=("$version"); P_SERVERS+=("$server")
  done < "$PATH_FILE"
  (( ${#P_LINES[@]} > 0 )) || fail "$PATH_FILE lists no steps."
}

# plan_from <db version> -> fills PLAN_IDX with indexes into the path, in order.
# An empty PLAN_IDX means nothing to step. Refuses (fail) what no step can fix.
PLAN_IDX=()
plan_from() {
  local v=$1 n=${#P_LINES[@]} i at=-1
  local target=${P_VERSIONS[n-1]} first=${P_LINES[0]}
  [[ "$v" =~ $VERSION_RE ]] || fail "the Authentik database reports version '$v', which this script does not understand."
  local line; line=$(line_of "$v")
  if [[ "$(ver_cmp "$v" "$target")" == 1 ]]; then
    fail "the Authentik database is at $v, newer than $target, which this Hola release runs. Authentik cannot be downgraded: install the Hola release that runs $line, or restore a backup taken before the upgrade (docs/DISASTER_RECOVERY.md)."
  fi
  for ((i = 0; i < n; i++)); do [[ "${P_LINES[i]}" == "$line" ]] && at=$i; done
  if (( at < 0 )); then
    if [[ "$(ver_cmp "$line" "$first")" == -1 ]]; then
      fail "the Authentik database is at $v, older than $first, the oldest release line this Hola release can upgrade from. Update to an earlier Hola release first."
    fi
    fail "the Authentik database is at $v, on release line $line, which is not on this release's upgrade path ($(IFS=' '; echo "${P_LINES[*]}"))."
  fi
  PLAN_IDX=()
  (( at == n - 1 )) && return 0    # already on the pinned line: up.sh does the patch move
  # The database's own line comes first, at its path patch, even when the database
  # already reports that version. Authentik writes the version row BEFORE it runs
  # the Django migrations (lifecycle/migrate.py runs the system migrations, which
  # include version_history_update, first), so a step that failed part-way reads as
  # finished. Starting that version again is a no-op on a database it finished and
  # completes one it did not. A database on a newer patch than the path's is left
  # as it is: starting an older patch would be a downgrade.
  [[ "$(ver_cmp "$v" "${P_VERSIONS[at]}")" != 1 ]] && PLAN_IDX+=("$at")
  for ((i = at + 1; i < n; i++)); do PLAN_IDX+=("$i"); done
}

# The same rule as install.sh, which decides whether this script runs at all: the
# FIRST HOLA_AUTH_MODE line of .env (env_file_get reads the last), quotes and
# spaces stripped, blank meaning authentik. With two lines in .env a different
# rule here would answer `none` while install.sh runs the authentik stack, and the
# stack would start on a database that was never stepped.
auth_mode() {
  local m
  m=$( { grep -E '^HOLA_AUTH_MODE=' "$ENV_FILE" 2>/dev/null || true; } | head -1 | cut -d= -f2- | tr -d "\"' " | xargs)
  echo "${m:-authentik}"
}

# Stop each named container that is running; one that does not exist is fine.
stop_containers() {
  local c
  for c in "$@"; do
    if [[ "$(docker inspect -f '{{.State.Running}}' "$c" 2>/dev/null || true)" == true ]]; then
      docker stop "$c" > /dev/null || return 1
    fi
  done
}

pg_running() {
  [[ "$(docker inspect -f '{{.State.Running}}' "$PG" 2>/dev/null || true)" == true ]]
}

# Wait until the database answers a query, then set DB_VERSION. pg_isready alone
# is not enough on a new volume: the image's entrypoint runs a temporary server on
# the local socket while it initialises (pg_isready says yes, the `authentik`
# database may not exist yet) and then restarts it, so a single query straight
# after pg_isready can fail on a fresh install. Retried until DB_TIMEOUT.
wait_for_db_version() {
  local deadline=$((SECONDS + DB_TIMEOUT)) v
  while :; do
    if docker exec "$PG" pg_isready -U authentik -d authentik -q >/dev/null 2>&1 && v=$(read_db_version 2>/dev/null); then
      DB_VERSION=$v
      return 0
    fi
    (( SECONDS < deadline )) || fail "the Authentik database did not answer within ${DB_TIMEOUT}s."
    sleep "$POLL"
  done
}

# crosses <line>: whether the plan moves the database from below <line> to it or past it.
crosses() {
  local from_line target_line
  from_line=$(line_of "$DB_VERSION"); target_line=${P_LINES[-1]}
  [[ "$(ver_cmp "$from_line" "$1")" == -1 && "$(ver_cmp "$target_line" "$1")" != -1 ]]
}

# --- Preflight ------------------------------------------------------------------
free_mb_of() { df -Pk "$1" 2>/dev/null | awk 'NR == 2 { print int($4 / 1024) }'; }
mount_of()   { df -Pk "$1" 2>/dev/null | awk 'NR == 2 { print $6 }'; }

preflight() {
  PHASE=preflight
  if crosses 2025.12; then
    local dup
    dup=$(psql_q "SELECT name || ' (' || count(*) || ')' FROM authentik_core_group GROUP BY name HAVING count(*) > 1 ORDER BY 1") \
      || fail "could not check the Authentik groups for duplicate names."
    if [[ -n "$dup" ]]; then
      log "ERROR: Authentik 2025.12 forbids two groups with the same name. Rename these in the Authentik admin UI:"
      while IFS= read -r g; do log "ERROR:   $g"; done <<< "$dup"
      fail "duplicate group names."
    fi
  fi
  if crosses 2026.11; then
    local tenants
    tenants=$(psql_q "SELECT nspname FROM pg_catalog.pg_namespace WHERE nspname LIKE 't\\_%' ORDER BY 1") \
      || fail "could not check the Authentik database for tenant schemas."
    [[ -z "$tenants" ]] || fail "the Authentik database has tenant schemas ($(echo "$tenants" | paste -sd, -)); Authentik 2026.11 removed multi-tenancy and refuses to migrate them."
  fi

  local db_bytes db_mb need_backup free_backup docker_root free_docker m_backup m_docker
  db_bytes=$(psql_q "SELECT pg_database_size('authentik')") || fail "could not read the Authentik database size."
  [[ "$db_bytes" =~ ^[0-9]+$ ]] || fail "unexpected database size '$db_bytes'."
  db_mb=$(( (db_bytes + 1048575) / 1048576 ))
  need_backup=$(( db_mb * 2 + MIN_FREE_MB ))
  (umask 077; mkdir -p "$BACKUP_ROOT") || fail "could not create $BACKUP_ROOT."
  free_backup=$(free_mb_of "$BACKUP_ROOT")
  docker_root=$(docker info -f '{{.DockerRootDir}}' 2>/dev/null || true)
  free_docker=""; m_docker=""
  if [[ -n "$docker_root" && -d "$docker_root" ]]; then
    free_docker=$(free_mb_of "$docker_root"); m_docker=$(mount_of "$docker_root")
  fi
  m_backup=$(mount_of "$BACKUP_ROOT")
  if [[ -z "$free_backup" ]]; then
    log "WARN: free space in $BACKUP_ROOT could not be measured; continuing."
  elif [[ -n "$m_docker" && "$m_docker" == "$m_backup" ]]; then
    (( free_backup >= need_backup + IMAGE_SPACE_MB )) \
      || fail "not enough disk space on $m_backup: ${free_backup} MB free, $((need_backup + IMAGE_SPACE_MB)) MB needed (backup of a ${db_mb} MB database plus one Authentik image). Free space (e.g. 'docker image prune') and retry."
  else
    (( free_backup >= need_backup )) \
      || fail "not enough disk space for the backup in $BACKUP_ROOT: ${free_backup} MB free, ${need_backup} MB needed. Free space and retry."
    if [[ -z "$free_docker" ]]; then
      log "WARN: free space for Docker images could not be measured; continuing."
    else
      (( free_docker >= IMAGE_SPACE_MB )) \
        || fail "not enough disk space for Docker images in $docker_root: ${free_docker} MB free, ${IMAGE_SPACE_MB} MB needed. Free space (e.g. 'docker image prune') and retry."
    fi
  fi

  local first=${P_SERVERS[${PLAN_IDX[0]}]}
  log "pulling $first"
  docker pull -q "$first" >/dev/null || fail "could not pull $first; check that the host can reach the registry."
}

# --- Backup (mandatory) ---------------------------------------------------------
backup() {
  PHASE=backup
  local ts dir img vol key
  ts=$(date -u +%Y%m%dT%H%M%SZ)
  umask 077
  mkdir -p "$BACKUP_ROOT" || fail "could not create $BACKUP_ROOT."
  # Never reuse a directory: a re-run within the same second must not overwrite
  # the backup of the run before it.
  local suffix=0
  dir="$BACKUP_ROOT/pre-authentik-${DB_VERSION}-${ts}"
  until mkdir "$dir" 2>/dev/null; do
    suffix=$((suffix + 1))
    (( suffix < 100 )) || fail "could not create a backup directory under $BACKUP_ROOT."
    dir="$BACKUP_ROOT/pre-authentik-${DB_VERSION}-${ts}.$suffix"
  done
  chmod 700 "$BACKUP_ROOT" 2>/dev/null || log "WARN: could not restrict $BACKUP_ROOT to owner-only (is it owned by another user?)"
  BACKUP_PATH=$dir

  log "backing up the Authentik database to $dir/authentik.dump"
  docker exec "$PG" pg_dump -Fc -U authentik -d authentik > "$dir/authentik.dump" \
    || fail "pg_dump of the Authentik database failed."
  [[ -s "$dir/authentik.dump" ]] || fail "pg_dump wrote an empty file."
  docker exec -i "$PG" pg_restore --list < "$dir/authentik.dump" > /dev/null \
    || fail "the database dump in $dir does not read back (pg_restore --list)."

  img=$(docker inspect -f '{{.Config.Image}}' "$PG") || fail "could not read the database container's image."
  for key in authentik-media authentik-templates authentik-certs; do
    vol="${COMPOSE_PROJECT_NAME}_${key}"
    docker volume inspect "$vol" > /dev/null 2>&1 || fail "volume $vol does not exist."
    log "archiving volume $vol"
    docker run --rm --network none -v "$vol:/v:ro" --entrypoint tar "$img" -czf - -C /v . > "$dir/$key.tar.gz" \
      || fail "archiving volume $vol failed."
    tar -tzf "$dir/$key.tar.gz" > /dev/null || fail "the archive of $vol does not read back."
  done
  {
    echo "database_version=$DB_VERSION"
    echo "target_version=${P_VERSIONS[-1]}"
    echo "created=$ts"
  } > "$dir/MANIFEST"
  chmod 600 "$dir"/* 2>/dev/null || true
  mark HOLA_AUTHENTIK_BACKUP_PATH "$dir"
}

# --- One step -------------------------------------------------------------------
container_state() {
  docker inspect -f '{{.State.Status}}|{{.RestartCount}}|{{if .State.Health}}{{.State.Health.Status}}{{end}}' "$1" 2>/dev/null || echo "missing|0|"
}

show_logs() {
  local c
  for c in authentik-server authentik-worker; do
    log "last log lines of $c:"
    docker logs --tail 60 "$c" 2>&1 | sed 's/^/    /' >&2 || true
  done
}

# step_service_extras <version>: Compose lines (indented for a service) that a
# step on <version> needs on top of the real service definition, which is written
# for the pinned release. Each entry undoes one change a later release made to
# the service, for a step on a release before it:
# - 2025.12 moved local file storage from /media to /data/media, and the Compose
#   file mounts authentik-media at /data/media. A release before 2025.12 reads
#   /media, so the same volume is mounted there too (Compose merges volumes by
#   target, so the /data/media mount stays; on those releases nothing reads it).
# Later additions need no undoing: releases before 2026.8 ignore
# AUTHENTIK_WEB__BASE_URL (2026.8 reads it and 2026.11 requires it, so every step
# from 2026.8 on gets it from the real definition), and a larger /dev/shm
# (shm_size, upstream's since 2026.2) changes nothing for an older release.
step_service_extras() {
  if [[ "$(ver_cmp "$(line_of "$1")" 2025.12)" == -1 ]]; then
    printf '    volumes:\n      - authentik-media:/media\n'
  fi
}

run_step() { # run_step <version> <server image>
  local version=$1 image=$2 extras
  CURRENT_STEP=$version
  extras=$(step_service_extras "$version")
  local override="$STEP_DIR/docker-compose.authentik-step.yml"
  {
    echo "services:"
    local svc
    for svc in authentik-server authentik-worker; do
      echo "  $svc:"
      echo "    image: $image"
      [[ -z "$extras" ]] || echo "$extras"
    done
  } > "$override"
  docker pull -q "$image" > /dev/null || fail "could not pull $image."
  log "starting Authentik $version (server and worker)"
  # --force-recreate: a re-run of a step whose containers already carry its image
  # would otherwise restart the old containers, whose earlier log lines (a fatal
  # error from the failed run) and restart count would fail the new attempt at once.
  dc -f "$override" up -d --no-deps --force-recreate authentik-server authentik-worker > /dev/null \
    || { show_logs; fail "could not start Authentik $version."; }

  local deadline=$((SECONDS + STEP_TIMEOUT)) c st status restarts health healthy now recent
  while :; do
    healthy=1
    for c in authentik-server authentik-worker; do
      st=$(container_state "$c")
      IFS='|' read -r status restarts health <<< "$st"
      if [[ "$status" == exited || "$status" == dead || "$status" == missing ]] || (( restarts > 0 )); then
        show_logs; fail "$c stopped while Authentik $version was migrating (state: $status, restarts: $restarts)."
      fi
      recent=$(docker logs --tail 200 "$c" 2>&1 || true)
      if grep -qE "$FATAL_LOG" <<< "$recent"; then
        show_logs; fail "Authentik $version reported an error it cannot recover from (see the log above)."
      fi
      [[ "$health" == healthy ]] || healthy=0
    done
    now=$(read_db_version) || now=""
    if [[ "$now" == "$version" ]] && (( healthy )); then break; fi
    if (( SECONDS >= deadline )); then
      show_logs; fail "Authentik $version did not finish within ${STEP_TIMEOUT}s (database at ${now:-unknown}, healthy=$healthy)."
    fi
    sleep "$POLL"
  done
  stop_containers authentik-server authentik-worker || fail "could not stop Authentik $version."
  log "step $version done"
}

# --- Main -----------------------------------------------------------------------
if [[ "$(auth_mode)" != authentik ]]; then
  if [[ "$MODE" == plan ]]; then mark AUTHENTIK_UPGRADE_STATE skip; fi
  log "HOLA_AUTH_MODE is not authentik; nothing to do."
  exit 0
fi

load_path
TARGET=${P_VERSIONS[-1]}

if [[ "$MODE" == plan ]]; then
  if ! pg_running || ! docker exec "$PG" pg_isready -U authentik -d authentik -q >/dev/null 2>&1; then
    mark AUTHENTIK_UPGRADE_STATE unknown; mark AUTHENTIK_UPGRADE_TARGET "$TARGET"
    log "the Authentik database is not running, so its version was not read."
    exit 0
  fi
else
  dc up -d "$PG" > /dev/null || fail "could not start the Authentik database."
fi

if [[ "$MODE" == plan ]]; then
  DB_VERSION=$(read_db_version) || fail "could not read the Authentik database version."
else
  wait_for_db_version
fi
if [[ -z "$DB_VERSION" ]]; then
  [[ "$MODE" == plan ]] && { mark AUTHENTIK_UPGRADE_STATE fresh; mark AUTHENTIK_UPGRADE_TARGET "$TARGET"; }
  log "the Authentik database is new; nothing to upgrade."
  exit 0
fi

plan_from "$DB_VERSION"
if (( ${#PLAN_IDX[@]} == 0 )); then
  if [[ "$MODE" == plan ]]; then
    mark AUTHENTIK_UPGRADE_STATE current; mark AUTHENTIK_UPGRADE_FROM "$DB_VERSION"; mark AUTHENTIK_UPGRADE_TARGET "$TARGET"
  fi
  log "the Authentik database ($DB_VERSION) is on the pinned release line ($TARGET); nothing to step."
  exit 0
fi

steps_text=""
for i in "${PLAN_IDX[@]}"; do steps_text+="${steps_text:+ -> }${P_VERSIONS[i]}"; done
if [[ "$MODE" == plan ]]; then
  mark AUTHENTIK_UPGRADE_STATE steps; mark AUTHENTIK_UPGRADE_FROM "$DB_VERSION"; mark AUTHENTIK_UPGRADE_TARGET "$TARGET"
  for i in "${PLAN_IDX[@]}"; do mark AUTHENTIK_UPGRADE_STEP "${P_VERSIONS[i]}"; done
  log "Authentik $DB_VERSION -> $TARGET in ${#PLAN_IDX[@]} step(s): $steps_text"
  exit 0
fi

log "Authentik $DB_VERSION -> $TARGET in ${#PLAN_IDX[@]} step(s): $steps_text"
log "Single sign-on is unavailable until the last step finishes."
preflight
backup

PHASE="stopping services"
log "stopping ${CONTAINERS_TO_STOP[*]}"
STOPPED=1
stop_containers "${CONTAINERS_TO_STOP[@]}" || fail "could not stop ${CONTAINERS_TO_STOP[*]}."

PHASE=stepping
STEP_DIR=$(mktemp -d "${TMPDIR:-/tmp}/hola-authentik-step.XXXXXX")
prev_image=""
n=0
for i in "${PLAN_IDX[@]}"; do
  n=$((n + 1))
  log "step $n/${#PLAN_IDX[@]}: Authentik ${P_VERSIONS[i]}"
  run_step "${P_VERSIONS[i]}" "${P_SERVERS[i]}"
  DB_VERSION=${P_VERSIONS[i]}
  # Bound disk use: an intermediate image is not needed once the next step ran.
  if [[ -n "$prev_image" ]]; then
    docker image rm "$prev_image" > /dev/null 2>&1 || log "WARN: could not remove $prev_image; remove it later with 'docker image rm'."
  fi
  prev_image=${P_SERVERS[i]}
done
CURRENT_STEP=""

PHASE=finishing
psql_q 'ANALYZE' > /dev/null || log "WARN: ANALYZE failed; Authentik works without it, but the first queries may be slower."
log "the Authentik database is at $TARGET. Backup: $BACKUP_PATH"
