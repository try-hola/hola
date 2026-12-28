#!/usr/bin/env bash
# bin/lib/app-test.sh — the deterministic PER-APP test, as sourceable functions.
#
# This is the single source of truth for "install one catalog app against an
# already-bootstrapped Hola server, verify it comes up, optionally exercise its
# lifecycle, then uninstall it." The catalog sweep (bin/vm-catalog-test) and the release
# qualification (bin/vm-qualify) source this so they run the EXACT same per-app checks —
# the catalog sweep is just this test in a loop over the catalog. (bin/vm-e2e-suite has
# its own step functions and does not source this file.)
#
# It is auth-mode-agnostic: the front-door check accepts the healthy response of
# any mode — 200 (auth.mode:none / native-oidc apps serve directly) OR a 30x/401
# redirect to Authentik (forward-auth apps are gated at the Traefik edge). The hard
# "came up correctly" gate is the deployment converging to `running` with its
# container(s) actually running on the host; the HTTP front door adds ingress
# confidence on top.
#
# SOURCE it (do not execute). The caller MUST set these globals first:
#   ROOT_DIR        repo root (from bin/_common.sh)
#   BIN_DIR         repo bin/ (from bin/_common.sh)
#   VMID            target VM id (for host-side docker/ssh assertions)
#   DASHBOARD_URL   https://apps.<base>            (server API + dashboard front door)
#   API_KEY         the server admin API key       (HOLA_TOKEN for the CLI)
#   DOMAIN_BASE     <base> e.g. 192.168.1.15.sslip.io
# Optional tunables (seconds unless noted):
#   INSTALL_TIMEOUT(600) ACTION_TIMEOUT(240) HTTP_TIMEOUT(180) READY_TIMEOUT(180)
#   INSTALL_ATTEMPTS(3)  INSTALL_BACKOFF(20)
# Logging helpers log()/warn()/err() come from bin/_common.sh (already sourced).

# Guard against double-sourcing.
[[ -n "${__APP_TEST_SH_LOADED:-}" ]] && return 0
__APP_TEST_SH_LOADED=1

# Trusted TLS (spec 009): the TLS flags below come from tt_curl_tls / tt_node_tls_env,
# which return today's `-k` / NODE_TLS_REJECT_UNAUTHORIZED=0 unless a test CA exists.
# shellcheck source=/dev/null
source "$(dirname "${BASH_SOURCE[0]}")/trusted-tls.sh"

# --- per-app timeouts (overridable via env) ---------------------------------
: "${INSTALL_TIMEOUT:=600}"
: "${ACTION_TIMEOUT:=240}"
: "${HTTP_TIMEOUT:=180}"
: "${READY_TIMEOUT:=180}"
: "${INSTALL_ATTEMPTS:=3}"
: "${INSTALL_BACKOFF:=20}"

# Result of the most recent at_install: the deployment id and the app URL the
# server reports. Read by the other at_* steps and by callers for summaries.
AT_DEPLOY_ID=""
AT_APP_URL=""
# Extra `hola install` flags for the next at_install (e.g. --grant backup@1). Empty by default.
AT_INSTALL_EXTRA=()

# --- low-level helpers ------------------------------------------------------
# Run the working-tree CLI against the VM's server, trusting the test CA (or, with no
# CA, the self-signed-TLS bypass) and the deterministic admin token. Stdout is the
# command's stdout.
at_cli() {
  env "$(tt_node_tls_env)" HOLA_NO_UPDATE_NOTICE=1 \
    HOLA_API_URL="$DASHBOARD_URL" HOLA_TOKEN="$API_KEY" \
    bun --cwd "$ROOT_DIR/packages/cli" src/index.ts "$@"
}

# Run a command on the VM over SSH (quietly). Returns the command's exit code.
at_ssh() { "$BIN_DIR/vm-ssh" --vmid "$VMID" -- "$@" 2>/dev/null; }

# shellcheck disable=SC2046  # tt_curl_tls is deliberately word-split (`--cacert <path>` / `-k`)
at_http_code() { curl $(tt_curl_tls) -s -o /dev/null -w '%{http_code}' --max-time 10 "$1" 2>/dev/null || echo 000; }

