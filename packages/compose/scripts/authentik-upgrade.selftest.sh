#!/usr/bin/env bash
# `check && ok … || bad …` is the pattern every selftest here uses; ok() cannot fail.
# shellcheck disable=SC2015
# Self-test for scripts/authentik-upgrade.sh (#862): the plan is derived from the
# database version and the path file, nothing is stopped before the mandatory
# backup, each step waits for its version row, a failed step leaves the stack
# stopped and a re-run resumes from the database, and whatever no step can fix
# is refused before anything changes. Also checks that install.sh runs it before
# up.sh and does not start the stack when it fails. No Docker: `docker` is a
# stub driven by files in a state directory.
# Run: bash packages/compose/scripts/authentik-upgrade.selftest.sh   (exit 0 = pass)
set -euo pipefail
HERE=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
fails=0
ok()  { echo "  ok   $1"; }
bad() { echo "  FAIL $1"; fails=$((fails+1)); }

D1="sha256:$(printf '1%.0s' $(seq 64))"
D2="sha256:$(printf '2%.0s' $(seq 64))"
D3="sha256:$(printf '3%.0s' $(seq 64))"
L1="sha256:$(printf 'a%.0s' $(seq 64))"
# A three-line path, like the one the bump PR will ship (digests are placeholders).
THREE_STEPS="{
  \"format\": 1,
  \"steps\": [
    {\"line\": \"2025.10\", \"version\": \"2025.10.4\", \"server\": \"ghcr.io/goauthentik/server:2025.10.4@$D1\", \"ldap\": \"ghcr.io/goauthentik/ldap:2025.10.4@$L1\"},
    {\"line\": \"2025.12\", \"version\": \"2025.12.6\", \"server\": \"ghcr.io/goauthentik/server:2025.12.6@$D2\", \"ldap\": \"ghcr.io/goauthentik/ldap:2025.12.6@$L1\"},
    {\"line\": \"2026.2\", \"version\": \"2026.2.7\", \"server\": \"ghcr.io/goauthentik/server:2026.2.7@$D3\", \"ldap\": \"ghcr.io/goauthentik/ldap:2026.2.7@$L1\"}
  ]
}"

# --- The docker stub --------------------------------------------------------------
# State files in $S: db_version (absent = no version table; the migration sets it
# to the step's version), pg_running, state (server/worker "status|restarts|health"),
# override-<version>.yml (the Compose override each step was started with),
# and switches: fail_step / skip_log / no_migrate (a version), fail_after_row (a
# version: the step writes its version row and then fails, which is the order
# upstream's lifecycle/migrate.py runs them in), dump_fail, pull_fail, dup_groups
# (query output), psql_flaky (how many more queries fail, as while the image
# initialises a new volume). Every call is appended to $S/calls.
mkdir -p "$T/bin"
cat > "$T/bin/docker" <<'STUB'
#!/usr/bin/env bash
S=${STUB_STATE:?}
echo "$*" >> "$S/calls"
is() { [[ -f "$S/$1" && "$(cat "$S/$1")" == "$2" ]]; }
case "$1" in
  compose)
    shift; files=()
    while (( $# )); do
      case "$1" in --env-file) shift 2 ;; -f) files+=("$2"); shift 2 ;; *) break ;; esac
    done
    sub=$1; shift
    case "$sub" in
      version) exit 0 ;;
      up)
        if printf '%s\n' "$@" | grep -qx authentik-postgres; then echo true > "$S/pg_running"; echo "DB-UP" >> "$S/steps"; exit 0; fi
        override=""
        for f in "${files[@]}"; do [[ "$f" == *authentik-step.yml ]] && override=$f; done
        if [[ -n "$override" ]]; then
          img=$(awk '/image:/ { print $2; exit }' "$override")
          v=${img#*:}; v=${v%%@*}
          echo "$v" > "$S/running"
          echo "STEP $v" >> "$S/steps"
          cp "$override" "$S/override-$v.yml"
          if is fail_step "$v"; then echo "exited|1|" > "$S/state"; exit 0; fi
          if is fail_after_row "$v"; then echo "$v" > "$S/db_version"; echo "exited|1|" > "$S/state"; exit 0; fi
          echo "running|0|healthy" > "$S/state"
          is no_migrate "$v" || echo "$v" > "$S/db_version"
        else
          echo "STACK-UP $*" >> "$S/steps"
        fi
        exit 0 ;;
      *) exit 0 ;;
    esac ;;
  exec)
    shift; [[ "$1" == -i ]] && shift
    c=$1; shift
    case "$1" in
      pg_isready) is pg_running true ;;
      psql)
        if [[ -f "$S/psql_flaky" ]] && (( $(cat "$S/psql_flaky") > 0 )); then
          echo $(( $(cat "$S/psql_flaky") - 1 )) > "$S/psql_flaky"
          echo 'psql: error: FATAL:  database "authentik" does not exist' >&2; exit 2
        fi
        sql=${*: -1}
        case "$sql" in
          *to_regclass*) if [[ -f "$S/db_version" ]]; then echo t; else echo f; fi ;;
          *authentik_version_history*) [[ -f "$S/db_version" ]] && cat "$S/db_version"; exit 0 ;;
          *pg_database_size*) echo 1048576 ;;
          *authentik_core_group*) [[ -f "$S/dup_groups" ]] && cat "$S/dup_groups"; exit 0 ;;
          *) exit 0 ;;
        esac ;;
      pg_dump) [[ -f "$S/dump_fail" ]] && { echo "pg_dump: error: connection failed" >&2; exit 1; }; echo "PGDMP-fake-dump" ;;
      pg_restore) cat > /dev/null ;;
      cat) [[ "$c" == hola-server ]] && echo "ldap-token" ;;
    esac ;;
  inspect)
    if [[ "$2" != -f ]]; then # existence check: server/worker exist once a step created them
      case "$2" in authentik-server|authentik-worker) [[ -f "$S/state" ]]; exit ;; *) exit 0 ;; esac
    fi
    fmt=$3; name=$4
    case "$name" in
      authentik-postgres)
        if [[ "$fmt" == *Running* ]]; then cat "$S/pg_running" 2>/dev/null || echo false; else echo "docker.io/library/postgres:16-alpine"; fi ;;
      authentik-server|authentik-worker)
        st=$(cat "$S/state" 2>/dev/null || echo "missing|0|")
        if [[ "$fmt" == *Running* ]]; then [[ "$st" == running* ]] && echo true || echo false; else echo "$st"; fi ;;
      *) [[ "$fmt" == *Running* ]] && echo true ;;
    esac ;;
  logs)
    if [[ -f "$S/skip_log" && -f "$S/running" ]] && is skip_log "$(cat "$S/running")"; then
      echo "RuntimeError: Major version skips are not allowed."
    fi
    echo "a log line" ;;
  stop) shift; for c in "$@"; do echo "$c" >> "$S/stopped"; done; echo "stopped|0|" > "$S/state" ;;
  pull) [[ -f "$S/pull_fail" ]] && exit 1; exit 0 ;;
  run) mkdir -p "$S/vol"; echo data > "$S/vol/file"; tar -czf - -C "$S/vol" . ;;
  info) echo "$S" ;;
  *) exit 0 ;;
