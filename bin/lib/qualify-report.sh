#!/usr/bin/env bash
# bin/lib/qualify-report.sh — case recording, the JSON report and the QUALIFIED verdict
# for bin/vm-qualify (spec 011). SOURCE it; do not execute it.
#
# The one rule this file exists to enforce: a run is QUALIFIED only if at least one
# CRITICAL case exists and EVERY critical case is PASS. A critical FAIL, a critical SKIP
# (including every case a crashed step never reached) and a run with no critical case at
# all are all NOT QUALIFIED. A teardown outcome is recorded but never changes the verdict.
#
# All JSON is built with `jq -n --arg/--argjson`, never by string concatenation, so a
# reason containing quotes, backslashes or newlines cannot corrupt the report.
#
# Public functions (contracts/commands.md):
#   qr_init <report-path> <candidate> [from]   create the working files
#   qr_phase <name> <vmid>                      start a phase (fresh|update)
#   qr_case <id> <critical 0|1> <PASS|FAIL|SKIP> <reason> <secs> [detail-json]
#   qr_not_reached <case-id>...                 critical SKIPs, reason "not reached: <id>"
#   qr_teardown <action> <detail>               teardown of the current phase (not a case)
#   qr_finish                                   write the report, print the verdict line
#   qr_verdict <report>                         pure: print QUALIFIED | NOT QUALIFIED
#   qr_scrub <file>...                          in-place redaction of known secret values
# Additions: qr_blocked <reason> (report for a run that could not start, exit 3),
#            qr_add_secret <NAME> <value> (extend what qr_scrub redacts),
#            qr_case_evidence <id> <json-array> (files kept for a case, on its row).
#
# Optional context the caller sets before qr_finish (all have safe defaults):
#   QR_TRUSTED_TLS=1|0  QR_TEMPLATE_ID  QR_HOST_IMAGE  QR_MEMORY_MB  QR_CANDIDATE_SHA
#   QR_SECRET_FILES     space-separated env files whose NAME=value secrets qr_scrub redacts

[[ -n "${__QUALIFY_REPORT_SH_LOADED:-}" ]] && return 0
__QUALIFY_REPORT_SH_LOADED=1

QR_FILE=""; QR_WORK=""; QR_CANDIDATE=""; QR_FROM=""; QR_STARTED=""; QR_PHASE_N=0; QR_BLOCKED=""
QR_EXTRA_SECRETS=()

_qr_now() { date -u +%Y-%m-%dT%H:%M:%SZ; }

qr_init() {
  QR_FILE=$1; QR_CANDIDATE=$2; QR_FROM=${3:-}
  [[ -n "$QR_FILE" && -n "$QR_CANDIDATE" ]] || { echo "qr_init: report path and candidate required" >&2; return 1; }
  mkdir -p "$(dirname "$QR_FILE")"
  # A previous run's report must never survive into this one: if this run dies before
  # qr_finish, a stale QUALIFIED file at the same path would read as this run's verdict.
  rm -f "$QR_FILE" "$QR_FILE.tmp"
  [[ -n "$QR_WORK" && -d "$QR_WORK" ]] && rm -rf "$QR_WORK"
  QR_WORK=$(mktemp -d)
  QR_STARTED=$(_qr_now); QR_PHASE_N=0; QR_BLOCKED=""; QR_EXTRA_SECRETS=()
}

_qr_phase_file() { printf '%s/phase.%03d.json' "$QR_WORK" "$QR_PHASE_N"; }

qr_phase() {
  local name=$1 vmid=${2:-}
  QR_PHASE_N=$(( QR_PHASE_N + 1 ))
  jq -n --arg name "$name" --arg vmid "$vmid" \
    '{name: $name, vmid: $vmid, cases: [], teardown: {action: "none", detail: ""}}' > "$(_qr_phase_file)"
}