# at_wait_http <url> <code-regex> <timeout> — poll until the front door answers
# with an acceptable code, or time out. Logs the final code either way.
at_wait_http() {
  local url=$1 want=$2 timeout=$3 code deadline; deadline=$(( $(date +%s) + timeout ))
  while :; do
    code=$(at_http_code "$url")
    if [[ "$code" =~ $want ]]; then log "    $url -> HTTP $code"; return 0; fi
    if [[ $(date +%s) -ge $deadline ]]; then err "    $url -> HTTP $code (timeout after ${timeout}s)"; return 1; fi
    sleep 5
  done
}

# The set of HTTP codes that mean "the ingress route is live and the app answered"
# regardless of auth mode: 200/201 (served directly), 30x (forward-auth redirect to
# Authentik, or app's own redirect), 401/403 (gated but routed). 000/5xx = not up.
AT_HEALTHY_HTTP='^(200|201|30[0-9]|401|403)$'

# Status of a deployment id from the server's deployments list ("" if absent).
at_deploy_status() {
  at_cli deployments --json 2>/dev/null \
    | jq -r --arg id "$1" '.items[]? | select(.id == $id) | .status // empty' 2>/dev/null || true
}

# Capture server + per-app diagnostics for a failed step (best-effort).
at_capture_diag() {
  local logdir=$1 tag=$2
  at_cli logs "${AT_DEPLOY_ID:-}" > "$logdir/deploy-logs-$tag.txt" 2>/dev/null || true
  at_ssh 'cd /opt/hola && docker compose logs --since 5m --no-color server' \
    > "$logdir/server-logs-$tag.txt" 2>/dev/null || true
  # The app's own containers (compose project is hola-<deploymentId>).
  [[ -n "${AT_DEPLOY_ID:-}" ]] && at_ssh "docker ps -a --filter 'name=hola-${AT_DEPLOY_ID}' --format '{{.Names}}\t{{.Status}}'" \
    > "$logdir/app-containers-$tag.txt" 2>/dev/null || true
}

# --- the deterministic per-app steps ----------------------------------------
# Each writes detailed output under <logdir> and returns 0 (pass) / non-zero (fail).
# They are deliberately terse on stdout (one or two log lines) — the detail lives
# in the files so a sweep over many apps stays scannable.

# Run `hola install <app> [--set …] --json`, stdout = the JSON result, stderr →
# $errf. Split out as its own function so the harness self-test can override it.
_at_install_exec() {
  local app=$1 errf=$2; shift 2   # remaining args are the --set pairs
  timeout "$INSTALL_TIMEOUT" \
    env "$(tt_node_tls_env)" HOLA_NO_UPDATE_NOTICE=1 \
      HOLA_API_URL="$DASHBOARD_URL" HOLA_TOKEN="$API_KEY" \
      bun --cwd "$ROOT_DIR/packages/cli" src/index.ts install "$app" "${AT_INSTALL_EXTRA[@]}" "$@" --json 2>"$errf"
}

