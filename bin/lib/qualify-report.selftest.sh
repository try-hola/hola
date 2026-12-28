#!/usr/bin/env bash
# Self-test for bin/lib/qualify-report.sh — the verdict logic and report shape of
# bin/vm-qualify (spec 011, FR-018..FR-022). Everything is offline: no VM, no network.
# It locks in the property the whole harness exists for: only "every critical case PASS
# and at least one critical case" is QUALIFIED. A critical FAIL, a critical SKIP, an
# aborted run and a run with no critical case are all NOT QUALIFIED, and a teardown
# failure never changes the verdict.
# Run: bash bin/lib/qualify-report.selftest.sh   (exit 0 = pass)
set -euo pipefail
HERE=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
ROOT_DIR=$(cd "$HERE/../.." && pwd)
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
MCP_ENV_FILE="$T/none.env"
# shellcheck source=/dev/null
source "$HERE/qualify-report.sh"

ok=0; bad=0
check() {  # check <name> <expected> <actual>
  if [[ "$2" == "$3" ]]; then ok=$((ok+1)); else bad=$((bad+1)); echo "FAIL: $1 — expected [$2] got [$3]" >&2; fi
}

# new_run <name> — fresh report with one fresh phase; prints nothing.
new_run() { qr_init "$T/$1.json" cli-v9.9.9 cli-v0.10.0; qr_phase fresh 101; }
verdict_of() { qr_verdict "$T/$1.json"; }

# --- 1. all critical PASS -> QUALIFIED -------------------------------------
new_run allpass
qr_case create 1 PASS "" 3; qr_case browser-login 1 PASS "" 9; qr_case catalog-browse 0 PASS "" 1
qr_teardown destroyed "vm 101 destroyed"
qr_finish >/dev/null
check "all critical PASS" QUALIFIED "$(verdict_of allpass)"

# --- 2. one critical FAIL -> NOT QUALIFIED ----------------------------------
new_run critfail
qr_case create 1 PASS "" 1; qr_case browser-login 1 FAIL "login redirect loop" 2
qr_finish >/dev/null
check "critical FAIL" "NOT QUALIFIED" "$(verdict_of critfail)"

# --- 3. one critical SKIP -> NOT QUALIFIED (a skip is never a pass) ---------
new_run critskip
qr_case create 1 PASS "" 1; qr_case trusted-tls 1 SKIP "test CA not configured" 0
qr_finish >/dev/null
check "critical SKIP" "NOT QUALIFIED" "$(verdict_of critskip)"

# --- 4. non-critical FAIL, all critical PASS -> QUALIFIED --------------------
new_run noncrit
qr_case create 1 PASS "" 1; qr_case update-from-prerelease 0 FAIL "optional case failed" 4
qr_finish >/dev/null
check "non-critical FAIL" QUALIFIED "$(verdict_of noncrit)"

# --- 5. zero critical cases -> NOT QUALIFIED ---------------------------------
new_run nocrit
qr_case update-from-prerelease 0 PASS "" 1
qr_finish >/dev/null
check "no critical case" "NOT QUALIFIED" "$(verdict_of nocrit)"
qr_init "$T/empty.json" cli-v9.9.9; qr_finish >/dev/null
check "no phases at all" "NOT QUALIFIED" "$(verdict_of empty)"

# --- 6. qr_not_reached -> critical SKIPs with the documented reason ----------
new_run notreached
qr_case create 1 PASS "" 1; qr_case bootstrap 1 FAIL "ssh refused" 5
qr_not_reached stack-health browser-login uninstall
qr_finish >/dev/null
check "abort verdict" "NOT QUALIFIED" "$(verdict_of notreached)"
check "not-reached count" 3 "$(jq '[.phases[].cases[] | select(.result=="SKIP" and .critical)] | length' "$T/notreached.json")"
check "not-reached reason" "not reached: stack-health" "$(jq -r '.phases[0].cases[] | select(.id=="stack-health") | .reason' "$T/notreached.json")"

# --- 7. a teardown failure never changes the verdict --------------------------
new_run teardownfail
qr_case create 1 PASS "" 1
qr_teardown failed "vm-destroy exited 1"
qr_finish >/dev/null
check "teardown failure does not flip QUALIFIED" QUALIFIED "$(verdict_of teardownfail)"
check "teardown recorded" failed "$(jq -r '.phases[0].teardown.action' "$T/teardownfail.json")"
new_run teardownfail2
qr_case create 1 FAIL "x" 1
qr_teardown destroyed "ok"
qr_finish >/dev/null
check "teardown success does not flip NOT QUALIFIED" "NOT QUALIFIED" "$(verdict_of teardownfail2)"