esac
STUB
chmod +x "$T/bin/docker"

n=0
# stack <path-file-content|-> <db version|-> [auth mode]: a fresh stack dir and state dir.
stack() {
  n=$((n + 1)); ST="$T/s$n"; S="$T/state$n"
  mkdir -p "$ST/scripts" "$S"
  cp "$HERE/_common.sh" "$HERE/authentik-upgrade.sh" "$HERE/install.sh" "$HERE/up.sh" "$ST/scripts/"
  if [[ "$1" == - ]]; then cp "$HERE/../authentik-upgrade-path.json" "$ST/"; else printf '%s\n' "$1" > "$ST/authentik-upgrade-path.json"; fi
  printf 'services: {}\n' > "$ST/docker-compose.yml"
  printf 'HOLA_AUTH_MODE=%s\nAUTHENTIK_LDAP_OUTPOST_TOKEN=ldap-token\n' "${3:-authentik}" > "$ST/.env"
  cp "$ST/.env" "$ST/.env.example"
  [[ "$2" == - ]] || echo "$2" > "$S/db_version"
  echo true > "$S/pg_running"
  : > "$S/calls"
}
# run_up [args...]: run the script against the current stack; stdout, stderr, status.
run_up() {
  set +e
  env -i PATH="$T/bin:$PATH" HOME="$T" TMPDIR="$T" STUB_STATE="$S" \
    HOLA_AUTHENTIK_UPGRADE_POLL_INTERVAL=0 HOLA_AUTHENTIK_UPGRADE_STEP_TIMEOUT="${STEP_TIMEOUT:-30}" \
    HOLA_AUTHENTIK_UPGRADE_DB_TIMEOUT=5 HOLA_AUTHENTIK_UPGRADE_IMAGE_SPACE_MB="${IMAGE_MB:-0}" \
    HOLA_AUTHENTIK_UPGRADE_MIN_FREE_MB=0 \
    bash "$ST/scripts/authentik-upgrade.sh" "$@" > "$S/out" 2> "$S/err"
  rc=$?
  set -e
}
called() { grep -qE "$1" "$S/calls"; }
backups() { find "$ST/backups" -mindepth 1 -maxdepth 1 -name 'pre-authentik-*' 2>/dev/null | wc -l | tr -d ' '; }