# at_install <app> <logdir> — install the app, retrying the first deploy on the
# known docker-spawn ENOENT race. Sets AT_DEPLOY_ID + AT_APP_URL on success.
# Return codes: 0 = installed, 1 = real failure, 2 = needs manual (non-secret)
# config so the sweep should SKIP it (sets AT_SKIP_REASON).
AT_SKIP_REASON=""
# Set when the install failed for a reason no retry can change (a consent refusal): the
# server's own message, for the caller's reason.
AT_INSTALL_ERROR=""
at_install() {
  local app=$1 logdir=$2
  AT_DEPLOY_ID=""; AT_APP_URL=""; AT_SKIP_REASON=""; AT_INSTALL_ERROR=""
  # `--set KEY=VALUE` args we accumulate to satisfy required SECRET env vars the
  # app's manifest demands (generated tokens — safe for secrets; we never invent
  # values for non-secret required config, which would need real meaning).
  local -a set_args=()
  local attempt=0 cfg_tries=0 logn=0 rc out status backoff="$INSTALL_BACKOFF"
  # Budget: INSTALL_ATTEMPTS race-retries PLUS up to 5 config-fills (each fill is a
  # separate immediate retry, not a race-retry, so a multi-secret app converges).
  while (( attempt < INSTALL_ATTEMPTS )); do
    attempt=$(( attempt + 1 ))
    # `logn` is a monotonic per-exec counter so config-fill retries (which reuse the
    # `attempt` number) don't clobber the previous exec's install-N.err/.json.
    logn=$(( logn + 1 ))
    local errf="$logdir/install-$logn.err"
    # errexit-safe capture: NEVER toggle global `set -e` here — this is a sourced
    # library and a leaked errexit state would abort the caller's loop.
    if out=$(_at_install_exec "$app" "$errf" "${set_args[@]}"); then rc=0; else rc=$?; fi
    echo "$out" > "$logdir/install-$logn.json"
    status=$(echo "$out" | jq -r '.status // empty' 2>/dev/null || true)
    AT_DEPLOY_ID=$(echo "$out" | jq -r '.deploymentId // empty' 2>/dev/null || true)
    log "    install try $logn (attempt $attempt/$INSTALL_ATTEMPTS): exit=$rc status=${status:-<none>} deployment=${AT_DEPLOY_ID:-<none>} set=${#set_args[@]}"
    if [[ "$rc" == 0 && "$status" == "completed" ]]; then
      AT_APP_URL=$(at_cli deployments --json 2>/dev/null | jq -r --arg id "$AT_DEPLOY_ID" \
        '.items[]? | select(.id == $id) | .url // empty' || true)
      [[ -z "$AT_APP_URL" ]] && AT_APP_URL="https://${app}.${DOMAIN_BASE}"
      return 0
    fi

    # Auto-fill any required SECRET env vars the validator named, then retry without
    # consuming a race-retry (so a 3-secret app doesn't exhaust the budget).
    local newsecret=0 var
    while IFS= read -r var; do
      [[ -z "$var" ]] && continue
      # already supplying this one? (set_args holds "--set" and "VAR=val" elements)
      if ! printf '%s\0' "${set_args[@]}" 2>/dev/null | grep -qz "^${var}="; then
        set_args+=(--set "${var}=$(openssl rand -hex 24 2>/dev/null || echo deadbeefcafe$RANDOM)")
        newsecret=1
      fi
    done < <(grep -iE "secret environment variable '[^']+' is required but empty" "$errf" 2>/dev/null \
             | sed -E "s/.*'([^']+)'.*/\1/")
    if (( newsecret )) && (( cfg_tries < 5 )); then
      cfg_tries=$(( cfg_tries + 1 )); attempt=$(( attempt - 1 ))   # this was a config fill, not a race-retry
      log "    supplied generated secret(s); retrying install (config fill $cfg_tries)"
      [[ -n "$AT_DEPLOY_ID" ]] && at_cli uninstall "$AT_DEPLOY_ID" --yes >/dev/null 2>&1 || true
      AT_DEPLOY_ID=""
      continue
    fi

    # Non-secret required var → we won't fabricate config; mark for SKIP.
    local needcfg; needcfg=$(grep -iE "environment variable '[^']+' is required but empty" "$errf" 2>/dev/null \
             | grep -vi "secret environment variable" | sed -E "s/.*'([^']+)'.*/\1/" | paste -sd, - || true)
    if [[ -n "$needcfg" ]]; then
      AT_SKIP_REASON="requires manual config: $needcfg"
      warn "    $app needs non-secret config ($needcfg) — skipping (not a failure)"
      [[ -n "$AT_DEPLOY_ID" ]] && at_cli uninstall "$AT_DEPLOY_ID" --yes >/dev/null 2>&1 || true
      AT_DEPLOY_ID=""
      return 2
    fi

    # A consent refusal (a privileged contract or an elevated container permission the app
    # declares and this install did not consent to) is decided from the request alone: the
    # same flags get the same answer, so retrying it only burns the backoff. Fail fast with
    # the server's message. The refusal may be on stderr or in the JSON error body.
    # `--json` puts the error on stdout ({"error":{"code","message"}}); read that first.
    local refusal ecode emsg
    ecode=$(jq -r '.error.code // empty' <<<"$out" 2>/dev/null || true)
    emsg=$(jq -r '.error.message // empty' <<<"$out" 2>/dev/null || true)
    refusal=""
    if [[ "$ecode" == GRANT_CONSENT_REQUIRED || "$ecode" == ELEVATED_CONSENT_REQUIRED ]]; then
      refusal="$ecode: ${emsg:-consent required}"
    else
      refusal=$( { cat "$errf" 2>/dev/null; printf '%s\n' "$out"; } \
        | grep -m1 -E 'GRANT_CONSENT_REQUIRED|ELEVATED_CONSENT_REQUIRED|requires consent for (privileged access|elevated container permissions)' || true)
    fi
    if [[ -n "$refusal" ]]; then
      AT_INSTALL_ERROR=$(sed -E 's/^[[:space:]]*(error:[[:space:]]*)?//' <<<"$refusal" | head -c 400)
      err "    install refused for missing consent (not retried): $AT_INSTALL_ERROR"
      [[ -n "$AT_DEPLOY_ID" ]] && at_cli uninstall "$AT_DEPLOY_ID" --yes >/dev/null 2>&1 || true
      AT_DEPLOY_ID=""
      return 1
    fi

    at_capture_diag "$logdir" "install-$logn"
    # A failed attempt may have left a record — remove it so a retry starts clean.
    [[ -n "$AT_DEPLOY_ID" ]] && at_cli uninstall "$AT_DEPLOY_ID" --yes >/dev/null 2>&1 || true
    AT_DEPLOY_ID=""
    if (( attempt < INSTALL_ATTEMPTS )); then
      warn "    install failed — settling ${backoff}s then retrying (known first-deploy ENOENT race)."
      sleep "$backoff"; backoff=$(( backoff * 2 ))
    fi
  done
  err "    install did not complete after $attempt attempt(s) (see $logdir/install-*.err, server-logs-*.txt)"
  return 1
}

