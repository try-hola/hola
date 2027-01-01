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
  *" install backrest"*)
    # Like the server: every contract the catalog's backrest declares (3.1.0: backup@1 and
    # restore@1; QS_PROVIDER_DECLARES overrides) must be consented to, by repeated --grant
    # or a comma list, or the install is refused naming the ones missing.
    echo "$args" >> "$QS_DIR/provider-installs"
    granted=" "; prev=""
    for a in "$@"; do [[ "$prev" == --grant ]] && granted+="${a//,/ } "; prev=$a; done
    missing=""
    for c in ${QS_PROVIDER_DECLARES:-backup@1 restore@1}; do [[ "$granted" == *" $c "* ]] || missing+="${missing:+, }$c"; done
    if [[ "$granted" == " " && -n "${QS_CONSENT_ELEVATED:-}" ]]; then echo "'backrest' requires consent for elevated container permissions: privileged:backrest." >&2; exit 1; fi
    if [[ -n "$missing" && -z "${QS_CONSENT_BYPASS:-}" ]]; then
      echo "{\"error\":{\"status\":400,\"code\":\"GRANT_CONSENT_REQUIRED\",\"message\":\"'backrest' requires consent for privileged access it declares: $missing. Approve it in the install wizard, or pass --grant $missing (CLI).\"}}"; exit 1
    fi
    echo running > "$QS_DIR/pstate"; echo '{"status":"completed","deploymentId":"dep-prov"}' ;;
  *" grants list dep-prov"*)
    if [[ -n "${QS_NOGRANT:-}" ]]; then echo '{"deploymentId":"dep-prov","contracts":{"granted":[]}}'
    elif [[ -n "${QS_NORESTOREGRANT:-}" ]]; then echo '{"deploymentId":"dep-prov","contracts":{"granted":["backup@1"]}}'
    else echo '{"deploymentId":"dep-prov","contracts":{"granted":["backup@1","restore@1"]}}'; fi ;;
  *" show "*)
    # The deployment's status as `hola show` reads it (hola#789: the containers' real state).
    # QS_STALE_STATUS: what the stale record reads on the restored replacement host.
    sst=$(cat "$QS_DIR/dstate" 2>/dev/null || echo running)
    [[ -n "${QS_STALE_STATUS:-}" && -f "$QS_DIR/restored" ]] && sst=$QS_STALE_STATUS
    if [[ -n "${QS_NODIGEST:-}" ]]; then echo "{\"id\":\"dep1\",\"status\":\"$sst\",\"version\":\"1.2.3\"}"
    else echo "{\"id\":\"dep1\",\"status\":\"$sst\",\"version\":\"1.2.3\",\"signature\":{\"status\":\"verified\",\"digest\":\"sha256:${QS_DIGEST:-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa}\"}}"; fi ;;
  *" install "*) echo running > "$QS_DIR/dstate"; echo '{"status":"completed","deploymentId":"dep1"}' ;;
  *" stop "*) echo stopped > "$QS_DIR/dstate" ;;
  *" restart "*) echo running > "$QS_DIR/dstate"; echo "restarting dep1"; echo '{"status":"completed"}' ;;
  *" uninstall dep-prov"*) echo absent > "$QS_DIR/pstate" ;;
  *" uninstall dep1"*)
    touch "$QS_DIR/uninstall-ran"
    # QS_UNINSTALL_404: the field failure of rc.21 — the DELETE went out, the record was already
    # gone when the server answered, and the CLI exited 1 with the server's message.
    if [[ -n "${QS_UNINSTALL_404:-}" ]]; then echo absent > "$QS_DIR/dstate"; echo "Uninstalling dep1…"; echo "Deployment not found: dep1" >&2; exit 1; fi
    # QS_UNINSTALL_RESENT: the same resent DELETE with the hola#811 CLI, which confirms the
    # deployment is gone with a second read and exits 0 saying it was already removed.
    if [[ -n "${QS_UNINSTALL_RESENT:-}" ]]; then echo absent > "$QS_DIR/dstate"; echo "Uninstalling dep1…"; echo "Uninstalled dep1: already removed (the server had already completed it)."; exit 0; fi
    echo absent > "$QS_DIR/dstate" ;;
  *" uninstall "*) echo absent > "$QS_DIR/dstate" ;;
  *" deployments "*)
    [[ -z "${QS_LIST_DOWN:-}" ]] || { echo "error: the API is unreachable" >&2; exit 1; }
    st=$(cat "$QS_DIR/dstate" 2>/dev/null || echo running); items=""
    [[ "$st" == absent ]] || items="{\"id\":\"dep1\",\"status\":\"$st\",\"url\":\"https://vaultwarden.x\"}"
    pst=$(cat "$QS_DIR/pstate" 2>/dev/null || echo absent)
    [[ "$pst" == absent ]] || items+="${items:+,}{\"id\":\"dep-prov\",\"status\":\"running\",\"url\":\"https://backrest.x\"}"
    echo "{\"items\":[$items]}" ;;
esac
exit 0
STUB
cat > "$T/path/curl" <<'STUB'
#!/usr/bin/env bash
args="$*"
# A mini API server for the negative cases. QS_AUTH_OPEN / QS_ORIGIN_OPEN / QS_TOKEN_OPEN make it lax.
if [[ "$args" == *"/api/v3/core/users/"* ]]; then
  if [[ "$args" == *"-X POST"* ]]; then printf '{}\n201'; elif [[ -n "${QS_NOAKUSER:-}" ]]; then printf '{"results":[]}\n200'; else printf '{"results":[{"pk":1}]}\n200'; fi
  exit 0
fi
if [[ "$args" == *"/api/auth/login"* ]]; then
  for ((i=1;i<=$#;i++)); do if [[ "${!i}" == "-c" ]]; then j=$((i+1)); echo "cookie" > "${!j}"; fi; done
  printf 200; exit 0
fi
if [[ "$args" == *"/api/auth/logout"* ]]; then printf 200; exit 0; fi
if [[ "$args" == *"/api/"* && "$args" != *"/identity/"* && "$args" != *"/actions"* || "$args" == *"does-not-exist/actions"* ]]; then
  case "$args" in
    *"/api/system/status"*) printf 200 ;;
    *"qualify-invalid-credential"*) printf 401 ;;
    *"contract-token-"*)
      if [[ "$args" == *"/api/contracts/"* ]]; then printf 404; elif [[ -n "${QS_TOKEN_OPEN:-}" ]]; then printf 200; else printf 403; fi ;;
    *" -b "*)
      if [[ "$args" == *"Origin: https://evil.example"* || "$args" != *"Origin: "* ]]; then
        if [[ -n "${QS_ORIGIN_OPEN:-}" ]]; then printf 404; else printf 403; fi
      else printf 404; fi ;;
    *"Authorization: Bearer "*) if [[ "$args" == *"does-not-exist"* ]]; then printf 404; else printf 200; fi ;;
    *) if [[ -n "${QS_AUTH_OPEN:-}" ]]; then printf 200; else printf 401; fi ;;
  esac
  exit 0
