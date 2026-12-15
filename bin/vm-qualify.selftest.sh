#!/usr/bin/env bash
# Self-test for bin/vm-qualify (spec 011). Sources the script (its `return 0`-when-sourced
# guard defines everything and runs nothing), puts stubs for bun/curl first on PATH and a
# stub bin/ (vm-create, vm-ssh, vm-web-check, ...) as BIN_DIR, and drives qualify_main
# through every verdict path: full QUALIFIED, a failed browser login, no test CA, a
# bootstrap abort, a blocked run (missing PROXMOX_*), the env/acme/data preservation
# checks, the pure .env diff, and the blocked causes (an unknown or unverifiable candidate
# tag, trusted TLS requested without a test CA). No VM, no network, no Docker.
# Run: bash bin/vm-qualify.selftest.sh   (exit 0 = all checks pass)
set -euo pipefail
HERE=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
mkdir -p "$T/path" "$T/bin" "$T/noca"
PASS=0; FAIL=0
ok() { PASS=$((PASS+1)); }
bad() { FAIL=$((FAIL+1)); echo "FAIL: $*" >&2; }
check() { local what=$1; shift; if "$@"; then ok; else bad "$what"; fi; }

# --- stubs ----------------------------------------------------------------------
cat > "$T/path/bun" <<'STUB'
#!/usr/bin/env bash
args="$*"
echo "$args" >> "$QS_DIR/bun-calls"
case "$args" in
  *" bootstrap "*) [[ -n "${QS_FAIL_BOOTSTRAP:-}" ]] && { echo "boom: bootstrap" >&2; exit 1; }; exit 0 ;;
  *" update "*) touch "$QS_DIR/updated"; exit 0 ;;
  *" catalog "*) echo '{"items":[{"id":"vaultwarden"}]}' ;;
  *" install "*) echo running > "$QS_DIR/dstate"; echo '{"status":"completed","deploymentId":"dep1"}' ;;
  *" stop "*) echo stopped > "$QS_DIR/dstate" ;;
  *" restart "*) echo running > "$QS_DIR/dstate"; echo "restarting dep1"; echo '{"status":"completed"}' ;;
  *" uninstall "*) echo absent > "$QS_DIR/dstate" ;;
  *" deployments "*)
    st=$(cat "$QS_DIR/dstate" 2>/dev/null || echo running)
    if [[ "$st" == absent ]]; then echo '{"items":[]}'; else echo "{\"items\":[{\"id\":\"dep1\",\"status\":\"$st\",\"url\":\"https://vaultwarden.x\"}]}"; fi ;;
esac
exit 0
STUB
cat > "$T/path/curl" <<'STUB'
#!/usr/bin/env bash
args="$*"
if [[ "$args" == *"/actions"* ]]; then echo running > "$QS_DIR/dstate"; printf '{}\n200'; exit 0; fi
if [[ "$args" == *"/identity/accounts/register"* ]]; then
  n=$(cat "$QS_DIR/reg" 2>/dev/null || echo 0); echo $((n+1)) > "$QS_DIR/reg"
  if (( n == 0 )) || [[ -n "${QS_REGISTER_FRESHDB:-}" ]]; then printf '{}\n200'; else printf '{"message":"Email already registered"}\n400'; fi
  exit 0
fi
printf 200
STUB
cat > "$T/bin/vm-create" <<'STUB'
#!/usr/bin/env bash
touch "$QS_DIR/created"; echo "created" >&2; echo 4242
STUB
# git: `ls-remote` is the remote tag check (QS_REMOTE=ok|missing|down); everything else is
# the real git, so local lookups (rev-parse, tag --list, show) behave as they would.
REAL_GIT=$(command -v git)
cat > "$T/path/git" <<STUB
#!/usr/bin/env bash
if [[ " \$* " == *" ls-remote "* ]]; then
  printf '%s\n' "\$*" >> "\$QS_DIR/ls-remote"
  case "\${QS_REMOTE:-ok}" in
    ok) printf '0123456789abcdef0123456789abcdef01234567\t%s\n' "\${!#}"; exit 0 ;;
    missing) exit 2 ;;
    *) echo "fatal: unable to access 'https://github.com/try-hola/hola/': Could not resolve host" >&2; exit 128 ;;
  esac