# at_verify_up <app> <logdir> — assert the app actually came up: deployment status
# is `running`, its container(s) are running on the host, and the front door answers
# with a healthy code for its auth mode.
at_verify_up() {
  local app=$1 logdir=$2 ok=1
  # 1) Deployment converged to running.
  local st; st=$(at_deploy_status "$AT_DEPLOY_ID")
  if [[ "$st" == "running" ]]; then log "    deployment $AT_DEPLOY_ID: running"; else err "    deployment $AT_DEPLOY_ID: ${st:-<missing>} (expected running)"; ok=0; fi
  # 2) Host containers for this deployment are healthy. "Healthy" = Up/running, or
  # Exited(0) for legitimate one-shot init/migration containers. BAD = Restarting,
  # Dead, Created (stuck), Exited with a non-zero code, or an (unhealthy) healthcheck.
  local ps; ps=$(at_ssh "docker ps -a --filter 'name=hola-${AT_DEPLOY_ID}' --format '{{.Names}}\t{{.Status}}'" || true)
  echo "$ps" > "$logdir/containers.txt"
  local bad; bad=$(grep -iE 'Restarting|Dead|^[^[:space:]]+[[:space:]]+Created|Exited \([1-9]|\(unhealthy\)' <<<"$ps" || true)
  if [[ -z "${ps//[[:space:]]/}" ]]; then
    err "    no host containers found for hola-${AT_DEPLOY_ID}"; ok=0
  elif [[ -n "$bad" ]]; then
    err "    unhealthy container(s):"; while read -r l; do [[ -n "$l" ]] && err "      $l"; done <<<"$bad"; ok=0
  else
    log "    containers healthy: $(grep -c . <<<"$ps")"
  fi
  # 3) Front door answers (mode-agnostic healthy set).
  log "    app URL: $AT_APP_URL"
  at_wait_http "$AT_APP_URL" "$AT_HEALTHY_HTTP" "$HTTP_TIMEOUT" || ok=0
  if [[ "$ok" != 1 ]]; then at_capture_diag "$logdir" "verify"; return 1; fi
  return 0
}