fi
if [[ "$args" == *"/actions"* ]]; then echo running > "$QS_DIR/dstate"; printf '{}\n200'; exit 0; fi
# A fake Vaultwarden 1.37.5: only the current sign-up flow and prelogin exist. The single
# POST /identity/accounts/register was removed upstream in 1.37.4 and answers 404 here too.
# Accounts are per VM (a fresh VM has a fresh database) and per address; each holds the KDF
# iteration count it signed up with.
if [[ "$args" == *"/identity/accounts/"* ]]; then
  vmn=$(cat "$QS_DIR/vmn" 2>/dev/null || echo 0)
  em=$(grep -o 'qualify-[a-z0-9]*@example.com' <<<"$args" | head -1)
  acct() { # the account's iteration count as this VM sees it ("" = no such account)
    [[ -n "${QS_VW_LOST_ON_UPDATE:-}" && -f "$QS_DIR/updated" ]] && return 0
    if [[ -f "$QS_DIR/vw-$em-$vmn" ]]; then cat "$QS_DIR/vw-$em-$vmn"; return 0; fi
    # A restored replacement host carries the source's accounts unless the restore lost them.
    if [[ -f "$QS_DIR/restored" && -z "${QS_RESTORE_DATALOSS:-}" ]]; then cat "$QS_DIR"/vw-"$em"-* 2>/dev/null | head -1; fi
  }
  case "$args" in
    *"/identity/accounts/register/send-verification-email"*)
      echo "send $em" >> "$QS_DIR/vw-calls"
      # Mail configured with SIGNUPS_VERIFY: the token is mailed, not returned.
      if [[ -n "${QS_VW_MAILED:-}" ]]; then printf '\n204'; exit 0; fi
      if [[ "$args" == *"Accept: application/json"* ]]; then printf '"tok-%s"\n200' "$em"; else printf 'tok-%s\n200' "$em"; fi ;;
    *"/identity/accounts/register/finish"*)
      echo "finish $em" >> "$QS_DIR/vw-calls"
      [[ "$args" == *"\"emailVerificationToken\":\"tok-$em\""* ]] || { printf '{"message":"Registration is missing required parameters"}\n400'; exit 0; }
      if [[ -n "$(acct)" ]]; then printf '{"message":"Registration not allowed or user already exists"}\n400'; exit 0; fi
      it=$(grep -o '"kdfIterations":[0-9]*' <<<"$args" | head -1 | cut -d: -f2)
      echo "${it:-600000}" > "$QS_DIR/vw-$em-$vmn"; printf '{"object":"registerFinish"}\n200' ;;
    *"/identity/accounts/prelogin"*)
      echo "prelogin $em" >> "$QS_DIR/vw-calls"
      it=$(acct); printf '{"kdf":0,"kdfIterations":%s,"kdfMemory":null,"kdfParallelism":null,"salt":null}\n200' "${it:-600000}" ;;
    *) echo "gone $args" >> "$QS_DIR/vw-calls"; printf '\n404' ;;
  esac
  exit 0