fi
exec "$REAL_GIT" "\$@"
STUB
cat > "$T/bin/vm-destroy" <<'STUB'
#!/usr/bin/env bash
echo "destroy $*" >> "$QS_DIR/destroyed"; [[ -n "${QS_FAIL_DESTROY:-}" ]] && exit 1; exit 0
STUB
cat > "$T/bin/vm-snapshot" <<'STUB'
#!/usr/bin/env bash
exit 0
STUB
cat > "$T/bin/vm-wait-ssh" <<'STUB'
#!/usr/bin/env bash
echo "VM_IP=203.0.113.9" > "$VM_STATE_FILE"
STUB
cat > "$T/bin/vm-web-check" <<'STUB'
#!/usr/bin/env bash
[[ -n "${QS_FAIL_WEBCHECK:-}" ]] && { echo "login failed" >&2; exit 1; }; exit 0
STUB
cat > "$T/bin/vm-ssh" <<'STUB'
#!/usr/bin/env bash
while [[ $# -gt 0 && "$1" != "--" ]]; do shift; done; shift
cmd="$*"
updated=0; [[ -f "$QS_DIR/updated" ]] && updated=1
case "$cmd" in
  *cloud-init*) echo ci=absent ;;
  *"docker compose ps --format"*) printf 'traefik running\nserver running\nweb running\n' ;;
  *"docker compose exec -T server bun"*) ;;
  *"docker compose restart"*) ;;
  *HOLA_APPS_BIND_ROOT*) ;;
  *"cat /opt/hola/.env"*)
    if [[ "${QS_ENV_AFTER:-ok}" == blankfill ]]; then
      # a blank key install.sh does NOT fill via ensure_secret, filled by the update
      if (( updated )); then printf 'COMPOSE_FILE=docker-compose.yml\nHOLA_API_KEY=originalkey123456\nAUTHENTIK_SECRET_KEY=filledvalue\nACME_DNS_PROVIDER=cloudflare\nOTHER=1\n'
      else printf 'COMPOSE_FILE=docker-compose.yml\nHOLA_API_KEY=originalkey123456\nAUTHENTIK_SECRET_KEY=\nACME_DNS_PROVIDER=\nOTHER=1\n'; fi
      exit 0
    fi
    if (( updated )); then
      case "${QS_ENV_AFTER:-ok}" in
        apikey) printf 'COMPOSE_FILE=docker-compose.yml:docker-compose.authentik.yml\nHOLA_API_KEY=CHANGEDKEY999\nAUTHENTIK_SECRET_KEY=filledvalue\nOTHER=1\n' ;;
        *) printf 'COMPOSE_FILE=docker-compose.yml:docker-compose.authentik.yml\nHOLA_API_KEY=originalkey123456\nAUTHENTIK_SECRET_KEY=filledvalue\nOTHER=1\n' ;;
      esac
    else printf 'COMPOSE_FILE=docker-compose.yml\nHOLA_API_KEY=originalkey123456\nAUTHENTIK_SECRET_KEY=\nOTHER=1\n'; fi ;;
  *"sha256sum /opt/hola/traefik/acme/acme.json"*)
    if (( updated )) && [[ "${QS_ACME_AFTER:-same}" == diff ]]; then echo "bbbb  acme.json"; else echo "aaaa  acme.json"; fi ;;
  *"stat -c %a"*) echo 600 ;;
  *sha256sum*sentinel*) echo "cccc  sentinel" ;;
  *"docker ps -a --filter"*) printf 'hola-dep1-app-1\tUp 5 minutes\n' ;;
  *"docker ps -a --format"*) exit 1 ;;