# at_restart <app> <logdir> — exercise the restart lifecycle (the #267 path for
# forward-auth apps): restart, assert it returns to running and stays reachable.
at_restart() {
  local app=$1 logdir=$2 rc=0
  # errexit-safe (no global `set -e` toggle in a sourced library).
  at_cli restart "$AT_DEPLOY_ID" --json > "$logdir/restart.json" 2>"$logdir/restart.err" || rc=$?
  # `hola restart --json` prints a human line before the JSON, so slice from `{`.
  local jstatus dstatus
  jstatus=$(sed -n '/^{/,$p' "$logdir/restart.json" | jq -r '.status // empty' 2>/dev/null || true)
  dstatus=$(at_deploy_status "$AT_DEPLOY_ID")
  log "    restart: exit=$rc job-status=${jstatus:-<none>} deployment-status=${dstatus:-<none>}"
  if [[ "$rc" != 0 || "$jstatus" != "completed" || "$dstatus" != "running" ]]; then
    at_capture_diag "$logdir" "restart"
    err "    restart did not return the deployment to running"
    return 1
  fi
  at_wait_http "$AT_APP_URL" "$AT_HEALTHY_HTTP" "$HTTP_TIMEOUT"
}

# at_stop <app> <logdir> — stop the deployment and assert it left `running`.
at_stop() {
  local app=$1 logdir=$2 rc=0
  at_cli stop "$AT_DEPLOY_ID" > "$logdir/stop.log" 2>&1 || rc=$?
  [[ "$rc" == 0 ]] || { err "    stop command failed (exit $rc)"; return 1; }
  local st; st=$(at_deploy_status "$AT_DEPLOY_ID")
  log "    post-stop status: ${st:-<missing>}"
  [[ "$st" != "running" ]]
}

# at_collect_failure_logs <logdir> <tag> — keep the platform's side of a failed step: the
# last AT_FAILURE_LOG_SINCE (default 15m) of the server, Traefik and the dashboard's nginx (the
# /api/ hop between them) as <logdir>/<tag>-{server,traefik,web}.log, plus the deployment's
# containers. Best-effort: a log that cannot be read is an empty file, never a second failure.
# Named *.log so vm-qualify's scrubber redacts known secrets in them like every other kept log.
# Sets AT_FAILURE_LOGS to the files written (space-separated).
AT_FAILURE_LOGS=""
at_collect_failure_logs() {
  local logdir=$1 tag=$2 since=${AT_FAILURE_LOG_SINCE:-15m} svc
  AT_FAILURE_LOGS=""
  for svc in server traefik web; do
    at_ssh "cd /opt/hola && docker compose logs --since $since --timestamps --no-color $svc" > "$logdir/$tag-$svc.log" 2>/dev/null || true
    AT_FAILURE_LOGS+="${AT_FAILURE_LOGS:+ }$logdir/$tag-$svc.log"
  done
  [[ -z "${AT_DEPLOY_ID:-}" ]] || at_ssh "docker ps -a --filter 'label=sh.hola.deployment=${AT_DEPLOY_ID}' --format '{{.Names}}\t{{.Status}}'" \
    > "$logdir/$tag-containers.log" 2>/dev/null || true
}

# The CLI's own error text from a captured run: every line but its progress prose, ANSI-free,
# joined with " / " and capped, so a reason quotes what the CLI said rather than a guess.
at_cli_error_text() {
  sed -E 's/\x1b\[[0-9;]*[A-Za-z]//g' "$1" 2>/dev/null \
    | grep -vE '^[[:space:]]*$|^(Force-)?[Uu]ninstall(ing|ed) ' | awk '{ printf "%s%s", (n++ ? " / " : ""), $0 }' | head -c 400 || true
}