# The optional detail is a JSON object recorded on the case row as `detail` (for example the
# catalog bundle's version and digest). A row without one is byte-identical to before.
qr_case() {
  local id=$1 critical=$2 result=$3 reason=${4:-} secs=${5:-0} detail=${6:-}
  (( QR_PHASE_N > 0 )) || { echo "qr_case: no phase started" >&2; return 1; }
  case "$result" in PASS|FAIL|SKIP) ;; *) echo "qr_case: bad result '$result'" >&2; return 1 ;; esac
  [[ "$secs" =~ ^[0-9]+(\.[0-9]+)?$ ]] || secs=0
  local crit=false; [[ "$critical" == "1" || "$critical" == "true" ]] && crit=true
  if [[ -z "$detail" ]]; then detail='{}'; fi
  jq -e 'type == "object"' <<<"$detail" >/dev/null 2>&1 || { echo "qr_case: detail must be a JSON object" >&2; return 1; }
  local f; f=$(_qr_phase_file)
  jq --arg id "$id" --argjson crit "$crit" --arg result "$result" --arg reason "$reason" --argjson secs "$secs" --argjson detail "$detail" \
    '.cases += [{id: $id, critical: $crit, result: $result, reason: $reason, seconds: $secs} + (if ($detail | length) > 0 then {detail: $detail} else {} end)]' "$f" > "$f.tmp" \
    && mv "$f.tmp" "$f"
}

# qr_case_evidence <id> <json-array> — list the files kept for a recorded case (for example the
# container logs saved when it failed) on its row in the current phase, as `evidence`. The last
# row with that id gets it; with no such row the report is unchanged.
qr_case_evidence() {
  local id=$1 evidence=$2 f
  (( QR_PHASE_N > 0 )) || { echo "qr_case_evidence: no phase started" >&2; return 1; }
  jq -e 'type == "array"' <<<"$evidence" >/dev/null 2>&1 || { echo "qr_case_evidence: evidence must be a JSON array" >&2; return 1; }
  f=$(_qr_phase_file)
  jq --arg id "$id" --argjson ev "$evidence" \
    '([.cases[].id == $id] | rindex(true)) as $i | if $i == null then . else .cases[$i].evidence = $ev end' "$f" > "$f.tmp" \
    && mv "$f.tmp" "$f"
}

qr_not_reached() {
  local id
  for id in "$@"; do qr_case "$id" 1 SKIP "not reached: $id" 0; done
}

qr_teardown() {
  local action=$1 detail=${2:-}
  case "$action" in destroyed|snapshotted|kept|failed|none) ;; *) echo "qr_teardown: bad action '$action'" >&2; return 1 ;; esac
  (( QR_PHASE_N > 0 )) || return 0
  local f; f=$(_qr_phase_file)
  jq --arg action "$action" --arg detail "$detail" '.teardown = {action: $action, detail: $detail}' "$f" > "$f.tmp" \
    && mv "$f.tmp" "$f"
}

# qr_verdict <report> — pure function of the cases in a report file.
qr_verdict() {
  jq -r '[.phases[]?.cases[]? | select(.critical == true)] as $c
         | if ($c | length) > 0 and ($c | all(.result == "PASS")) then "QUALIFIED" else "NOT QUALIFIED" end' "$1"
}

_qr_harness_sha() { git -C "${ROOT_DIR:-.}" rev-parse HEAD 2>/dev/null || echo unknown; }
_qr_harness_dirty() {
  if [[ -n "$(git -C "${ROOT_DIR:-.}" status --porcelain 2>/dev/null)" ]]; then echo true; else echo false; fi
}

# _qr_assemble — write the report (without a verdict), then compute the verdict from it.
_qr_assemble() {
  local phases='[]' f
  for f in "$QR_WORK"/phase.*.json; do
    [[ -e "$f" ]] || continue
    phases=$(jq -c --slurpfile p "$f" '. + $p' <<<"$phases")
  done
  local trusted=false; [[ "${QR_TRUSTED_TLS:-0}" == "1" ]] && trusted=true
  local mem=${QR_MEMORY_MB:-}; [[ "$mem" =~ ^[0-9]+$ ]] || mem=0
  jq -n \
    --arg candidate "$QR_CANDIDATE" --arg csha "${QR_CANDIDATE_SHA:-}" --arg from "$QR_FROM" \
    --arg hsha "$(_qr_harness_sha)" --argjson hdirty "$(_qr_harness_dirty)" \
    --arg template "${QR_TEMPLATE_ID:-${VM_TEMPLATE_ID:-unknown}}" --arg image "${QR_HOST_IMAGE:-}" --argjson mem "$mem" \
    --argjson trusted "$trusted" --arg started "$QR_STARTED" --arg finished "$(_qr_now)" \
    --argjson phases "$phases" --arg blocked "$QR_BLOCKED" \
    '{schemaVersion: 1,
      candidate: ({ref: $candidate} + (if $csha != "" then {sha: $csha} else {} end)),
      harness: {sha: $hsha, dirty: $hdirty},
      host: ({templateId: $template} + (if $image != "" then {image: $image} else {} end) + (if $mem > 0 then {memoryMb: $mem} else {} end)),
      authMode: "authentik",
      trustedTls: $trusted,
      startedAt: $started,
      finishedAt: $finished,
      phases: $phases}
     + (if $from != "" then {from: {ref: $from}} else {} end)
     + (if $blocked != "" then {blockedReason: $blocked} else {} end)' > "$QR_FILE.tmp"
  local v; v=$(qr_verdict "$QR_FILE.tmp")
  jq --arg v "$v" '. + {verdict: $v}' "$QR_FILE.tmp" > "$QR_FILE" && rm -f "$QR_FILE.tmp"
}