echo "plan"
stack - -
run_up --plan
[[ $rc == 0 ]] && grep -qx 'AUTHENTIK_UPGRADE_STATE=fresh' "$S/out" && ok "fresh database: plan says fresh" || bad "fresh plan: $(cat "$S/out" "$S/err")"
run_up
[[ $rc == 0 && "$(backups)" == 0 ]] && ! called '^stop|^pull' && ok "fresh database: nothing stepped, backed up or stopped" || bad "fresh run ($rc)"
# A new volume: pg_isready answers while the image's entrypoint still initialises
# it, and the first queries fail. The run waits for an answer instead of failing.
stack - -
echo false > "$S/pg_running"; echo 2 > "$S/psql_flaky"
run_up
[[ $rc == 0 && "$(cat "$S/psql_flaky")" == 0 ]] && ok "fresh database: queries that fail while it initialises are retried" || bad "initialising database ($rc): $(cat "$S/err")"

# The shipped path: every install made before 0.11 is on a 2025.10.x database.
SHIPPED_STEPS="2025.10.4 2025.12.6 2026.2.7 2026.5.10 2026.8.7 2026.11.1"
stack - 2025.10.2
run_up --plan
[[ $rc == 0 ]] && grep -qx 'AUTHENTIK_UPGRADE_STATE=steps' "$S/out" && grep -qx 'AUTHENTIK_UPGRADE_FROM=2025.10.2' "$S/out" \
  && grep -qx 'AUTHENTIK_UPGRADE_TARGET=2026.11.1' "$S/out" \
  && [[ "$(grep '^AUTHENTIK_UPGRADE_STEP=' "$S/out" | cut -d= -f2 | paste -sd' ' -)" == "$SHIPPED_STEPS" ]] \
  && ok "shipped path: a 2025.10.x database steps through every line to 2026.11.1" || bad "shipped path plan: $(cat "$S/out" "$S/err")"
run_up
[[ $rc == 0 && "$(cat "$S/db_version")" == 2026.11.1 && "$(grep '^STEP' "$S/steps" | cut -d' ' -f2 | paste -sd' ' -)" == "$SHIPPED_STEPS" ]] \
  && ok "shipped path: the run takes the database to 2026.11.1, one line at a time" || bad "shipped path run ($rc): $(cat "$S/steps" "$S/err")"