# at_uninstall <app> <logdir> — uninstall and assert the user-facing outcome: the CLI succeeds
# and the app's containers are gone from the host. A lingering `error` tombstone record is
# only a warning (a known, separate server ordering quirk), not a failure.
# A failing CLI is reported in its OWN words (AT_UNINSTALL_ERROR) and the containers are still
# checked (AT_UNINSTALL_LEFTOVER), so a failure says both what the CLI said and what the host
# shows; either failure keeps the server/Traefik/web logs (AT_FAILURE_LOGS).
# AT_UNINSTALL_SENT says whether the CLI got as far as sending the DELETE (its "Uninstalling"
# line): `hola uninstall` reads the deployment first, and both reads answer "Deployment not
# found" when the record is gone.
AT_UNINSTALL_ERROR=""; AT_UNINSTALL_LEFTOVER=""; AT_UNINSTALL_SENT=0
at_uninstall() {
  local app=$1 logdir=$2 rc=0 failed=0
  AT_UNINSTALL_ERROR=""; AT_UNINSTALL_LEFTOVER=""; AT_UNINSTALL_SENT=0; AT_FAILURE_LOGS=""
  at_cli uninstall "$AT_DEPLOY_ID" --yes > "$logdir/uninstall.log" 2>&1 || rc=$?
  grep -qE "^(Force-)?[Uu]ninstalling ${AT_DEPLOY_ID}" "$logdir/uninstall.log" 2>/dev/null && AT_UNINSTALL_SENT=1
  if [[ "$rc" != 0 ]]; then
    AT_UNINSTALL_ERROR=$(at_cli_error_text "$logdir/uninstall.log")
    AT_UNINSTALL_ERROR="hola uninstall exited $rc: ${AT_UNINSTALL_ERROR:-no output}"
    err "    $AT_UNINSTALL_ERROR"
    failed=1
  fi
  # hola#811: a DELETE answered 404 that the CLI confirmed with a second read is a success
  # (exit 0); the containers are still checked below exactly as for any other uninstall.
  grep -q "already removed (the server had already completed it)" "$logdir/uninstall.log" 2>/dev/null &&
    warn "    note: the CLI found $AT_DEPLOY_ID already removed when its DELETE was answered 404 (hola#811)"
  # `compose down` of a multi-container stack can lag the API response, so poll for
  # the containers to actually disappear rather than asserting immediately (avoids a
  # false "still present" on a slow teardown).
  local deadline; deadline=$(( $(date +%s) + ${UNINSTALL_TIMEOUT:-45} ))
  while at_ssh "docker ps -a --format '{{.Names}}' | grep -q 'hola-${AT_DEPLOY_ID}'"; do
    if [[ $(date +%s) -ge $deadline ]]; then
      at_ssh "docker ps -a --filter 'name=hola-${AT_DEPLOY_ID}' --format '{{.Names}}\t{{.Status}}'" > "$logdir/uninstall-leftover.txt" 2>/dev/null || true
      AT_UNINSTALL_LEFTOVER=$(cut -f1 "$logdir/uninstall-leftover.txt" 2>/dev/null | tr -d '\r' | grep . | paste -sd' ' - || true)
      AT_UNINSTALL_LEFTOVER=${AT_UNINSTALL_LEFTOVER:-"(the listing could not be read)"}
      err "    container(s) for $AT_DEPLOY_ID still present ${UNINSTALL_TIMEOUT:-45}s after uninstall: $AT_UNINSTALL_LEFTOVER"
      failed=1; break
    fi
    sleep 3
  done
  if (( failed )); then
    at_collect_failure_logs "$logdir" uninstall
    err "    kept: $AT_FAILURE_LOGS"
    return 1
  fi
  log "    host containers for $AT_DEPLOY_ID removed"
  local st; st=$(at_deploy_status "$AT_DEPLOY_ID")
  [[ -n "$st" && "$st" != "absent" ]] && warn "    note: a tombstone record lingers in '$st' state"
  return 0
}

# at_uninstall_reason [root] — one line for a report: the CLI's error, what the host shows, and
# where the platform logs went (paths relative to [root] when given). Call after at_uninstall.
at_uninstall_reason() {
  local root=${1:-} r="" files="" f
  if [[ -n "$AT_UNINSTALL_ERROR" ]]; then
    r="$AT_UNINSTALL_ERROR ($( ((AT_UNINSTALL_SENT)) && echo "after the DELETE was sent" || echo "before any DELETE: the deployment read failed"))"
    if [[ -n "$AT_UNINSTALL_LEFTOVER" ]]; then r+="; containers left behind: $AT_UNINSTALL_LEFTOVER"; else r+="; no containers were left behind"; fi
  elif [[ -n "$AT_UNINSTALL_LEFTOVER" ]]; then
    r="containers left behind ${UNINSTALL_TIMEOUT:-45}s after a successful uninstall: $AT_UNINSTALL_LEFTOVER"
  else
    r="uninstall failed"
  fi
  for f in $AT_FAILURE_LOGS; do files+="${files:+ }${f#"${root:+$root/}"}"; done
  [[ -z "$files" ]] || r+="; platform logs kept: $files"
  printf '%s' "$r"
}