fi
printf 200
STUB
cat > "$T/bin/vm-create" <<'STUB'
#!/usr/bin/env bash
touch "$QS_DIR/created"; echo "created" >&2
n=$(cat "$QS_DIR/vmn" 2>/dev/null || echo 0); echo $((n+1)) > "$QS_DIR/vmn"; echo $((4242+n))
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
ip=203.0.113.9
[[ -n "${QS_REBOOT_IPCHANGE:-}" && -f "$QS_DIR/rebooted" ]] && ip=203.0.113.99
[[ -n "${QS_REPLACEMENT_IP:-}" && "$(cat "$QS_DIR/vmn" 2>/dev/null || echo 0)" -ge 2 ]] && ip=$QS_REPLACEMENT_IP
echo "VM_IP=$ip" > "$VM_STATE_FILE"
STUB
cat > "$T/bin/vm-web-check" <<'STUB'
#!/usr/bin/env bash
[[ -n "${QS_FAIL_WEBCHECK:-}" ]] && { echo "login failed" >&2; exit 1; }
[[ -n "${QS_WEBCHECK_LAYOUT:-}" ]] && { echo "phone layout does not fit" >&2; exit 3; }
[[ -n "${QS_FAIL_WEBCHECK_AFTER_REBOOT:-}" && -f "$QS_DIR/rebooted" ]] && { echo "login failed" >&2; exit 1; }
[[ -n "${QS_FAIL_WEBCHECK_RECOVERY:-}" && "$(cat "$QS_DIR/vmn" 2>/dev/null || echo 0)" -ge 2 ]] && { echo "login failed" >&2; exit 1; }
exit 0
STUB
cat > "$T/bin/vm-ssh" <<'STUB'
#!/usr/bin/env bash
while [[ $# -gt 0 && "$1" != "--" ]]; do shift; done; shift
cmd="$*"
printf '%s\n' "$cmd" >> "$QS_DIR/ssh-calls"
updated=0; [[ -f "$QS_DIR/updated" ]] && updated=1
rebooted=0; [[ -f "$QS_DIR/rebooted" ]] && rebooted=1
case "$cmd" in
  *cloud-init*) echo ci=absent ;;
  *boot_id*) echo "boot-$(cat "$QS_DIR/boot" 2>/dev/null || echo 0)" ;;
  *"systemctl reboot"*)
    if [[ -z "${QS_NOREBOOT:-}" ]]; then echo $(( $(cat "$QS_DIR/boot" 2>/dev/null || echo 0) + 1 )) > "$QS_DIR/boot"; touch "$QS_DIR/rebooted"; fi
    exit 255 ;;
  *"docker compose ps --format"*)
    if (( rebooted )) && [[ -n "${QS_REBOOT_STACKDOWN:-}" ]]; then printf 'traefik running\nserver running\nweb exited\n'
    else printf 'traefik running\nserver running\nweb running\n'; fi ;;
  # The provider is multi-service like the real backrest: its yq sidecar is listed FIRST, has no
  # exposed port and no routing alias; only the ingress (main) service carries the alias
  # `<deployment id>`. QS_NO_ALIAS: no container carries it (cannot tell the main apart).
  *"label=sh.hola.deployment="*"xargs"*)
    al=" dep-prov"; [[ -n "${QS_NO_ALIAS:-}" ]] && al=""
    case "$cmd" in
      *dep-prov*) printf '/hola-dep-prov-backrest-hola-autowire-1|backrest-hola-autowire|backrest-hola-autowire \n/hola-dep-prov-app-1|app|app%s \n' "$al" ;;
      *) printf '/hola-dep1-app-1|app|app dep1 \n' ;;
    esac ;;
  # The old name-substring pick (`docker ps --filter name=... | head -1`): the sidecar comes first.
  *"docker ps --filter"*) case "$cmd" in *dep-prov*) echo hola-dep-prov-backrest-hola-autowire-1 ;; *) echo hola-dep1-app-1 ;; esac ;;
  *"docker compose logs"*)
    # A platform log line carrying the VM's admin key, which the kept copy must not.
    key=$(sed -n 's/^HOLA_API_KEY=//p' "$QUALIFY_ENV_OUT" 2>/dev/null | head -1)
    for svc in server traefik web; do [[ "$cmd" == *" $svc" ]] && echo "2026-12-26T00:00:00Z $svc DELETE /api/deployments/dep1 Authorization: Bearer ${key:-no-key}"; done ;;
  *"docker logs --timestamps --since"*)
    # A container's log around a failed mcp case, carrying the VM's admin key, which the kept
    # copy must not. QS_EV_NOAUTHENTIK: Docker has no such container.
    key=$(sed -n 's/^HOLA_API_KEY=//p' "$QUALIFY_ENV_OUT" 2>/dev/null | head -1)
    ctr=$(sed -n 's/.* --until [0-9]* \([a-z-]*\) 2>&1.*/\1/p' <<<"$cmd")
    if [[ -n "${QS_EV_NOAUTHENTIK:-}" && "$ctr" == authentik-* ]]; then echo "[vm-qualify] docker logs $ctr exited 1"; exit 0; fi
    echo "2026-12-26T00:00:00Z $ctr GET /api/deployments Authorization: Bearer ${key:-no-key} originalkey123456" ;;
  *"--network container:"*)
    targets=${cmd##*"' sh "}
    if [[ "$cmd" == *CONTROL=ok* ]]; then
      if [[ -n "${QS_NOCONTROL:-}" ]]; then echo CONTROL=fail; else echo CONTROL=ok; fi
      for t in $targets; do
        if [[ -n "${QS_ISOLATION_LEAK:-}" && "$t" == hola-web:80 ]] || [[ -n "${QS_ISOLATION_IPLEAK:-}" && "$t" == 172.18.* ]] || [[ -n "${QS_PEER_LEAK:-}" && "$t" =~ ^[0-9] ]]; then echo "REACH $t"; else echo "BLOCKED $t"; fi
      done
    else
      for t in $targets; do
        # The gateway forwards /api/contracts/ to the server, whose auth answers 401 to a probe
        # with no credential; QS_GATEWAY_CLOSED is a gateway that 404s its one route too.
        if [[ "$t" == /api/contracts/* ]]; then if [[ -n "${QS_GATEWAY_CLOSED:-}" ]]; then echo "CODE $t 404"; else echo "CODE $t 401"; fi; elif [[ -n "${QS_GATEWAY_OPEN:-}" && "$t" == /api/system/status ]]; then echo "CODE $t 200"; else echo "CODE $t 404"; fi
      done
    fi ;;
  *"range .Config.Env"*) [[ -n "${QS_NOTOKEN:-}" ]] || echo "HOLA_CONTRACT_TOKEN=contract-token-abcdef123456"; echo PATH=/bin ;;
  *"network inspect hola"*) echo "hola-server hola-web traefik$([[ -n "${QS_HOLA_LEAK:-}" ]] && echo ' hola-dep1-app-1')" ;;
  *'}}={{'*)   # a platform container's network=address pairs (QS_NO_PLATFORM_IPS: not running)
    [[ -z "${QS_NO_PLATFORM_IPS:-}" ]] || exit 1
    case "$cmd" in
      *" hola-server "*) echo "hola=172.18.0.3 " ;;
      *" hola-web "*) echo "hola=172.18.0.4 " ;;
      *" hola-contracts "*) echo "hola=172.18.0.5 app-dep-prov=172.31.1.9 " ;;
      *" authentik-server "*) echo "hola=172.18.0.6 hola-identity=172.19.0.2 " ;;
      *" authentik-postgres "*) echo "hola-identity=172.19.0.3 " ;;
    esac ;;
  *'$k'*) case "$cmd" in *autowire*) echo "app-dep-prov $([[ -n "${QS_SIDECAR_LEAK:-}" ]] && echo hola)" ;; *dep-prov*) echo "app-dep-prov " ;; *) echo "app-dep1 $([[ -n "${QS_HOLA_LEAK:-}" ]] && echo hola)" ;; esac ;;
  *IPAddress*) case "$cmd" in *dep-prov*) echo "172.31.1.2 " ;; *) echo "172.30.1.2 " ;; esac ;;
  *ExposedPorts*) case "$cmd" in *autowire*) echo " " ;; *dep-prov*) echo "9898/tcp " ;; *) echo "80/tcp " ;; esac ;;
  *"docker inspect --format '{{.Image}}' hola-server"*) echo sha256:0000000000000000000000000000000000000000000000000000000000000001 ;;
  *"docker volume ls"*) printf 'hola_hola-data\nhola_authentik-postgres\nhola_authentik-media\nhola_authentik-templates\nhola_authentik-certs\n' ;;
  *"tar -czf -"*) tar -czf - --files-from /dev/null ;;
  *"tar "*"-pcf -"*) echo apps-tar-bytes ;;
  *"scripts/up.sh"*) touch "$QS_DIR/restored" ;;
  *"xargs sha256sum"*) if [[ -f "$QS_DIR/restored" && -n "${QS_ENVREC_DRIFT:-}" ]]; then echo "envrec-b  -"; else echo "envrec-a  -"; fi ;;
  *"sha256sum /opt/hola/.env"*) if [[ -f "$QS_DIR/restored" && -n "${QS_RECOVERY_ENVDRIFT:-}" ]]; then echo "ffff  .env"; else "$0" --vmid 1 -- 'cat /opt/hola/.env' | sha256sum; fi ;;
  *"test -d"*) [[ -z "${QS_NO_ENVREC:-}" ]] || exit 1 ;;
  *AUTHENTIK_BOOTSTRAP_TOKEN*) echo AUTHENTIK_BOOTSTRAP_TOKEN=tokenvalue123456 ;;
  *"cat /opt/hola/traefik/acme/acme.json"*) echo acmedata ;;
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
    if (( updated )) && [[ "${QS_ACME_AFTER:-same}" == diff ]]; then echo "bbbb  acme.json"; else printf '%s  acme.json\n' "$(echo acmedata | sha256sum | awk '{print $1}')"; fi ;;
  *"stat -c %a"*) echo 600 ;;
  *sha256sum*sentinel*) if (( rebooted )) && [[ -n "${QS_REBOOT_DATALOSS:-}" ]]; then echo "dddd  sentinel"; else echo "cccc  sentinel"; fi ;;
  *"docker ps -a --filter"*) printf 'hola-dep1-app-1\tUp 5 minutes\n' ;;
  *"docker ps -a --format"*) [[ -n "${QS_UNINSTALL_LEFTOVER:-}" && -f "$QS_DIR/uninstall-ran" ]] && { echo hola-dep1-app-1; exit 0; }; exit 1 ;;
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
    export QUALIFY_REBOOT_GRACE=0 QUALIFY_REBOOT_TIMEOUT=3 QUALIFY_REBOOT_POLL=1 QUALIFY_REBOOT_RECOVERY=2 QUALIFY_REBOOT_SSH_WAIT=1
    export INSTALL_BACKOFF=0 QUALIFY_POLL_SECS=0 QUALIFY_LOG_DIR="$QS_DIR/logs" QUALIFY_ENV_OUT="$QS_DIR/hola-qualify.env" QUALIFY_FROM_CLI_BIN="$T/old-cli"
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
    # QS_OLD_QCONTAINER: the pre-hola#810 pick, "the first docker ps name match" (perturbation).
    if [[ -n "${QS_OLD_QCONTAINER:-}" ]]; then
      q_container() { Q_CTR=$(at_ssh "docker ps --filter 'name=hola-$1' --format '{{.Names}}' | head -1" | tr -d '\r\n '); Q_CTR_SVC=unknown; [[ -n "$Q_CTR" ]]; }
    fi
    # QS_STALE: a previous run left a QUALIFIED report at the same path.
    if [[ -n "${QS_STALE:-}" ]]; then echo '{"verdict":"QUALIFIED","phases":[{"cases":[{"critical":true,"result":"PASS"}]}]}' > "$QREPORT"; fi
    # QS_MQSTUB: every `mcp` case passes without a host; QS_MQSKIP names one that cannot be performed.
    if [[ -n "${QS_MQSTUB:-}" ]]; then
      for c in "${MCP_CASES[@]}"; do
        case "$c" in mcp-stack-up) f=mq_stack_up_case ;; *) f=${c//-/_}; f=mq_${f#mcp_} ;; esac
        if [[ "$c" == "${QS_MQSKIP:-}" ]]; then eval "$f() { Q_REASON='cannot be performed here'; return 77; }"
        elif [[ " ${QS_MQFAIL:-} " == *" $c "* ]]; then eval "$f() { Q_REASON='failed here'; return 1; }"
        else eval "$f() { q_create; }"; fi
      done
    fi
    # QS_MQREAL_FREEZE: with QS_MQSTUB, the real mcp-freeze-check runs (the stack-up path), its
    # image digest comparison aside. QS_TLS_UNVERIFIED: a CA is configured but nothing verifies.
    if [[ -n "${QS_MQREAL_FREEZE:-}" ]]; then
      source "$HERE/lib/mcp-qualify.sh"; mq_image_is() { :; }
      for c in "${MCP_CASES[@]}"; do
        case "$c" in mcp-freeze-check) continue ;; mcp-stack-up) f=mq_stack_up_case ;; *) f=${c//-/_}; f=mq_${f#mcp_} ;; esac
        eval "$f() { :; }"
      done
    fi
    if [[ -n "${QS_TLS_UNVERIFIED:-}" ]]; then tt_wait_trusted() { return 1; }; fi
    set +e
    # QS_ROOT: a throwaway checkout root and no --report, to see where a run writes by default.
    if [[ -n "${QS_ROOT:-}" ]]; then
      ROOT_DIR=$QS_ROOT; unset QUALIFY_LOG_DIR
      qualify_main --candidate cli-v0.11.0-rc.18 "$@"; exit
    fi
    qualify_main --candidate cli-v0.11.0-rc.18 --report "$QREPORT" "$@"
  ) > "$OUT" 2> "$QS_DIR/err.txt" || rc=$?
}
case_field() { jq -r --arg ph "$1" --arg id "$2" --arg f "$3" '.phases[] | select(.name==$ph) | .cases[] | select(.id==$id) | .[$f]' "$QREPORT" | head -1; }
case_detail() { jq -c --arg ph "$1" --arg id "$2" '.phases[] | select(.name==$ph) | .cases[] | select(.id==$id) | .detail' "$QREPORT"; }
verdict() { jq -r .verdict "$QREPORT"; }
reason_has() { [[ "$(case_field "$1" "$2" reason)" == *"$3"* ]]; } # <phase> <case-id> <substring>

FRESH_IDS="create ssh bootstrap stack-health authentik-ready trusted-tls browser-login catalog-browse install reach api-unauthenticated api-cross-origin grant-consent-required grant-applied isolation-platform isolation-peer api-underprivileged provider-gateway-scope stop start restart stack-restart post-stack-restart-reach host-reboot post-reboot-stack post-reboot-reach post-reboot-data post-reboot-login uninstall"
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

# 1b. hola#807: the provider install consents to EVERY contract backrest declares, and the
# Vaultwarden account is made through the current sign-up flow only.
check "full: backrest installed with backup@1 and restore@1" bash -c "grep -q -- '--grant backup@1 --grant restore@1' '$T/run-full/provider-installs'"
check "full: sign-up uses send-verification-email then finish" bash -c "grep -q '^send ' '$T/run-full/vw-calls' && grep -q '^finish ' '$T/run-full/vw-calls'"
check "full: survival is read through prelogin" bash -c "test \$(grep -c '^prelogin ' '$T/run-full/vw-calls') -ge 3"
check "full: no removed Vaultwarden endpoint was called" bash -c "! grep -q '^gone ' '$T/run-full/vw-calls'"
# hola#810: the stub lists backrest's yq sidecar first, as the rc.21 run saw it; the main
# (ingress) service is what the isolation cases probe and the token is read from.
check "full: isolation-peer probed the main services" reason_has fresh isolation-peer "neither main service (app, app)"
check "full: the contract token is read from the main service" reason_has fresh grant-applied "into its main service (app)"

# 2. browser-login failure
QS_FAIL_WEBCHECK=1 run_q login on --phase fresh
check "login: exit 1" test "$rc" = 1
check "login: NOT QUALIFIED" test "$(verdict)" = "NOT QUALIFIED"
check "login: browser-login FAIL" test "$(case_field fresh browser-login result)" = FAIL
check "login: reason is a failed sign-in" reason_has fresh browser-login "could not sign in"

# 2b. signed in, but a page does not fit a phone (vm-web-check exit 3): still a FAIL,
# reported as the layout failure it is, not as a failed sign-in.
QS_WEBCHECK_LAYOUT=1 run_q layout on --phase fresh
check "layout: browser-login FAIL" test "$(case_field fresh browser-login result)" = FAIL
check "layout: reason names the phone layout" reason_has fresh browser-login "does not fit a phone viewport"
check "layout: reason does not claim a failed sign-in" test "$(reason_has fresh browser-login "could not sign in" && echo yes)" != yes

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

# 8. data lost: after the update the database no longer knows the account (prelogin gives
# the unknown-address answer)
QS_VW_LOST_ON_UPDATE=1 run_q data on --phase update
check "data: FAIL" test "$(case_field update data-preserved result)" = FAIL
check "data: reason names prelogin" reason_has update data-preserved "prelogin reports kdfIterations 600000"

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

# 13. issue #716: host reboot, negative isolation/consent/auth, replacement-host recovery,
# catalog bundles. Each knob below makes ONE stub misbehave the way a regression would; the
# case must FAIL and the verdict must not be QUALIFIED (a test that cannot fail proves nothing).
check "full: fresh/provider-remove PASS (non-critical cleanup)" test "$(case_field fresh provider-remove result)/$(case_field fresh provider-remove critical)" = PASS/false
for id in $FRESH_IDS; do
  check "full: fresh/$id critical" test "$(case_field fresh "$id" critical)" = true
done
broken() { # <label> <phase> <case-id> <expected-result> <env assignment> [run_q args...]
  local label=$1 ph=$2 id=$3 want=$4 knob=$5; shift 5
  local -x "${knob%%=*}=${knob#*=}"
  run_q "$label" on "$@"
  check "$label: $id $want" test "$(case_field "$ph" "$id" result)" = "$want"
  check "$label: not QUALIFIED" test "$(verdict)" = "NOT QUALIFIED"
  check "$label: exit 1" test "$rc" = 1
}
broken noreboot fresh host-reboot FAIL QS_NOREBOOT=1 --phase fresh
check "noreboot: later cases not reached" test "$(case_field fresh post-reboot-stack result)" = SKIP
broken ipchange fresh host-reboot FAIL QS_REBOOT_IPCHANGE=1 --phase fresh
broken rbstack fresh post-reboot-stack FAIL QS_REBOOT_STACKDOWN=1 --phase fresh
broken rbdata fresh post-reboot-data FAIL QS_REBOOT_DATALOSS=1 --phase fresh
broken rblogin fresh post-reboot-login FAIL QS_FAIL_WEBCHECK_AFTER_REBOOT=1 --phase fresh
check "rblogin: the failure is the login alone (reach does not use the web check)" test "$(case_field fresh post-reboot-reach result)" = PASS
broken authopen fresh api-unauthenticated FAIL QS_AUTH_OPEN=1 --phase fresh
broken originopen fresh api-cross-origin FAIL QS_ORIGIN_OPEN=1 --phase fresh
broken consent fresh grant-consent-required FAIL QS_CONSENT_BYPASS=1 --phase fresh
broken nogrant fresh grant-applied FAIL QS_NOGRANT=1 --phase fresh
broken notoken fresh grant-applied FAIL QS_NOTOKEN=1 --phase fresh
broken isoleak fresh isolation-platform FAIL QS_ISOLATION_LEAK=1 --phase fresh
broken holaleak fresh isolation-peer FAIL QS_HOLA_LEAK=1 --phase fresh
broken nocontrol fresh isolation-platform FAIL QS_NOCONTROL=1 --phase fresh
broken tokopen fresh api-underprivileged FAIL QS_TOKEN_OPEN=1 --phase fresh
broken gwopen fresh provider-gateway-scope FAIL QS_GATEWAY_OPEN=1 --phase fresh
# a gateway that 404s EVERYTHING (its contract route included) is not proven scoped by its 404s
broken gwclosed fresh provider-gateway-scope FAIL QS_GATEWAY_CLOSED=1 --phase fresh
# a refusal by the ELEVATED-permission gate is not the grant-consent refusal the case names
broken consentelev fresh grant-consent-required FAIL QS_CONSENT_ELEVATED=1 --phase fresh
# hola#807: a consented install must have EVERY declared contract granted, not only backup@1
broken norestore fresh grant-applied FAIL QS_NORESTOREGRANT=1 --phase fresh
check "norestore: reason names restore@1" reason_has fresh grant-applied "restore@1 as granted"
# a consent refusal is answered from the request alone: fail fast with the server's message,
# never retry it (the 2026-12-24 run retried it three times)
broken undeclared fresh grant-applied FAIL "QS_PROVIDER_DECLARES=backup@1 restore@1 extra@1" --phase fresh
check "undeclared: reason carries the server's refusal" reason_has fresh grant-applied "requires consent for privileged access it declares: extra@1"
check "undeclared: the refused install is not retried" test "$(grep -c -- '--grant' "$T/run-undeclared/provider-installs")" = 1
# Vaultwarden configured to MAIL the sign-up token (204): the seed fails and says why
broken vwmailed fresh host-reboot FAIL QS_VW_MAILED=1 --phase fresh
check "vwmailed: reason names the 204" reason_has fresh host-reboot "send-verification-email answered HTTP 204"
broken vwmailedup update seed-sentinels FAIL QS_VW_MAILED=1 --phase update
# an empty deployment listing on both sides of the refused install proves no record was left
ACTION_TIMEOUT=1 QS_LIST_DOWN=1 run_q listdown on --phase fresh   # every status poll fails fast too
check "listdown: grant-consent-required FAIL" test "$(case_field fresh grant-consent-required result)" = FAIL
check "listdown: reason names the listing" bash -c "case '$(case_field fresh grant-consent-required reason)' in *'could not list deployments'*) exit 0;; *) exit 1;; esac"
# platform isolation is proven by ADDRESS as well as by name: a name probe passes on a DNS miss
broken isoipleak fresh isolation-platform FAIL QS_ISOLATION_IPLEAK=1 --phase fresh
broken noplatformip fresh isolation-platform FAIL QS_NO_PLATFORM_IPS=1 --phase fresh
check "gwopen: provider-remove is non-critical cleanup" test "$(case_field fresh provider-remove critical)" = false

# the peer-isolation case needs a second deployment to probe; with only the provider and one
# app present the stub reports a peer leak when asked to
QS_PEER_LEAK=1 run_q peerleak on --phase fresh
check "peerleak: isolation-peer FAIL" test "$(case_field fresh isolation-peer result)" = FAIL
check "peerleak: not QUALIFIED" test "$(verdict)" = "NOT QUALIFIED"

# hola#810 (1): the main service, never "the first docker ps match". The stub lists backrest's
# yq sidecar first, as the rc.21 run saw it; the full run above passed with it there.
# perturbation: the old pick selects the sidecar and reproduces the field failure
broken oldpick fresh isolation-peer FAIL QS_OLD_QCONTAINER=1 --phase fresh
check "oldpick: the field reason (no port to probe)" reason_has fresh isolation-peer "exposes no address and port to probe"
check "oldpick: it probed the sidecar" reason_has fresh isolation-peer "hola-dep-prov-backrest-hola-autowire-1"
# no container carries the routing alias: refuse to guess
broken noalias fresh grant-applied FAIL QS_NO_ALIAS=1 --phase fresh
check "noalias: reason says the main service cannot be told apart" reason_has fresh grant-applied "none of dep-prov's containers carry its routing alias"
check "noalias: isolation-platform FAIL too" test "$(case_field fresh isolation-platform result)" = FAIL
# a SIDECAR on the shared network is a breach too (the old check looked at one container each)
broken sidecarleak fresh isolation-peer FAIL QS_SIDECAR_LEAK=1 --phase fresh
check "sidecarleak: reason names the sidecar" reason_has fresh isolation-peer "hola-dep-prov-backrest-hola-autowire-1 is attached to the hola network"

# hola#810 (2): a failing `hola uninstall` is reported in the CLI's own words, the host is still
# checked, and the server/Traefik/web logs of the failure are kept (scrubbed).
broken un404 fresh uninstall FAIL QS_UNINSTALL_404=1 --phase fresh
check "un404: reason quotes the CLI" reason_has fresh uninstall "hola uninstall exited 1: Deployment not found: dep1"
check "un404: reason says the DELETE was sent" reason_has fresh uninstall "after the DELETE was sent"
check "un404: reason reports the host" reason_has fresh uninstall "no containers were left behind"
check "un404: not the misleading old reason" bash -c "! grep -q 'uninstall left containers behind' '$QREPORT'"
for svc in server traefik web; do
  check "un404: $svc log kept" test -s "$QS_DIR/logs/fresh/uninstall-$svc.log"
  check "un404: the report points at the $svc log" reason_has fresh uninstall "$QS_DIR/logs/fresh/uninstall-$svc.log"
done
check "un404: kept logs are scrubbed" bash -c "grep -q 'Bearer <redacted:HOLA_API_KEY>' '$QS_DIR/logs/fresh/uninstall-server.log' && ! grep -q no-key '$QS_DIR/logs/fresh/uninstall-server.log'"
UNINSTALL_TIMEOUT=1 QS_UNINSTALL_LEFTOVER=1 broken unboth fresh uninstall FAIL QS_UNINSTALL_404=1 --phase fresh
check "unboth: reason has the CLI error" reason_has fresh uninstall "Deployment not found: dep1"
check "unboth: and the leftover containers" reason_has fresh uninstall "containers left behind: hola-dep1-app-1"
UNINSTALL_TIMEOUT=1 broken unleft fresh uninstall FAIL QS_UNINSTALL_LEFTOVER=1 --phase fresh
check "unleft: a clean CLI exit with leftovers says so" reason_has fresh uninstall "after a successful uninstall: hola-dep1-app-1"
check "unleft: logs kept" test -s "$QS_DIR/logs/fresh/uninstall-server.log"
# hola#811: the fixed CLI exits 0 on a resent DELETE it confirmed; the case passes on that exit
# only because the host is still checked, which the leftover variant proves.
QS_UNINSTALL_RESENT=1 run_q unresent on --phase fresh
check "unresent: uninstall passes" test "$(case_field fresh uninstall result)" = PASS
check "unresent: the stub took the resent path" grep -q "already removed" "$QS_DIR/logs/fresh/uninstall.log"
check "unresent: the note is logged" grep -q "already removed when its DELETE was answered 404" "$QS_DIR/err.txt"
UNINSTALL_TIMEOUT=1 QS_UNINSTALL_LEFTOVER=1 broken unresentleft fresh uninstall FAIL QS_UNINSTALL_RESENT=1 --phase fresh
check "unresentleft: a 0 exit does not hide leftovers" reason_has fresh uninstall "after a successful uninstall: hola-dep1-app-1"
check "full: a clean uninstall keeps no failure logs" test ! -e "$T/run-full/logs/fresh/uninstall-server.log"

# the reboot cases are real in the dry run too (listed, never executed)
run_q dry on --phase full --dry-run
check "dry: full lists host-reboot" bash -c "grep -q host-reboot '$QS_DIR/out.txt' '$QREPORT' 2>/dev/null"

# recovery phase (replacement host): everything the stubs can express passes, and the case
# that needs an off-host restic repo is a critical SKIP, so the phase alone NEVER qualifies.
run_q rec on --phase recovery
check "rec: trustedTls true" test "$(jq -r .trustedTls "$QREPORT")" = true
check "recovery: exit 1 (blocking skip)" test "$rc" = 1
check "recovery: NOT QUALIFIED" test "$(verdict)" = "NOT QUALIFIED"
for id in source-create source-bootstrap source-ready source-seed source-backup source-destroyed replacement-create replacement-prepare platform-restore restored-platform restored-secrets restored-sso restored-apps; do
  check "recovery: $id PASS+critical" test "$(case_field recovery "$id" result)/$(case_field recovery "$id" critical)" = PASS/true
done
check "recovery: backup-provider-restore is a critical SKIP" test "$(case_field recovery backup-provider-restore result)/$(case_field recovery backup-provider-restore critical)" = SKIP/true
check "recovery: the SKIP names what is blocking" bash -c "case '$(case_field recovery backup-provider-restore reason)' in *owner*) exit 0;; *) exit 1;; esac"
check "recovery: source VM destroyed before restore" test "$(case_field recovery source-destroyed result)" = PASS
check "recovery: report holds no pve secret" bash -c "! grep -q pve-secret-value-123 '$QREPORT'"
check "recovery: report holds no seeded token" bash -c "! grep -rq tokenvalue123456 '$QS_DIR/logs' '$QREPORT'"
# hola#646: the timestamps and RPO/RTO are structured detail on their cases, not only reason text.
check "recovery: source-backup detail has t_backup" bash -c "jq -e '.t_backup | type == \"number\" and . > 0' <<<'$(case_detail recovery source-backup)' >/dev/null"
check "recovery: source-destroyed detail has t_destroy and rpoSeconds = t_destroy - t_backup" \
  bash -c "jq -e '(.t_destroy | type == \"number\") and .rpoSeconds == (.t_destroy - .t_backup) and .rpoSeconds >= 0' <<<'$(case_detail recovery source-destroyed)' >/dev/null"
check "recovery: restored-sso detail has t_platform_sso and its RTO" \
  bash -c "jq -e '(.t_platform_sso | type == \"number\") and .rtoSecondsPlatformSso == (.t_platform_sso - .t_destroy) and .rtoSecondsPlatformSso >= 0' <<<'$(case_detail recovery restored-sso)' >/dev/null"
check "recovery: restored-apps detail has t_apps and its RTO" \
  bash -c "jq -e '(.t_apps | type == \"number\") and .rtoSecondsApps == (.t_apps - .t_destroy) and .t_apps >= .t_destroy' <<<'$(case_detail recovery restored-apps)' >/dev/null"
check "recovery: the RTO anchors agree across cases" \
  test "$(case_detail recovery source-destroyed | jq -r '.t_destroy // "none"')" = "$(case_detail recovery restored-apps | jq -r '.t_destroy // "absent"')"
check "recovery: restored-apps records the stale record it checked" \
  test "$(case_detail recovery restored-apps | jq -r '.staleRecord | "\(.id)/\(.status)/\(.uninstalled)"')" = dep1/stopped/true
check "recovery: the reasons stay human-readable" reason_has recovery restored-apps "RTO "
check "recovery: the provider SKIP points at the manual drill" reason_has recovery backup-provider-restore "docs/release/qualification/RECOVERY_DRILL.md"
# hola#646: the source stack is stopped with scripts/down.sh, as the runbook says, never a bare compose stop.
check "recovery: the stack is stopped with scripts/down.sh on both hosts" test "$(grep -c 'scripts/down.sh' "$QS_DIR/ssh-calls")" = 2
check "recovery: no bare docker compose stop" bash -c "! grep -q 'docker compose stop' '$QS_DIR/ssh-calls'"
check "recovery: the stale record was uninstalled through the CLI" grep -q "uninstall dep1 --yes" "$QS_DIR/bun-calls"
# hola#646: a stale record that still claims to run is the DR section 5 claim failing, not a pass.
QS_STALE_STATUS=running run_q recstale on --phase recovery
check "recstale: a running stale record FAILs restored-apps" test "$(case_field recovery restored-apps result)" = FAIL
check "recstale: the reason names the status" reason_has recovery restored-apps "reads 'running' after the platform restore"
check "recstale: nothing was uninstalled" bash -c "! grep -q 'uninstall dep1' '$QS_DIR/bun-calls'"
check "recstale: the status is on the row" test "$(case_detail recovery restored-apps | jq -r .staleRecord.status)" = running
QS_STALE_STATUS=error run_q recstaleerr on --phase recovery
check "recstaleerr: an error stale record is what the runbook expects" test "$(case_field recovery restored-apps result)" = PASS
# hola#646: a failed uninstall of the stale record is no longer ignored.
QS_UNINSTALL_404=1 run_q recunfail on --phase recovery
check "recunfail: a failed stale uninstall FAILs restored-apps" test "$(case_field recovery restored-apps result)" = FAIL
check "recunfail: the reason quotes the CLI" reason_has recovery restored-apps "could not uninstall the stale record dep1: hola uninstall exited 1: Deployment not found: dep1"
check "recunfail: the app was not reinstalled over it" test "$(grep -c ' install vaultwarden' "$QS_DIR/bun-calls")" = 1
QS_RESTORE_DATALOSS=1 run_q recloss on --phase recovery
check "recovery: lost app data FAILs restored-apps" test "$(case_field recovery restored-apps result)" = FAIL
check "recovery: lost app data not QUALIFIED" test "$(verdict)" = "NOT QUALIFIED"
QS_RECOVERY_ENVDRIFT=1 run_q recenv on --phase recovery
check "recovery: drifted .env FAILs restored-secrets" test "$(case_field recovery restored-secrets result)" = FAIL
QS_FAIL_WEBCHECK_RECOVERY=1 run_q recweb on --phase recovery
check "recovery: dead login on the replacement is not a pass" test "$(verdict)" = "NOT QUALIFIED"
QS_NOAKUSER=1 run_q recsso on --phase recovery
check "recovery: missing Authentik user FAILs restored-sso" test "$(case_field recovery restored-sso result)" = FAIL
QS_REPLACEMENT_IP=203.0.113.77 run_q recip on --phase recovery
check "recovery: a replacement on another address is a SKIP, not a pass" test "$(case_field recovery replacement-create result)" = SKIP
check "recovery: address mismatch not QUALIFIED" test "$(verdict)" = "NOT QUALIFIED"
check "recovery: later critical cases are not reached" test "$(case_field recovery restored-apps result)" = SKIP
check "recovery: trustedTls true from the source host, before the restore" test "$(jq -r .trustedTls "$QREPORT")" = true

# the report's trustedTls of a recovery-only run (no `trusted-tls` case there)
run_q recnoca off --phase recovery
check "recnoca: trustedTls false" test "$(jq -r .trustedTls "$QREPORT")" = false
QS_TLS_UNVERIFIED=1 run_q recbadca on --phase recovery
check "recbadca: trustedTls false, restored-platform FAIL" test "$(jq -r .trustedTls "$QREPORT")/$(case_field recovery restored-platform result)" = false/FAIL

# arg validation
run_q badphase on --phase nonsense
check "args: bad --phase exits 2" test "$rc" = 2
run_q badbundle on --phase catalog --bundles 'bad bundle!'
check "args: bad --bundles exits 2" test "$rc" = 2
run_q badpin on --phase catalog --bundles 'vaultwarden=sha256:short'
check "args: short digest pin exits 2" test "$rc" = 2
# an empty list would run a catalog phase that installs nothing and still qualifies
run_q emptybundles on --phase catalog --bundles ,
check "args: an empty --bundles list exits 2" test "$rc" = 2
# a glob is refused, never expanded against the cwd (here a file named like a bundle)
mkdir -p "$T/globcwd" && touch "$T/globcwd/vaultwarden"
pushd "$T/globcwd" >/dev/null
run_q globbundle on --phase catalog --bundles 'vaultwar*'
popd >/dev/null
check "args: a glob in --bundles exits 2" test "$rc" = 2

# catalog phase: install, route, remove each pinned bundle; the digest lands in the row
CATALOG_OUT=$(mktemp -d)
run_q catalog on --phase catalog --bundles vaultwarden
check "catalog: exit 0" test "$rc" = 0
check "catalog: QUALIFIED" test "$(verdict)" = QUALIFIED
for id in bundle-install:vaultwarden bundle-route:vaultwarden bundle-remove:vaultwarden; do
  check "catalog: $id PASS+critical" test "$(case_field catalog "$id" result)/$(case_field catalog "$id" critical)" = PASS/true
done
check "catalog: digest recorded on the row" test "$(case_detail catalog bundle-install:vaultwarden | jq -r .bundle.digest)" = sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
check "catalog: version recorded" test "$(case_detail catalog bundle-install:vaultwarden | jq -r .bundle.version)" = 1.2.3
QS_NODIGEST=1 run_q nodigest on --phase catalog --bundles vaultwarden
check "catalog: no digest FAILs the install" test "$(case_field catalog bundle-install:vaultwarden result)" = FAIL
check "catalog: no digest not QUALIFIED" test "$(verdict)" = "NOT QUALIFIED"
run_q pinok on --phase catalog --bundles vaultwarden@1.2.3=sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
check "catalog: matching pin QUALIFIED" test "$(verdict)" = QUALIFIED
run_q pinbad on --phase catalog --bundles vaultwarden=sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb
check "catalog: digest mismatch FAILs" test "$(case_field catalog bundle-install:vaultwarden result)" = FAIL
check "catalog: digest mismatch not QUALIFIED" test "$(verdict)" = "NOT QUALIFIED"
run_q verbad on --phase catalog --bundles vaultwarden@9.9.9
check "catalog: version mismatch FAILs" test "$(case_field catalog bundle-install:vaultwarden result)" = FAIL
rmdir "$CATALOG_OUT"

# 11. the `mcp` phase (spec 002, slice 07): only when named, its own report, --keep
MCP_IDS=$(MCP_ENV_FILE="$T/none.env" bash -c 'set +e; source "$1/vm-qualify" 2>/dev/null; printf "%s " "${MCP_CASES[@]}"' _ "$HERE")
PLAN_IDS=$(awk '/^### The `mcp` phase case list/{f=1;next} /^###/{f=0} f' "$HERE/../specs/002-mcp-aggregation/plan.md" | sed -n 's/^| `\(mcp-[a-z0-9-]*\)`.*/\1/p' | paste -sd' ' -)
check "mcp: the harness's cases are exactly the plan's" test "${MCP_IDS% }" = "$PLAN_IDS"
run_q mcpdry on --phase mcp --dry-run
check "mcp: dry run is accepted" test "$rc" = 1
check "mcp: dry run lists exactly the case ids" test "$(jq -r '[.phases[].cases[].id] | join(" ")' "$QREPORT")" = "$PLAN_IDS"
check "mcp: only the mcp phase" test "$(jq -r '[.phases[].name] | join(",")' "$QREPORT")" = mcp
for ph in all full; do
  run_q "mcpnot$ph" on --phase "$ph" --dry-run
  check "mcp: not in --phase $ph" test "$(jq '[.phases[] | select(.name == "mcp")] | length' "$QREPORT")" = 0
done
QS_PROXMOX_URL="" run_q mcpblocked on --phase mcp
check "mcp: missing PROXMOX_* exits 3" test "$rc" = 3
check "mcp: blockedReason names it" bash -c "jq -r .blockedReason '$QREPORT' | grep -q PROXMOX_API_URL"
QS_MQSTUB=1 run_q mcpok on --phase mcp
check "mcp: every case passing is QUALIFIED" test "$rc/$(verdict)" = 0/QUALIFIED
check "mcp: teardown case is not critical" test "$(case_field mcp mcp-teardown critical)" = false
QS_MQSTUB=1 QS_MQSKIP=mcp-prm-https run_q mcpskip on --phase mcp
check "mcp: an unperformable case is a critical SKIP" test "$(case_field mcp mcp-prm-https result)/$(case_field mcp mcp-prm-https critical)" = SKIP/true
check "mcp: and the verdict is NOT QUALIFIED" test "$rc/$(verdict)" = "1/NOT QUALIFIED"
check "mcp: a SKIP keeps no container logs" test "$(jq '[.phases[].cases[] | select(has("evidence"))] | length' "$QREPORT")" = 0 -a ! -e "$QS_DIR/logs/mcp/evidence"
check "mcp: a passing run keeps no container logs" bash -c "test \"\$(jq '[.phases[].cases[] | select(has(\"evidence\"))] | length' '$T/run-mcpok/report.json')\" = 0 && test ! -e '$T/run-mcpok/logs/mcp/evidence'"
# A FAILed case keeps authentik-server's, authentik-worker's and hola-server's logs over its window,
# scrubbed, and the report lists them on that case's row (the rc.28 run kept no Authentik log).
QS_MQSTUB=1 QS_MQFAIL="mcp-prm-https mcp-isolation-roundtrip" run_q mcpfail on --phase mcp
check "mcpfail: NOT QUALIFIED" test "$rc/$(verdict)" = "1/NOT QUALIFIED"
for id in mcp-prm-https mcp-isolation-roundtrip; do
  check "mcpfail: $id lists the three logs" test "$(jq -r --arg id "$id" '.phases[].cases[] | select(.id == $id) | [.evidence[] | "\(.container):\(.status)"] | join(",")' "$QREPORT")" = "authentik-server:saved,authentik-worker:saved,hola-server:saved"
  for c in authentik-server authentik-worker hola-server; do
    p=$(jq -r --arg id "$id" --arg c "$c" '.phases[].cases[] | select(.id == $id) | .evidence[] | select(.container == $c) | .path' "$QREPORT")
    check "mcpfail: $id/$c kept under the log directory" test "$p" = "mcp/evidence/$id/$c.log" -a -s "$QS_DIR/logs/$p"
    # The stubbed phase renders no .env of its own: the key is the one the VM's .env holds.
    check "mcpfail: $id/$c holds no admin key" bash -c "! grep -qF originalkey123456 '$QS_DIR/logs/$p'"
    check "mcpfail: $id/$c redacted by name" grep -qF '<redacted:HOLA_API_KEY>' "$QS_DIR/logs/$p"
  done
done
check "mcpfail: only the failed cases keep logs" test "$(jq -r '[.phases[].cases[] | select(has("evidence")) | .id] | join(" ")' "$QREPORT")" = "mcp-prm-https mcp-isolation-roundtrip"
check "mcpfail: the logs are asked for a bounded window" test "$(grep -cE '^\{ docker logs --timestamps --since [0-9]+ --until [0-9]+ (authentik-server|authentik-worker|hola-server) 2>&1' "$QS_DIR/ssh-calls")" = 6
check "mcpfail: and cut to a bounded length" bash -c "grep -F 'docker logs --timestamps' '$QS_DIR/ssh-calls' | grep -vq 'tail -n [0-9]' && exit 1 || exit 0"
QS_MQSTUB=1 QS_MQFAIL=mcp-bounds QS_EV_NOAUTHENTIK=1 run_q mcpfailnoak on --phase mcp
check "mcpfailnoak: a container Docker cannot read is listed as such" test "$(jq -r '.phases[].cases[] | select(.id == "mcp-bounds") | [.evidence[] | "\(.container):\(.status)"] | join(",")' "$QREPORT")" = "authentik-server:docker-logs-failed,authentik-worker:docker-logs-failed,hola-server:saved"
# the report's trustedTls of an mcp-only run: true only when the CA is configured AND verifies
MQ_FROZEN=$(jq -r .candidate.tag "$HERE/../specs/002-mcp-aggregation/qualification/freeze.json")
QS_MQREAL_FREEZE=1 run_q mcptls on --phase mcp --candidate "$MQ_FROZEN"
check "mcptls: the real freeze check passes" test "$rc/$(case_field mcp mcp-freeze-check result)" = 0/PASS
check "mcptls: trustedTls true" test "$(jq -r .trustedTls "$QREPORT")" = true
check "mcptls: no case added" test "$(jq -r '[.phases[].cases[].id] | join(" ")' "$QREPORT")" = "$PLAN_IDS"
QS_MQREAL_FREEZE=1 run_q mcpnoca off --phase mcp --candidate "$MQ_FROZEN"
check "mcpnoca: trustedTls false" test "$(case_field mcp mcp-freeze-check result)/$(jq -r .trustedTls "$QREPORT")" = PASS/false
QS_MQREAL_FREEZE=1 QS_TLS_UNVERIFIED=1 run_q mcpbadca on --phase mcp --candidate "$MQ_FROZEN"
check "mcpbadca: trustedTls false" test "$(case_field mcp mcp-freeze-check result)/$(jq -r .trustedTls "$QREPORT")" = PASS/false
check "mcpbadca: the trace says why" grep -q "trustedTls stays false: TLS to .* does not verify" "$QS_DIR/err.txt"
QS_MQSTUB=1 run_q mcpkeep on --phase mcp --keep
check "keep: teardown recorded kept" test "$(jq -r '.phases[0].teardown.action' "$QREPORT")" = kept
check "keep: no VM destroyed" test ! -e "$QS_DIR/destroyed"
check "keep: says how to destroy it" bash -c "jq -r '.phases[0].teardown.detail' '$QREPORT' | grep -q 'bin/vm-destroy --vmid 4242'"
rm -rf "$T/repo" && mkdir -p "$T/repo/docs/release/qualification"
QS_MQSTUB=1 run_q mcprecord on --phase mcp --report "$T/repo/docs/release/qualification/mcp.json"
check "mcp: refuses a report under docs/release/qualification/" test "$rc" = 2
check "mcp: and writes nothing there" test ! -e "$T/repo/docs/release/qualification/mcp.json"
check "mcp: refused before any VM" test ! -e "$QS_DIR/created"
# the default report directory is its own, never the release gate's
mkdir -p "$T/root"
QS_ROOT="$T/root" run_q mcpdefault on --phase mcp --dry-run
check "mcp: default report is logs/vm-qualify-mcp/" test -f "$T/root/logs/vm-qualify-mcp/report.json"
check "mcp: never the release gate's log directory" test ! -e "$T/root/logs/vm-qualify"
if bash "$HERE/lib/mcp-qualify.selftest.sh" >/dev/null 2>&1; then ok; else bad "mcp-qualify.selftest.sh"; fi

# 12. the existing suites are untouched
if bash "$HERE/lib/untrusted-golden.selftest.sh" >/dev/null 2>&1; then ok; else bad "untrusted-golden.selftest.sh"; fi

echo "vm-qualify selftest: $PASS passed, $FAIL failed"
[[ "$FAIL" == 0 ]]