esac
exit 0
STUB
cat > "$T/old-cli" <<'STUB'
#!/usr/bin/env bash
exit 0
STUB
chmod +x "$T/path/"* "$T/bin/"* "$T/old-cli"

# --- run_q <label> <ca on|off> [qualify args...]: one stubbed run in a subshell ---------
# Sets: rc, REPORT (path), OUT (stdout file).
run_q() {
  local label=$1 ca=$2; shift 2
  export QS_DIR="$T/run-$label"; rm -rf "$QS_DIR"; mkdir -p "$QS_DIR"
  QREPORT="$QS_DIR/report.json"; OUT="$QS_DIR/out.txt"
  rc=0
  (
    export PATH="$T/path:$PATH" MCP_ENV_FILE="$T/none.env" VM_STATE_FILE="$QS_DIR/state" VM_TEST_CA_DIR="$T/noca"
    export QUALIFY_POLL_SECS=0 QUALIFY_LOG_DIR="$QS_DIR/logs" QUALIFY_ENV_OUT="$QS_DIR/hola-qualify.env" QUALIFY_FROM_CLI_BIN="$T/old-cli"
    export PROXMOX_API_URL="${QS_PROXMOX_URL-https://pve.invalid:8006}" PROXMOX_NODE=pve PROXMOX_TOKEN_ID=t@pve\!x
    export PROXMOX_TOKEN_SECRET=pve-secret-value-123 VM_TEMPLATE_ID=9000
    if [[ -n "${QS_TRUSTED_TLS:-}" ]]; then export VM_TRUSTED_TLS=$QS_TRUSTED_TLS; else unset VM_TRUSTED_TLS; fi
    # shellcheck source=/dev/null
    source "$HERE/vm-qualify"
    BIN_DIR="$T/bin"
    remove_ssh_config() { :; }
    if [[ "$ca" == on ]]; then
      tt_enabled() { return 0; }; tt_install_runtime() { :; }; tt_install_traefik_cert() { :; }; tt_wait_trusted() { :; }
    fi
    # QS_CRASH: the `stop` step dies on an unbound variable, killing the shell mid-phase.
    if [[ -n "${QS_CRASH:-}" ]]; then q_stop() { : "$QS_VARIABLE_THAT_IS_NEVER_SET"; }; fi
    # QS_STALE: a previous run left a QUALIFIED report at the same path.
    if [[ -n "${QS_STALE:-}" ]]; then echo '{"verdict":"QUALIFIED","phases":[{"cases":[{"critical":true,"result":"PASS"}]}]}' > "$QREPORT"; fi
    set +e
    qualify_main --candidate cli-v0.11.0-rc.18 --report "$QREPORT" "$@"
  ) > "$OUT" 2> "$QS_DIR/err.txt" || rc=$?
}
case_field() { jq -r --arg ph "$1" --arg id "$2" --arg f "$3" '.phases[] | select(.name==$ph) | .cases[] | select(.id==$id) | .[$f]' "$QREPORT" | head -1; }
verdict() { jq -r .verdict "$QREPORT"; }

FRESH_IDS="create ssh bootstrap stack-health authentik-ready trusted-tls browser-login catalog-browse install reach stop start restart stack-restart post-stack-restart-reach uninstall"
UPDATE_IDS="from-bootstrap trusted-tls from-install seed-sentinels update post-update-health post-update-reach data-preserved env-preserved acme-preserved deployment-preserved"