# --- 8. verdict spans phases: a failing update phase fails the run -------------
qr_init "$T/twophase.json" cli-v9.9.9 cli-v0.10.0
qr_phase fresh 101; qr_case create 1 PASS "" 1; qr_teardown destroyed ""
qr_phase update 102; qr_case update 1 FAIL "env changed" 1; qr_teardown destroyed ""
qr_finish >/dev/null
check "two phases, update fails" "NOT QUALIFIED" "$(verdict_of twophase)"
check "two phases recorded" 2 "$(jq '.phases | length' "$T/twophase.json")"

# --- 9. report shape matches contracts/qualification-report.schema.json -------
# (no schema-validator dependency: required keys and enums are checked with jq)
SCHEMA="$HERE/../../specs/011-launch-baseline-qualification/contracts/qualification-report.schema.json"
shape() {
  jq -e --argjson names "$(jq -c '.properties.phases.items.properties.name.enum' "$SCHEMA")" '
    .schemaVersion == 1
    and (.candidate.ref | type == "string")
    and (.harness.sha | type == "string") and (.harness.dirty | type == "boolean")
    and (.host.templateId | type == "string")
    and .authMode == "authentik"
    and (.trustedTls | type == "boolean")
    and (.startedAt | type == "string") and (.finishedAt | type == "string")
    and (.verdict | IN("QUALIFIED", "NOT QUALIFIED"))
    and (.phases | type == "array")
    and all(.phases[];
          (.name as $n | $names | any(. == $n))
          and (.teardown.action | IN("destroyed", "snapshotted", "kept", "failed", "none"))
          and (.teardown.detail | type == "string")
          and all(.cases[];
                (keys | sort) == ["critical", "id", "reason", "result", "seconds"]
                and (.critical | type == "boolean")
                and (.result | IN("PASS", "FAIL", "SKIP"))
                and (.seconds | type == "number")))' "$1" >/dev/null && echo valid || echo invalid
}
for r in allpass critfail critskip notreached twophase teardownfail; do check "schema shape $r" valid "$(shape "$T/$r.json")"; done
# the `mcp` phase (spec 002) is a phase name the schema accepts
new_run mcpshape
qr_phase mcp ""; qr_case mcp-freeze-check 1 SKIP "dry run" 0; qr_teardown none ""; qr_finish >/dev/null
check "schema shape mcp phase" valid "$(shape "$T/mcpshape.json")"
check "from recorded" cli-v0.10.0 "$(jq -r '.from.ref' "$T/allpass.json")"

# --- 10. reasons with quotes, backslashes and newlines stay valid JSON ----------
new_run nasty
qr_case create 1 FAIL $'said "no"\nsecond line \\ backslash \t tab' 1
qr_finish >/dev/null
check "nasty reason parses" valid "$(shape "$T/nasty.json")"
check "nasty reason round-trips" $'said "no"\nsecond line \\ backslash \t tab' "$(jq -r '.phases[0].cases[0].reason' "$T/nasty.json")"

# --- 11. qr_blocked: written with blockedReason, NOT QUALIFIED ------------------
qr_init "$T/blocked.json" cli-v9.9.9
qr_blocked "missing PROXMOX_API_URL" >/dev/null
check "blocked reason" "missing PROXMOX_API_URL" "$(jq -r '.blockedReason' "$T/blocked.json")"
check "blocked verdict" "NOT QUALIFIED" "$(verdict_of blocked)"
check "blocked schema" valid "$(shape "$T/blocked.json")"

# --- 12. qr_scrub redacts seeded secret values in a report AND a log ------------
export HOLA_API_KEY="hk_seeded_0123456789abcdef"
export PROXMOX_TOKEN_SECRET="pve-secret-aaaabbbbcccc"
export AUTHENTIK_SECRET_KEY="ak-secret-key-zzzzyyyy"
export TRAEFIK_DASHBOARD_PASSWORD="traefik-pass-hunter22"
new_run scrub
qr_case create 1 FAIL "key=$HOLA_API_KEY token=$PROXMOX_TOKEN_SECRET" 1
printf 'GET /api?key=%s\nsecret=%s\nauth=%s\nTRAEFIK_DASHBOARD_PASSWORD=%s\nshort=1\n' \
  "$HOLA_API_KEY" "$PROXMOX_TOKEN_SECRET" "$AUTHENTIK_SECRET_KEY" "$TRAEFIK_DASHBOARD_PASSWORD" > "$T/run.log"