# The Compose file is written for 2026.11 (authentik-media at /data/media). A step
# on a release before 2025.12, which reads /media, gets the volume there too.
media_at() { grep -c -- '- authentik-media:/media$' "$S/override-$1.yml" 2>/dev/null || true; }
[[ "$(media_at 2025.10.4)" == 2 ]] && ok "a 2025.10 step mounts authentik-media at /media for the server and the worker" \
  || bad "2025.10 step override: $(cat "$S/override-2025.10.4.yml" 2>&1)"
extra=""
for v in 2025.12.6 2026.2.7 2026.5.10 2026.8.7 2026.11.1; do
  grep -q 'volumes:' "$S/override-$v.yml" 2>/dev/null && extra+="$v "
  [[ -f "$S/override-$v.yml" ]] || extra+="$v(missing) "
done
[[ -z "$extra" ]] && ok "steps from 2025.12 on use the Compose file's own mounts" || bad "extra mounts on: $extra"
[[ "$(grep -E '^  [a-z]' "$S/override-2025.10.4.yml" | paste -sd' ' -)" == "  authentik-server:   authentik-worker:" ]] \
  && ok "the step override names only the server and the worker" || bad "override services: $(cat "$S/override-2025.10.4.yml")"

stack - 2026.11.0
run_up --plan
[[ $rc == 0 ]] && grep -qx 'AUTHENTIK_UPGRADE_STATE=current' "$S/out" && grep -qx 'AUTHENTIK_UPGRADE_FROM=2026.11.0' "$S/out" \
  && grep -qx 'AUTHENTIK_UPGRADE_TARGET=2026.11.1' "$S/out" && ! grep -q STEP= "$S/out" \
  && ok "shipped path: a database on the pinned line has no steps" || bad "pinned-line plan: $(cat "$S/out" "$S/err")"
run_up
[[ $rc == 0 && "$(backups)" == 0 ]] && ! called '^stop|^pull|^exec authentik-postgres pg_dump' && ok "patch move: no backup, nothing stopped" || bad "patch run ($rc): $(cat "$S/err")"

stack - 2025.10.4 none
run_up --plan
[[ $rc == 0 ]] && grep -qx 'AUTHENTIK_UPGRADE_STATE=skip' "$S/out" && [[ ! -s "$S/calls" ]] && ok "HOLA_AUTH_MODE=none: skipped without touching docker" || bad "auth none"
# install.sh reads the FIRST HOLA_AUTH_MODE line; the script must agree with it.
stack - 2026.11.1
printf 'HOLA_AUTH_MODE=authentik\nHOLA_AUTH_MODE=none\n' > "$ST/.env"
run_up --plan
[[ $rc == 0 ]] && grep -qx 'AUTHENTIK_UPGRADE_STATE=current' "$S/out" && ok "two HOLA_AUTH_MODE lines: the first wins, as in install.sh" || bad "duplicate auth mode: $(cat "$S/out")"

stack - 2025.10.4
echo false > "$S/pg_running"
run_up --plan
[[ $rc == 0 ]] && grep -qx 'AUTHENTIK_UPGRADE_STATE=unknown' "$S/out" && ! called '^compose' && ok "--plan never starts the database" || bad "plan with the database stopped: $(cat "$S/out")"

echo "several steps"
stack "$THREE_STEPS" 2025.10.2
run_up --plan
[[ $rc == 0 && "$(grep '^AUTHENTIK_UPGRADE_STEP=' "$S/out" | cut -d= -f2 | paste -sd' ' -)" == "2025.10.4 2025.12.6 2026.2.7" ]] \
  && ok "plan: own line's latest patch, then each later line" || bad "three-step plan: $(cat "$S/out")"