# 1. full stubbed run: QUALIFIED, exit 0, every catalogue id present and critical
run_q full on --phase all
check "full: exit 0" test "$rc" = 0
check "full: QUALIFIED" test "$(verdict)" = QUALIFIED
for id in $FRESH_IDS; do check "full: fresh/$id PASS+critical" test "$(case_field fresh "$id" result)/$(case_field fresh "$id" critical)" = PASS/true; done
for id in $UPDATE_IDS; do check "full: update/$id PASS+critical" test "$(case_field update "$id" result)/$(case_field update "$id" critical)" = PASS/true; done
check "env: compose change passes (full run: FR-017a)" test "$(case_field update env-preserved result)" = PASS
check "full: trustedTls true" test "$(jq -r .trustedTls "$QREPORT")" = true
check "full: from recorded" test "$(jq -r .from.ref "$QREPORT")" = cli-v0.10.0
check "full: teardown destroyed" test "$(jq -r '.phases[0].teardown.action' "$QREPORT")" = destroyed
check "full: report holds no pve secret" bash -c "! grep -q pve-secret-value-123 '$QREPORT'"
# The VM's own .env (env.before/env.after) carries installer-generated secrets the harness
# never rendered itself; the kept logs must not (FR-022).
check "full: env snapshots kept" test -f "$QS_DIR/logs/update/env.after"
check "full: logs hold no VM .env secret" bash -c "! grep -rq filledvalue '$QS_DIR/logs' '$QREPORT'"
check "full: VM .env secret redacted by name" bash -c "grep -q '^AUTHENTIK_SECRET_KEY=<redacted:AUTHENTIK_SECRET_KEY>$' '$QS_DIR/logs/update/env.after'"

# 2. browser-login failure
QS_FAIL_WEBCHECK=1 run_q login on --phase fresh
check "login: exit 1" test "$rc" = 1
check "login: NOT QUALIFIED" test "$(verdict)" = "NOT QUALIFIED"
check "login: browser-login FAIL" test "$(case_field fresh browser-login result)" = FAIL

# 3. no test CA: trusted-tls is a critical SKIP in BOTH phases, everything else passes
run_q noca off --phase all
check "noca: exit 1" test "$rc" = 1
check "noca: NOT QUALIFIED" test "$(verdict)" = "NOT QUALIFIED"
check "noca: fresh trusted-tls SKIP critical" test "$(case_field fresh trusted-tls result)/$(case_field fresh trusted-tls critical)" = SKIP/true
check "noca: update trusted-tls SKIP critical" test "$(case_field update trusted-tls result)/$(case_field update trusted-tls critical)" = SKIP/true
check "noca: reason names the CA" test "$(case_field fresh trusted-tls reason)" = "test CA not configured"
check "noca: every other critical PASS" test "$(jq '[.phases[].cases[] | select(.critical and .id != "trusted-tls" and .result != "PASS")] | length' "$QREPORT")" = 0

# 4. bootstrap abort: the rest of the fresh phase is `not reached`
QS_FAIL_BOOTSTRAP=1 run_q abort on --phase fresh
check "abort: exit 1" test "$rc" = 1
check "abort: bootstrap FAIL" test "$(case_field fresh bootstrap result)" = FAIL
for id in stack-health authentik-ready trusted-tls browser-login catalog-browse install reach stop start restart stack-restart post-stack-restart-reach uninstall; do
  check "abort: $id not reached" test "$(case_field fresh "$id" result)|$(case_field fresh "$id" reason)" = "SKIP|not reached: $id"
done

# 5. blocked: a missing PROXMOX_* variable gives exit 3 and a blockedReason
QS_PROXMOX_URL="" run_q blocked on --phase fresh
check "blocked: exit 3" test "$rc" = 3
check "blocked: blockedReason names the variable" bash -c "jq -r .blockedReason '$QREPORT' | grep -q PROXMOX_API_URL"
check "blocked: NOT QUALIFIED" test "$(verdict)" = "NOT QUALIFIED"