qr_finish >/dev/null          # scrubs the report
qr_scrub "$T/run.log"
leak=0
for s in "$HOLA_API_KEY" "$PROXMOX_TOKEN_SECRET" "$AUTHENTIK_SECRET_KEY" "$TRAEFIK_DASHBOARD_PASSWORD"; do
  grep -qF -- "$s" "$T/scrub.json" "$T/run.log" && leak=1
done
check "no seeded secret survives scrub" 0 "$leak"
check "report redaction marker" 1 "$(grep -c '<redacted:HOLA_API_KEY>' "$T/scrub.json")"
check "log redaction marker" 1 "$(grep -c '<redacted:AUTHENTIK_SECRET_KEY>' "$T/run.log")"
check "short values untouched" 1 "$(grep -c '^short=1$' "$T/run.log")"
check "scrubbed report still valid" valid "$(shape "$T/scrub.json")"

# values that arrive from an env FILE (the rendered .env) are redacted too
printf 'HOLA_API_KEY=filevalue-key-98765\nAUTHENTIK_BOOTSTRAP_PASSWORD=filepw-abcdef123\n' > "$T/rendered.env"
QR_SECRET_FILES="$T/rendered.env"
printf 'a filevalue-key-98765 b filepw-abcdef123 c\n' > "$T/file.log"
qr_scrub "$T/file.log"
check "env-file secrets redacted" "a <redacted:HOLA_API_KEY> b <redacted:AUTHENTIK_BOOTSTRAP_PASSWORD> c" "$(cat "$T/file.log")"
# the VM's own .env snapshot: every credential-named key is a secret source, others are not
printf 'TRAEFIK_DASHBOARD_PASSWORD=vmgen-traefik-pw-1\nHOLA_AUTHENTIK_API_TOKEN=vmgen-api-token-2\nCF_DNS_API_TOKEN="vmgen-cf-token-3"\nHOLA_DOMAIN=apps.example.org\n' > "$T/env.before"
QR_SECRET_FILES="$T/rendered.env $T/env.before"
printf 'a vmgen-traefik-pw-1 b vmgen-api-token-2 c vmgen-cf-token-3 d apps.example.org\n' > "$T/vm.log"
qr_scrub "$T/vm.log" "$T/env.before"
check "VM .env secrets redacted" "a <redacted:TRAEFIK_DASHBOARD_PASSWORD> b <redacted:HOLA_AUTHENTIK_API_TOKEN> c <redacted:CF_DNS_API_TOKEN> d apps.example.org" "$(cat "$T/vm.log")"
check "snapshot itself redacted" 0 "$(grep -c vmgen- "$T/env.before")"
QR_SECRET_FILES="$T/rendered.env"
qr_add_secret VAULT_PW "extra-secret-value"
printf 'x extra-secret-value y\n' > "$T/extra.log"; qr_scrub "$T/extra.log"
check "added secret redacted" "x <redacted:VAULT_PW> y" "$(cat "$T/extra.log")"

# --- 13. qr_init removes a previous run's report at the same path -------------------
echo '{"verdict":"QUALIFIED"}' > "$T/stale.json"
qr_init "$T/stale.json" cli-v9.9.9
check "stale report removed by qr_init" absent "$([[ -e "$T/stale.json" ]] && echo present || echo absent)"

# --- 14. optional case detail (catalog bundle digest etc.) ------------------------
qr_init "$T/detail.json" cli-v9.9.9
qr_phase catalog 1
qr_case bundle-install:x 1 PASS "ok" 1 '{"bundle":{"app":"x","digest":"sha256:abc"}}'
qr_case plain 1 PASS "ok" 1
check "detail recorded on the row" "sha256:abc" "$(qr_finish >/dev/null; jq -r '.phases[0].cases[0].detail.bundle.digest' "$T/detail.json")"
check "row without detail has no detail key" "false" "$(jq '.phases[0].cases[1] | has("detail")' "$T/detail.json")"
qr_init "$T/detail2.json" cli-v9.9.9
qr_phase catalog 1
rc=0; qr_case bad 1 PASS ok 1 '[1]' 2>/dev/null || rc=$?
check "non-object detail refused" 1 "$rc"

if (( bad )); then echo "qualify-report.selftest: FAILED ($bad failed, $ok passed)"; exit 1; fi
echo "qualify-report.selftest: PASS ($ok checks)"