[[ ! -s "$S/stopped" && "$(backups)" == 0 ]] && ok "--plan changes nothing" || bad "--plan changed something"
run_up
[[ $rc == 0 && "$(cat "$S/db_version")" == 2026.2.7 ]] && ok "stepped to the target" || bad "three-step run ($rc): $(cat "$S/err")"
[[ "$(grep '^STEP' "$S/steps" | paste -sd' ' -)" == "STEP 2025.10.4 STEP 2025.12.6 STEP 2026.2.7" ]] && ok "steps ran in order" || bad "order: $(cat "$S/steps")"
first_dump=$(grep -n 'pg_dump' "$S/calls" | head -1 | cut -d: -f1)
first_stop=$(grep -n '^stop' "$S/calls" | head -1 | cut -d: -f1)
[[ -n "$first_dump" && -n "$first_stop" ]] && (( first_dump < first_stop )) && ok "backup before anything is stopped" || bad "backup order"
grep -qx hola-server "$S/stopped" && grep -qx authentik-ldap "$S/stopped" && ok "hola-server and the LDAP outpost are stopped" || bad "stopped: $(cat "$S/stopped")"
b=$(find "$ST/backups" -mindepth 1 -maxdepth 1 -name 'pre-authentik-2025.10.2-*')
[[ -n "$b" && -s "$b/authentik.dump" && -s "$b/authentik-media.tar.gz" && -s "$b/authentik-templates.tar.gz" && -s "$b/authentik-certs.tar.gz" ]] \
  && ok "backup holds the dump and the three volume archives" || bad "backup contents: $(ls -la "$b" 2>&1)"
[[ "$(stat -c %a "$b")" == 700 && "$(stat -c %a "$b/authentik.dump")" == 600 && "$(stat -c %a "$ST/backups")" == 700 ]] && ok "backup is owner-only" || bad "backup modes"
grep -qx "HOLA_AUTHENTIK_BACKUP_PATH=$b" "$S/out" && ok "backup path printed behind its marker" || bad "marker: $(cat "$S/out")"
called "image rm ghcr.io/goauthentik/server:2025.12.6@$D2" && ! called "image rm ghcr.io/goauthentik/server:2026.2.7" && ok "intermediate images removed, the target kept" || bad "image removal"
[[ -z "$(find "$T" -maxdepth 1 -name 'hola-authentik-step.*')" ]] && ok "step override removed" || bad "override left behind"
! grep -q 'ldap-token' "$S/out" "$S/err" && ok "no secret from .env in the output" || bad "secret in output"

echo "resume after a failed step"
stack "$THREE_STEPS" 2025.10.4
echo 2025.12.6 > "$S/fail_step"
run_up
[[ $rc != 0 ]] && grep -q 'stopped during: stepping (step 2025.12.6)' "$S/err" && grep -q 'database is at 2025.10.4' "$S/err" \
  && grep -q 'backup taken before any change: .*/pre-authentik-2025.10.4-' "$S/err" && grep -q 'left stopped on purpose' "$S/err" \
  && ok "a failed step fails closed and names the version and the backup" || bad "failed step ($rc): $(cat "$S/err")"
called '^compose .* up -d --no-deps --force-recreate authentik-server authentik-worker' && ! grep -q '^STACK-UP' "$S/steps" 2>/dev/null && ok "nothing restarted after the failure" || bad "restart after failure"
grep -qx authentik-server "$S/stopped" && grep -qx authentik-worker "$S/stopped" && ok "the failed step's containers are stopped, not left restarting" || bad "failed step containers: $(cat "$S/stopped" 2>/dev/null)"
rm -f "$S/fail_step" "$S/steps"
run_up
[[ $rc == 0 && "$(grep '^STEP' "$S/steps" | paste -sd' ' -)" == "STEP 2025.10.4 STEP 2025.12.6 STEP 2026.2.7" && "$(cat "$S/db_version")" == 2026.2.7 ]] \
  && ok "a re-run resumes from the database version" || bad "resume ($rc): $(cat "$S/steps" "$S/err")"
[[ "$(backups)" == 2 ]] && ok "the re-run takes its own backup and keeps the first" || bad "backups after resume: $(backups)"