# 6. env-preserved: installer-managed COMPOSE_FILE / filled secret pass; a changed HOLA_API_KEY fails
QS_ENV_AFTER=apikey run_q envbad on --phase update
check "env: HOLA_API_KEY change FAIL" test "$(case_field update env-preserved result)" = FAIL
check "env: names the key" bash -c "[[ \"\$(jq -r '.phases[0].cases[] | select(.id==\"env-preserved\") | .reason' '$QREPORT')\" == *HOLA_API_KEY* ]]"
check "env: never prints a value" bash -c "! grep -q -e CHANGEDKEY999 -e originalkey123456 '$QREPORT'"
check "env: exit 1" test "$rc" = 1

# 7. acme.json checksum mismatch
QS_ACME_AFTER=diff run_q acme on --phase update
check "acme: FAIL" test "$(case_field update acme-preserved result)" = FAIL
check "acme: others still PASS" test "$(case_field update env-preserved result)" = PASS

# 8. data lost: the duplicate registration is accepted by a fresh database
QS_REGISTER_FRESHDB=1 run_q data on --phase update
check "data: FAIL" test "$(case_field update data-preserved result)" = FAIL

# 9. teardown failure is recorded but does not change the verdict
QS_FAIL_DESTROY=1 run_q td on --phase fresh
check "teardown: failed recorded" test "$(jq -r '.phases[0].teardown.action' "$QREPORT")" = failed
check "teardown: verdict unchanged" test "$(verdict)" = QUALIFIED

# 10. pure .env diff (AUTHENTIK_PG_PASS is one of install.sh's ensure_secret keys)
(
  set +e; export MCP_ENV_FILE="$T/none.env"; source "$HERE/vm-qualify" 2>/dev/null
  printf 'A=1\nAUTHENTIK_PG_PASS=\nCOMPOSE_FILE=x\nD=4\n' > "$T/b.env"; printf 'A=1\nAUTHENTIK_PG_PASS=filled\nCOMPOSE_FILE=y\nD=5\nE=new\n' > "$T/a.env"
  [[ "$(q_env_diff "$T/b.env" "$T/a.env")" == "D changed" ]]
) && ok || bad "q_env_diff reports only D"

# 10c. the blank->filled exemption covers ONLY install.sh's ensure_secret keys (FR-017a):
# any other blank key that gets a value is a change
(
  set +e; export MCP_ENV_FILE="$T/none.env"; source "$HERE/vm-qualify" 2>/dev/null
  printf 'B=\nAUTHENTIK_SECRET_KEY=\nTRAEFIK_DASHBOARD_PASSWORD=\n' > "$T/nb.env"; printf 'B=filled\nAUTHENTIK_SECRET_KEY=s\nTRAEFIK_DASHBOARD_PASSWORD=p\n' > "$T/na.env"
  [[ "$(q_env_diff "$T/nb.env" "$T/na.env" | paste -sd, -)" == "B changed,TRAEFIK_DASHBOARD_PASSWORD changed" ]]
) && ok || bad "q_env_diff exempts only ensure_secret blank fills"

# 10d. the key list is DERIVED from install.sh, not hand-kept: the real installer yields its
# four AUTHENTIK_* calls (never the function definition or a comment), and a different
# installer moves the exemption with it
(
  set +e; export MCP_ENV_FILE="$T/none.env"; source "$HERE/vm-qualify" 2>/dev/null
  [[ "$(q_ensure_secret_keys < "$HERE/../packages/compose/scripts/install.sh" | paste -sd' ' -)" == "AUTHENTIK_BOOTSTRAP_PASSWORD AUTHENTIK_BOOTSTRAP_TOKEN AUTHENTIK_PG_PASS AUTHENTIK_SECRET_KEY" ]] || exit 1
  printf 'ensure_secret() { :; }\n# ensure_secret COMMENTED "x"\n  ensure_secret B "$(openssl rand -hex 4)"\n' > "$T/inst.sh"
  [[ "$(q_ensure_secret_keys < "$T/inst.sh")" == "B" ]] || exit 1
  # explicit key list: B is exempt, AUTHENTIK_SECRET_KEY no longer is
  [[ "$(q_env_diff "$T/nb.env" "$T/na.env" "B" | paste -sd, -)" == "AUTHENTIK_SECRET_KEY changed,TRAEFIK_DASHBOARD_PASSWORD changed" ]] || exit 1
  # an empty key list exempts nothing
  [[ "$(q_env_diff "$T/nb.env" "$T/na.env" "" | paste -sd, -)" == "AUTHENTIK_SECRET_KEY changed,B changed,TRAEFIK_DASHBOARD_PASSWORD changed" ]]
) && ok || bad "ensure_secret keys are derived from install.sh"