qr_finish() {
  [[ -n "$QR_FILE" ]] || { echo "qr_finish: qr_init not called" >&2; return 1; }
  _qr_assemble
  qr_scrub "$QR_FILE"
  echo "VERDICT: $(qr_verdict "$QR_FILE")"
}

# qr_blocked <reason> — the run could not start (missing prerequisite). The report is still
# written, carries blockedReason, and is NOT QUALIFIED (no critical case exists).
qr_blocked() {
  QR_BLOCKED=$1
  qr_finish
}

qr_add_secret() { QR_EXTRA_SECRETS+=("$1=$2"); }

# _qr_is_secret_name <NAME> — true for a .env key that holds a credential. Env FILES (the
# rendered .env and the VM's own .env snapshots, whose AUTHENTIK_* / TRAEFIK_* values the
# VM's installer generates and the harness never sees otherwise) are read through this.
_qr_is_secret_name() {
  case "$1" in
    AUTHENTIK_*|*PASSWORD*|*_PASS|*SECRET*|*TOKEN*|*_KEY|*ACCESS_KEY*) return 0 ;;
    *) return 1 ;;
  esac
}

# _qr_secret_pairs — NAME=value lines to redact: process env + QR_SECRET_FILES + extras.
# Only names that carry secrets are considered; values shorter than 6 chars are skipped so
# a value like "1" or "true" cannot shred a report.
_qr_secret_pairs() {
  local f line name
  for name in HOLA_API_KEY PROXMOX_TOKEN_SECRET TRAEFIK_DASHBOARD_PASSWORD WEB_CHECK_SSO_PASSWORD; do
    if [[ -n "${!name:-}" ]]; then printf '%s=%s\n' "$name" "${!name}"; fi
  done
  while IFS= read -r name; do
    if [[ "$name" == AUTHENTIK_* ]]; then printf '%s=%s\n' "$name" "${!name:-}"; fi
  done < <(compgen -v)
  for f in ${QR_SECRET_FILES:-} "${MCP_ENV_FILE:-}"; do
    [[ -f "$f" ]] || continue
    while IFS= read -r line || [[ -n "$line" ]]; do
      if [[ "$line" =~ ^[[:space:]]*# || "$line" != *=* ]]; then continue; fi
      name=${line%%=*}; name=${name// /}; name=${name#export}
      if _qr_is_secret_name "$name"; then printf '%s\n' "$name=${line#*=}"; fi
    done < "$f"
  done
  for line in "${QR_EXTRA_SECRETS[@]:-}"; do if [[ -n "$line" ]]; then printf '%s\n' "$line"; fi; done
  return 0
}

# qr_scrub <file>... — replace every known secret VALUE with <redacted:NAME>, in place.
qr_scrub() {
  local pairs pair name val file content
  pairs=$(_qr_secret_pairs)
  for file in "$@"; do
    [[ -f "$file" ]] || continue
    content=$(cat "$file"; printf x); content=${content%x}
    while IFS= read -r pair; do
      [[ -n "$pair" ]] || continue
      name=${pair%%=*}; val=${pair#*=}; val=${val%$'\r'}
      val=${val%\"}; val=${val#\"}; val=${val%\'}; val=${val#\'}
      (( ${#val} >= 6 )) || continue
      content=${content//"$val"/<redacted:$name>}
    done <<<"$pairs"
    printf '%s' "$content" > "$file"
  done
}