# Upstream writes the version row before the Django migrations, so a step that
# fails part-way leaves the database reporting that step's version. A re-run must
# start that step again, not skip to the next line.
stack "$THREE_STEPS" 2025.10.4
echo 2025.12.6 > "$S/fail_after_row"
run_up
[[ $rc != 0 && "$(cat "$S/db_version")" == 2025.12.6 ]] || bad "fail after the version row ($rc)"
rm -f "$S/fail_after_row" "$S/steps"
run_up
[[ $rc == 0 && "$(grep '^STEP' "$S/steps" | paste -sd' ' -)" == "STEP 2025.12.6 STEP 2026.2.7" ]] \
  && ok "a step that failed after writing its version row is run again" || bad "half-finished step ($rc): $(cat "$S/steps" "$S/err")"

stack "$THREE_STEPS" 2025.10.4
echo 2025.12.6 > "$S/skip_log"; echo 2025.12.6 > "$S/no_migrate"
STEP_TIMEOUT=600 run_up
[[ $rc != 0 ]] && grep -q 'cannot recover from' "$S/err" && ok "a fatal migrate log line fails at once" || bad "fatal log ($rc): $(cat "$S/err")"

stack "$THREE_STEPS" 2025.10.4
echo 2025.12.6 > "$S/no_migrate"
STEP_TIMEOUT=1 run_up
[[ $rc != 0 ]] && grep -q 'did not finish within 1s (database at 2025.10.4' "$S/err" && ok "a step without its version row times out" || bad "timeout ($rc): $(cat "$S/err")"

echo "refusals (nothing changes)"
nothing_changed() { [[ ! -s "$S/stopped" ]] && ! called 'up -d --no-deps'; }
stack "$THREE_STEPS" 2025.10.4
touch "$S/dump_fail"
run_up
[[ $rc != 0 ]] && grep -q 'pg_dump of the Authentik database failed' "$S/err" && grep -q 'Nothing was stopped' "$S/err" && nothing_changed \
  && ok "a failed backup aborts before anything is stopped" || bad "backup failure ($rc): $(cat "$S/err")"

stack "$THREE_STEPS" 2026.5.1
run_up --plan
[[ $rc != 0 ]] && grep -q 'newer than 2026.2.7' "$S/err" && ok "plan refuses a database newer than the path" || bad "newer plan ($rc)"
run_up
[[ $rc != 0 ]] && grep -q 'cannot be downgraded' "$S/err" && nothing_changed && [[ "$(backups)" == 0 ]] && ok "run refuses a database newer than the path" || bad "newer run ($rc): $(cat "$S/err")"
stack "$THREE_STEPS" 2026.2.9
run_up
[[ $rc != 0 ]] && grep -q 'newer than 2026.2.7' "$S/err" && nothing_changed && ok "a newer patch of the target line is refused too" || bad "newer patch ($rc)"

stack "$THREE_STEPS" 2025.8.3
run_up
[[ $rc != 0 ]] && grep -q 'older than 2025.10' "$S/err" && nothing_changed && ok "a database older than the path is refused" || bad "older ($rc): $(cat "$S/err")"

stack "$THREE_STEPS" 2025.11.1
run_up
[[ $rc != 0 ]] && grep -q 'not on this release' "$S/err" && nothing_changed && ok "a release line missing from the path is refused" || bad "off-path line ($rc)"

stack "$THREE_STEPS" 2025.10.4
printf 'admins (2)\nstaff (3)\n' > "$S/dup_groups"
run_up
[[ $rc != 0 ]] && grep -q 'admins (2)' "$S/err" && grep -q 'staff (3)' "$S/err" && nothing_changed && [[ "$(backups)" == 0 ]] \
  && ok "duplicate group names are listed and refused before 2025.12" || bad "duplicate groups ($rc): $(cat "$S/err")"

stack "$THREE_STEPS" 2025.10.4
IMAGE_MB=999999999 run_up
[[ $rc != 0 ]] && grep -q 'not enough disk space' "$S/err" && nothing_changed && ok "too little disk is refused" || bad "disk ($rc): $(cat "$S/err")"