# 10b. installer-managed keys may change only to their installer-computed value (FR-017a)
(
  set +e; export MCP_ENV_FILE="$T/none.env"; source "$HERE/vm-qualify" 2>/dev/null
  b='HOLA_AUTHENTIK_DOMAIN=auth.x\nHOLA_AUTHENTIK_PUBLIC_URL=https://auth.x\nCOMPOSE_PROFILES=authentik,metrics,authentik-ldap\nCOMPOSE_FILE=docker-compose.yml\n'
  printf "$b" > "$T/mb.env"
  # the installer's own rewrite: same URL, ldap staged out, a profile added, overlay changed
  printf 'HOLA_AUTHENTIK_DOMAIN=auth.x\nHOLA_AUTHENTIK_PUBLIC_URL=https://auth.x\nCOMPOSE_PROFILES=metrics,authentik,extra\nCOMPOSE_FILE=docker-compose.yml:docker-compose.dns01.yml\n' > "$T/ma.env"
  [[ -z "$(q_env_diff "$T/mb.env" "$T/ma.env")" ]] || exit 1
  # a URL that is not https://<HOLA_AUTHENTIK_DOMAIN>, a dropped profile, a removed COMPOSE_FILE
  printf 'HOLA_AUTHENTIK_DOMAIN=auth.x\nHOLA_AUTHENTIK_PUBLIC_URL=https://evil.example\nCOMPOSE_PROFILES=authentik\n' > "$T/mc.env"
  [[ "$(q_env_diff "$T/mb.env" "$T/mc.env" | paste -sd, -)" == "COMPOSE_FILE removed,COMPOSE_PROFILES changed,HOLA_AUTHENTIK_PUBLIC_URL changed" ]]
) && ok || bad "q_env_diff holds managed keys to their installer-computed value"

# 12. a run that dies mid-phase still writes a report, and it is NOT QUALIFIED — never a
# stale QUALIFIED report left at the same path by an earlier run
QS_CRASH=1 QS_STALE=1 run_q crash on --phase fresh
check "crash: exit non-zero" test "$rc" != 0
check "crash: report written" test -f "$QREPORT"
check "crash: NOT QUALIFIED" test "$(verdict)" = "NOT QUALIFIED"
check "crash: interrupted case recorded" test "$(case_field fresh harness-interrupted result)/$(case_field fresh harness-interrupted critical)" = FAIL/true
check "crash: VM torn down" grep -q -- '--vmid 4242' "$QS_DIR/destroyed"
check "crash: teardown recorded" test "$(jq -r '.phases[0].teardown.action' "$QREPORT")" = destroyed

# 10e. a stubbed update that fills a blank non-ensure_secret key fails env-preserved
QS_ENV_AFTER=blankfill run_q blankfill on --phase update
check "blankfill: env-preserved FAIL" test "$(case_field update env-preserved result)" = FAIL
check "blankfill: names only the non-ensure_secret key" test "$(case_field update env-preserved reason)" = "operator values changed by the update: ACME_DNS_PROVIDER changed"
check "blankfill: never prints a value" bash -c "! grep -q cloudflare '$QREPORT'"