# at_sso_trust <app> <logdir> — (trusted TLS only) assert a native-OIDC app's container
# trusts the test CA, so its back-channel call to Authentik can verify (spec 009,
# FR-014/FR-015). Maps the probe result: ok -> pass; covered bundle fails -> FAIL (stage
# sso-trust); bundle not covered/unverified -> SKIP, recorded as a note on the app's
# result line and never hiding the app's other stages; app not native-OIDC or trusted
# mode off -> not run (nothing printed, so an untrusted run's logs are unchanged).
# Detail goes to <logdir>/sso-trust[-<tag>].log; <tag> (e.g. after-restart) keeps a
# re-probe from overwriting the first probe's evidence.
AT_NOTE=""
at_sso_trust() {
  local app=$1 logdir=$2 tag=${3:-} rc=0
  TT_PROBE_LOG="$logdir/sso-trust${tag:+-$tag}.log" tt_oidc_probe "$VMID" "$app" "$AT_DEPLOY_ID" || rc=$?
  local stage="  [$app] sso-trust${tag:+ ($tag)}"
  case "$rc" in
    0) log "$stage: ok (${TT_PROBE_URL})"; return 0 ;;
    1) err "$stage: FAIL — ${TT_PROBE_REASON}"; return 1 ;;
    2) AT_NOTE="sso-trust: SKIP (${TT_PROBE_REASON})"; warn "$stage: SKIP (${TT_PROBE_REASON})"; return 0 ;;
    *) return 0 ;;   # 3 = not run
  esac
}

# at_run_app <app> <logdir> — the full deterministic per-app test used by the
# catalog sweep: install -> verify up -> [restart -> verify] -> [stop] -> uninstall.
# Lifecycle steps are opt-in (the sweep's default is just install/verify/uninstall):
#   AT_TEST_RESTART=1   also restart and re-verify (the forward-auth #267 path)
#   AT_TEST_STOP=1      also stop and assert it left running (then uninstall removes it)
# Always attempts uninstall (even after an earlier failure) so the next app starts
# from a clean host. Returns 0 only if every attempted step passed. Sets
# AT_LAST_STAGE to the FIRST stage that failed (for the caller's summary).
AT_LAST_STAGE=""
at_run_app() {
  local app=$1 logdir=$2 failed=0
  mkdir -p "$logdir"
  AT_LAST_STAGE=""; AT_NOTE=""
  # Record the first failing stage without clobbering it on later failures.
  _mark() { [[ "$failed" == 0 ]] && AT_LAST_STAGE="$1"; failed=1; }

  log "  [$app] install"
  local irc=0; at_install "$app" "$logdir" || irc=$?
  if [[ "$irc" == 2 ]]; then AT_LAST_STAGE="skip"; return 2; fi   # needs manual config
  if [[ "$irc" != 0 ]]; then AT_LAST_STAGE="install"; return 1; fi

  log "  [$app] verify up"
  if ! at_verify_up "$app" "$logdir"; then _mark "verify"; fi

  # Trusted TLS: does a native-OIDC app's container trust the test CA? (a no-op unless
  # trusted mode is on and the app is in bin/lib/oidc-trust.tsv)
  if [[ "$failed" == 0 ]]; then
    if ! at_sso_trust "$app" "$logdir"; then _mark "sso-trust"; fi
  fi

  if [[ "$failed" == 0 && "${AT_TEST_RESTART:-0}" == "1" ]]; then
    log "  [$app] restart"
    if ! at_restart "$app" "$logdir"; then _mark "restart"; fi
    # The restart re-materializes the compose and recreates the containers: the CA trust
    # must survive it (SC-005), so prove it again.
    if [[ "$failed" == 0 ]]; then
      if ! at_sso_trust "$app" "$logdir" after-restart; then _mark "sso-trust"; fi
    fi
  fi

  if [[ "$failed" == 0 && "${AT_TEST_STOP:-0}" == "1" ]]; then
    log "  [$app] stop"
    if ! at_stop "$app" "$logdir"; then _mark "stop"; fi
  fi

  log "  [$app] uninstall"
  if ! at_uninstall "$app" "$logdir"; then _mark "uninstall"; fi

  return "$failed"
}