stack "$THREE_STEPS" 2025.10.4
touch "$S/pull_fail"
run_up
[[ $rc != 0 ]] && grep -q 'could not pull' "$S/err" && nothing_changed && ok "an unreachable registry is refused before anything stops" || bad "pull ($rc)"

stack "$(printf '%s' "$THREE_STEPS" | sed "s/2025.10.4@$D1/2025.10.4/")" 2025.10.4
run_up --plan
[[ $rc != 0 ]] && grep -q 'malformed step line' "$S/err" && ok "a step without a digest is refused" || bad "malformed path ($rc)"
stack "$(printf '%s' "$THREE_STEPS" | sed 's/"line": "2025.12", "version": "2025.12.6"/"line": "2025.12", "version": "2026.12.6"/')" 2025.10.4
run_up --plan
[[ $rc != 0 ]] && grep -q 'is not on line 2025.12' "$S/err" && ok "a version off its line is refused" || bad "version/line mismatch ($rc)"

echo "install.sh"
# install_run: run install.sh with the stub; records the order of the upgrade and up.sh.
install_run() {
  set +e
  env -i PATH="$T/bin:$PATH" HOME="$T" TMPDIR="$T" STUB_STATE="$S" HOLA_BOOTSTRAP=1 \
    HOLA_AUTHENTIK_UPGRADE_POLL_INTERVAL=0 HOLA_AUTHENTIK_UPGRADE_DB_TIMEOUT=5 \
    HOLA_AUTHENTIK_UPGRADE_IMAGE_SPACE_MB=0 HOLA_AUTHENTIK_UPGRADE_MIN_FREE_MB=0 \
    bash "$ST/scripts/install.sh" > "$S/out" 2> "$S/err"
  rc=$?
  set -e
}
stack "$THREE_STEPS" 2025.10.4
install_run
[[ $rc == 0 ]] && [[ "$(grep -E '^(STEP|STACK-UP)' "$S/steps" | head -4 | paste -sd'|' -)" == "STEP 2025.10.4|STEP 2025.12.6|STEP 2026.2.7|STACK-UP -d" ]] \
  && ok "install.sh steps Authentik before up.sh starts the stack" || bad "install order ($rc): $(cat "$S/steps" 2>/dev/null; tail -5 "$S/err")"
stack "$THREE_STEPS" 2025.10.4
echo 2026.2.7 > "$S/fail_step"
install_run
[[ $rc != 0 ]] && ! grep -q '^STACK-UP' "$S/steps" && grep -q 'stack was not started on the new release' "$S/err" \
  && ok "install.sh stops when the upgrade fails" || bad "install after a failure ($rc): $(tail -5 "$S/err")"
stack - 2026.11.1
install_run
[[ $rc == 0 ]] && grep -q '^STACK-UP' "$S/steps" && ! grep -q '^STEP' "$S/steps" && [[ "$(backups)" == 0 ]] \
  && ok "install.sh with the shipped path on its pinned line: stack up, no backup" || bad "install no-op ($rc)"
stack - 2025.10.4
install_run
[[ $rc == 0 && "$(grep -E '^(STEP|STACK-UP)' "$S/steps" | head -7 | cut -d' ' -f1,2 | paste -sd'|' -)" == "STEP 2025.10.4|STEP 2025.12.6|STEP 2026.2.7|STEP 2026.5.10|STEP 2026.8.7|STEP 2026.11.1|STACK-UP -d" ]] \
  && [[ "$(backups)" == 1 ]] && ok "install.sh with the shipped path from 2025.10.4: backup, every step, then the stack" \
  || bad "install shipped path ($rc): $(cat "$S/steps" 2>/dev/null; tail -5 "$S/err")"

if (( fails > 0 )); then echo "$fails failure(s)"; exit 1; fi
echo "all authentik-upgrade checks passed"