# 13. unknown candidate tag: checked against the REMOTE before any VM exists -> exit 3
QS_REMOTE=missing run_q notag on --phase all
check "notag: exit 3" test "$rc" = 3
check "notag: NOT QUALIFIED" test "$(verdict)" = "NOT QUALIFIED"
check "notag: blockedReason names the tag" test "$(jq -r .blockedReason "$QREPORT")" = "candidate tag cli-v0.11.0-rc.18 does not exist on origin"
check "notag: no VM created" test ! -e "$QS_DIR/created"
check "notag: no case ran" test "$(jq '[.phases[]?] | length' "$QREPORT")" = 0
check "notag: asked origin for the exact tag" grep -q -- "ls-remote .*origin refs/tags/cli-v0.11.0-rc.18" "$QS_DIR/ls-remote"
check "notag: verdict line says blocked" grep -q "^VERDICT: NOT QUALIFIED (blocked: candidate tag cli-v0.11.0-rc.18 does not exist on origin)$" "$OUT"

# 14. the remote cannot be reached: that is a block too, never a pass
QS_REMOTE=down run_q noremote on --phase fresh
check "noremote: exit 3" test "$rc" = 3
check "noremote: blockedReason says the tag could not be verified" bash -c "[[ \"\$(jq -r .blockedReason '$QREPORT')\" == 'could not verify candidate tag cli-v0.11.0-rc.18 against origin (git ls-remote exit 128)' ]]"
check "noremote: no VM created" test ! -e "$QS_DIR/created"

# 15. a clone without local tags is not blocked: only the remote is asked
run_q tagless on --phase fresh --candidate cli-v99.0.0-rc.1
check "tagless: exit 0" test "$rc" = 0
check "tagless: remote asked for the candidate" grep -q -- "refs/tags/cli-v99.0.0-rc.1" "$QS_DIR/ls-remote"

# 16. trusted TLS explicitly requested (VM_TRUSTED_TLS=1) without a test CA -> exit 3
QS_TRUSTED_TLS=1 run_q caabsent off --phase all
check "caabsent: exit 3" test "$rc" = 3
check "caabsent: NOT QUALIFIED" test "$(verdict)" = "NOT QUALIFIED"
check "caabsent: blockedReason names the request and the CA" bash -c "[[ \"\$(jq -r .blockedReason '$QREPORT')\" == 'trusted TLS requested (VM_TRUSTED_TLS=1) but no test CA at $T/noca/ca.pem (run bin/vm-test-ca init)' ]]"
check "caabsent: no VM created" test ! -e "$QS_DIR/created"
# ...requested WITH a CA runs normally; not requested keeps the critical SKIP (case 3)
QS_TRUSTED_TLS=1 run_q carequested on --phase fresh
check "carequested: exit 0" test "$rc" = 0
QS_TRUSTED_TLS=0 run_q caoff off --phase fresh
check "caoff: exit 1 (trusted-tls SKIP)" test "$rc/$(case_field fresh trusted-tls result)" = 1/SKIP

# 12. spec 013: --allow-unverified reaches the candidate's bootstrap and update only
run_q verifydefault on --phase all
check "verify: default passes no opt-in" bash -c "! grep -q -- '--allow-unverified' '$T/run-verifydefault/bun-calls'"
run_q allowunv on --phase all --allow-unverified
check "verify: opt-in exit 0" test "$rc" = 0
check "verify: candidate bootstrap gets --allow-unverified" bash -c "grep -E ' bootstrap .*--ref cli-v0.11.0-rc.18 --allow-unverified' '$T/run-allowunv/bun-calls'"
check "verify: candidate update gets --allow-unverified" bash -c "grep -E ' update .*--allow-unverified' '$T/run-allowunv/bun-calls'"

# 11. the existing suites are untouched
if bash "$HERE/lib/untrusted-golden.selftest.sh" >/dev/null 2>&1; then ok; else bad "untrusted-golden.selftest.sh"; fi

echo "vm-qualify selftest: $PASS passed, $FAIL failed"
[[ "$FAIL" == 0 ]]
