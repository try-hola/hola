#!/usr/bin/env bash
# Self-test for bin/lib/mcp-qualify.sh (the `mcp` phase of bin/vm-qualify, spec 002 slice 07).
# Each case function runs against a fake host (mcp-qualify.fake-host.py): first with one
# behaviour made wrong per perturbation, where the case must FAIL, then healthy, where it
# must pass and leave the state the next case starts from. No VM, no network, no Docker.
# Run: bash bin/lib/mcp-qualify.selftest.sh [-v]   (exit 0 = all checks pass)
# Variables set here are read by the sourced harness.
# shellcheck disable=SC2034

set -euo pipefail
HERE=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
VERBOSE=0; [[ "${1:-}" != -v ]] || VERBOSE=1
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
mkdir -p "$T/path" "$T/bin" "$T/state" "$T/ca" "$T/leaf"
PASS=0; FAIL=0
ok() { PASS=$((PASS+1)); }
bad() { FAIL=$((FAIL+1)); echo "FAIL: $*" >&2; }

export MCP_ENV_FILE="$T/none.env" VM_TEST_CA_DIR="$T/ca" QS_FAKE="$HERE/mcp-qualify.fake-host.py"
# shellcheck source=/dev/null
source "$HERE/../vm-qualify"

cat > "$T/path/bun" <<'STUB'
#!/usr/bin/env bash
case "$*" in
  *mcp-oauth.mjs*) exec python3 -I "$QS_FAKE" oauth ;;
  "add --exact "*) [[ "${QS_BUG:-}" != sdk-install-fails ]] ;;
  *) echo "selftest bun stub: $*" >&2; exit 1 ;;
esac
STUB
printf '#!/usr/bin/env bash\ncase "$1" in issue) echo "%s" ;; spki) echo spki ;; esac\n' "$T/leaf" > "$T/bin/vm-test-ca"
echo cert > "$T/leaf/cert.pem"; echo key > "$T/leaf/key.pem"; echo ca > "$T/ca/ca.pem"
chmod +x "$T/path/bun" "$T/bin/vm-test-ca"
export PATH="$T/path:$PATH"

export MCP_FREEZE_FILE="$ROOT_DIR/specs/002-mcp-aggregation/qualification/freeze.json"
CANDIDATE=$(jq -r .candidate.tag "$MCP_FREEZE_FILE")
BIN_DIR="$T/bin"
MCP_WAIT_SECS=1 MCP_REVOKE_BOUND_MS=1500

# The primitives the cases use, pointed at the fake.
fake() { python3 -I "$QS_FAKE" "$@"; }
at_cli() { fake cli "$@"; }
at_ssh() { fake ssh "$@"; }
mq_client() { fake client "$@"; }
q_ak_api() { fake ak "$@"; }
curl() { fake curl "$@"; }
at_install() {
  local out; AT_DEPLOY_ID=""; AT_APP_URL=""; AT_SKIP_REASON=""
  out=$(fake install "$1" "${AT_INSTALL_EXTRA[@]}") || return 1
  AT_DEPLOY_ID=$(sed -n 1p <<<"$out"); AT_APP_URL=$(sed -n 2p <<<"$out")
}
sleep() { local n=${1%.*}; echo $(( $(cat "$QS_STATE.clock" 2>/dev/null || echo 0) + ${n:-0} )) > "$QS_STATE.clock"; }
mq_until() { shift; local i; for i in 1 2 3; do "$@" && return 0; done; return 1; }
q_retry() { shift; Q_REASON=""; "$@"; }
tt_enabled() { [[ "${QS_BUG:-}" != no-ca ]]; }
tt_node_tls_env() { echo QS_TLS=1; }
tt_wait_trusted() { [[ "${QS_BUG:-}" != tls-unverified ]]; }
tt_curl_tls() { :; }
q_create() { [[ "${QS_BUG:-}" != create-fails ]] || { Q_REASON="vm-create failed"; return 1; }; VMID=4242; }
q_wait_ssh() { IP=203.0.113.9; DOMAIN_BASE=apps.test; DASHBOARD_URL=https://apps.test; AUTH_URL=https://auth.apps.test; }
q_fresh_bootstrap() { [[ "${QS_BUG:-}" != bootstrap-fails ]] || { Q_REASON="bootstrap failed"; return 1; }; }
q_trust_traefik() { :; }
q_verify_stack() { [[ "${QS_BUG:-}" != stack-down ]] || { Q_REASON="stack down"; return 1; }; }
q_authentik_ready() { :; }
q_update() { [[ "${QS_BUG:-}" != update-fails ]] || { Q_REASON="update failed"; return 1; }; }
q_api_code() { echo 200; }
at_http_code() { fake http "$1"; }

export QS_STATE="$T/state/host.json" QS_API_KEY="selftest-dashboard-key-0123456789"
LOG_DIR="$T/logs"; MQ_DIR="$LOG_DIR/mcp"; mkdir -p "$MQ_DIR"; MQ_SEC="$T/sec"; mkdir -p "$MQ_SEC"
API_KEY=$QS_API_KEY; PROBE_IMAGE=alpine:3.20
qr_init "$T/report.json" "$CANDIDATE" "" >/dev/null 2>&1 || true

# The fake host models the real one: the SSH user is not root, so a write under /etc/docker
# fails unless it goes through sudo (q_ssh_root). Checked here so the model cannot quietly
# become root again, which is how a bare write under /etc/docker once passed every case.
export QS_BUG=""
if fake ssh "mkdir -p /etc/docker/certs.d/probe:1 && cat > /etc/docker/certs.d/probe:1/ca.crt" </dev/null 2>/dev/null; then
  bad "the fake host let an unprivileged write under /etc/docker through"; else ok; fi
if fake ssh "sudo -n mkdir -p /etc/docker/certs.d/probe:1 && cat > /etc/docker/certs.d/probe:1/ca.crt" </dev/null 2>/dev/null; then
  bad "the fake host let the unprivileged half of a sudo command line write under /etc/docker"; else ok; fi
if q_ssh_root "sh -c 'mkdir -p /etc/docker/certs.d/probe:1 && cat > /etc/docker/certs.d/probe:1/ca.crt'" </dev/null 2>/dev/null; then
  ok; else bad "q_ssh_root could not write under /etc/docker on the fake host"; fi
if QS_BUG=sudo-denied q_ssh_root "sh -c 'mkdir -p /etc/docker/certs.d/probe:1'" </dev/null 2>/dev/null; then
  bad "the fake host's sudo-denied still let q_ssh_root write"; else ok; fi
rm -f "$QS_STATE"

# The fake host models the server's catalog lookup: an install finds an app only in the one source
# it names, the built-in `hola` when it names none. Checked here so a fixture install that leaves
# out --source fails as it does on a real host (the rc.22 run's APP_NOT_FOUND), and so does a
# blanket --source on an app that only the built-in catalog lists.
fake ssh "docker exec hola-server rm -rf /tmp/push && docker exec -w /tmp/push hola-server oras push registry.apps.test:5443/fixture-a:1.0.0 manifest.json compose.yaml" >/dev/null
fake ssh "cat > /tmp/mcpq/catalog/catalog.json" <<<'{"apps":[{"id":"fixture-a","versions":[{"version":"1.0.0","refs":{"oci":"registry.apps.test:5443/fixture-a:1.0.0"}}]}]}'
fake cli source add probe --url https://registry.apps.test:5444/catalog.json --allow-registry 'registry.apps.test:5443/*' >/dev/null
fake cli source add unallowed --url https://registry.apps.test:5444/catalog.json >/dev/null
if fake install fixture-a@1.0.0 --name probe-a >/dev/null 2>"$T/probe.err"; then
  bad "the fake host installed an app from the built-in catalog that only a custom source lists"
elif grep -q APP_NOT_FOUND "$T/probe.err"; then ok; else bad "the fake host's refusal is not APP_NOT_FOUND: $(cat "$T/probe.err")"; fi
if fake install fixture-a@1.0.0 --name probe-a --source probe >/dev/null 2>&1; then ok; else
  bad "the fake host refused an install from the custom source that lists the app"; fi
if fake install fixture-a@1.0.0 --name probe-b --source unallowed >/dev/null 2>&1; then
  bad "the fake host pulled a bundle from a registry its source did not allow"; else ok; fi
if fake install fixture-a@1.0.1 --name probe-b --source probe >/dev/null 2>&1; then
  bad "the fake host installed a version the source does not list"; else ok; fi
if fake install omnigraph@0.2.0 --name probe-og --source probe >/dev/null 2>&1; then
  bad "the fake host installed a built-in app from a custom source that does not list it"; else ok; fi
if fake install omnigraph@0.2.0 --name probe-og --source nosuch >/dev/null 2>&1; then
  bad "the fake host installed from a source that was never added"; else ok; fi
if fake install omnigraph@0.2.0 --name probe-og >/dev/null 2>&1; then ok; else
  bad "the fake host refused a built-in app from the built-in catalog"; fi
# The single-instance guard: a second copy of an app whose bundle does not declare multiInstance is
# refused at preflight unless --allow-multiple; one whose pushed manifest declares it is admitted.
if fake install fixture-a@1.0.0 --name probe-c --source probe >/dev/null 2>"$T/probe.err"; then
  bad "the fake host installed a second copy of a single-instance app"
elif grep -q 'single-instance' "$T/probe.err"; then ok; else bad "the fake host's refusal does not name the guard: $(cat "$T/probe.err")"; fi
fake ssh "mkdir -p /tmp/mcpq/bundles/fixture-a-1.0.1 && cat > /tmp/mcpq/bundles/fixture-a-1.0.1/manifest.json" <<<'{"multiInstance":true}'
fake ssh "docker exec hola-server rm -rf /tmp/push && docker exec -w /tmp/push hola-server oras push registry.apps.test:5443/fixture-a:1.0.1 manifest.json compose.yaml" >/dev/null
fake ssh "cat > /tmp/mcpq/catalog/catalog.json" <<<'{"apps":[{"id":"fixture-a","versions":[{"version":"1.0.0","refs":{"oci":"registry.apps.test:5443/fixture-a:1.0.0"}},{"version":"1.0.1","refs":{"oci":"registry.apps.test:5443/fixture-a:1.0.1"}}]}]}'
fake cli refresh >/dev/null
if fake install fixture-a@1.0.1 --name probe-d --source probe >/dev/null 2>&1; then ok; else
  bad "the fake host refused a second copy of an app whose manifest declares multiInstance"; fi
if fake install omnigraph@0.2.0 --name probe-og2 >/dev/null 2>&1; then
  bad "the fake host installed a second copy of a built-in single-instance app"; else ok; fi
if fake install omnigraph@0.2.0 --name probe-og2 --allow-multiple >/dev/null 2>&1; then ok; else
  bad "the fake host refused --allow-multiple"; fi
# Hindsight's default LLM provider needs a key, as the real app does at start.
if fake install hindsight@0.3.2 --name probe-hs >/dev/null 2>&1; then
  bad "the fake host started Hindsight with no LLM key"; else ok; fi
if fake install hindsight@0.3.2 --name probe-hs --set LLM_API_KEY=placeholder >/dev/null 2>&1; then ok; else
  bad "the fake host refused Hindsight with an LLM key"; fi
# A destructive command without a terminal refuses unless --yes, as the CLI's lib/confirm.ts does.
probe=$(fake install fixture-a@1.0.0 --name probe-c --source probe --allow-multiple | sed -n 1p)
fake cli mcp target enable "$probe" --all-declared >/dev/null
if fake cli mcp target disable "$probe" >/dev/null 2>&1; then
  bad "the fake host withdrew a target without --yes"; else ok; fi
if fake cli uninstall "$probe" >/dev/null 2>&1; then bad "the fake host uninstalled without --yes"; else ok; fi
if fake cli mcp target enable "$probe" --all-declared >/dev/null 2>&1; then
  bad "the fake host consented again with nothing waiting for consent"; else ok; fi
rm -f "$QS_STATE"

# The perturbations of each case: every one must turn that case red.
declare -A BUGS=(
  [mcp-freeze-check]="wrong-server-image create-fails bootstrap-fails"
  [mcp-stack-up]="update-fails container-unhealthy wrong-gateway-image env-not-applied"
  [mcp-switch-on]="enable-fails gateway-stuck enable-unrecorded enable-claims-recorded"
  [mcp-prm-https]="prm-wrong prm-stays-stale"
  [mcp-unauth-401]="no-auth-open 401-leaks-tools no-www-authenticate"
  [mcp-install-fixtures]="same-deployment-none"
  [mcp-install-pilot]="wrong-digest"
  [mcp-two-installs]="same-deployment"
  [mcp-token-flow]="ungranted-listed sdk-fails sdk-install-fails grant-unapplied"
  [mcp-oauth-pkce]="signin-fails no-oauth"
  [mcp-namespacing]="stop-keeps-tools-none"
  [mcp-protocol-versions]="version-breaks"
  [mcp-auth-negatives]="apikey-accepted id-token-accepted expired-accepted forged-headers-trusted ungranted-served denied-counted stats-unreadable"
  [mcp-revocation-10s]="revoke-ignored grant-revoke-ignored profile-delete-ignored unbind-ignored tokens-remain"
  [mcp-no-passthrough]="credential-forwarded ungranted-served denied-counted"
  [mcp-redaction]="log-leaks bundle-leaks empty-surface app-token-logged app-token-in-backup-log app-token-in-foreign-store bearer-in-store"
  [mcp-malicious-input]="bad-manifest-accepted redirect-passed foreign-host-routed origin-accepted"
  # Every target by name and by every address (the fake host models the platform containers'
  # networks): adapter-ip-open is the adapter reachable by address while refused by name.
  [mcp-reach-negatives]="reach-open adapter-ip-open server-ip-open gw-admin-second-net fixture-b-name-open caller-served caller-401 caller-timeout caller-reaches-upstream"
  # It re-runs the reach negatives, so it fails on the same reachable targets.
  # app-exits-after-enforce is the rc.24 real-host failure: fixture-a's container exits after the
  # switch back to enforce while its target still reads active.
  # recovery-fails and recovery-never-settles are the rc.26 real-host shape (fixture-b's start
  # interrupted by the switch, its recovery queued) with a recovery that fails or never settles.
  # pilot-stays-down is the rc.26 second run: Omnigraph's restart cut short, the app left down.
  [mcp-isolation-roundtrip]="legacy-serves legacy-allowed env-not-applied api-never-ready reach-open adapter-ip-open server-ip-open gw-admin-second-net fixture-b-name-open app-exits-after-enforce recovery-fails recovery-never-settles pilot-stays-down"
  # operation-stuck: a fixture's operation is still running when the case starts, and never ends.
  [mcp-consent-upgrade]="widened-stays rollback-fails operation-stuck"
  [mcp-restore-nonresurrection]="restore-resurrects restore-traefik-stale"
  [mcp-lifecycle]="stop-keeps-tools start-loses-tools uninstall-keeps operation-stuck"
  [mcp-reload-failure]="validator-accepts restart-loses-withdrawal grant-revoke-ignored"
  [mcp-dependency-faults]="upstream-down-serves adapter-down-serves no-recovery target-never-active upstream-restarts-always"
  [mcp-bounds]="no-bound no-idle-timeout retried no-cap huge-wedges oversize-bare-500 oversize-other-code oversize-served bound-lower no-rate-limit rate-limit-429 rate-limit-off-by-one rate-refusal-no-retry rate-limit-reaches-upstream notify-not-429 limits-unapplied"
  [mcp-ordinary-apps]="app-unreachable render-changes"
  [mcp-private-exposure]="sources-ignored exposure-public"
  # pilot-down: Omnigraph is down when the case starts, with nothing queued to bring it back.
  [mcp-pilot-scope]="fresh-direct-open upgrade-closes-direct ungranted-served grant-unapplied pilot-down"
  [mcp-teardown]="uninstall-keeps"
)
# Cases whose healthy run is itself the check (nothing to perturb is listed as `-none`).
BUGS[mcp-install-fixtures]="no-ca sudo-denied"
BUGS[mcp-namespacing]="ungranted-listed-none"
BUGS[mcp-namespacing]="same-tool-twice grant-unapplied"

# Behaviours a case must still accept: each runs like a perturbation and must PASS.
declare -A ACCEPTS=(
  # A candidate from before #820 (the frozen cli-v0.11.0-rc.22) records no switch on enable.
  [mcp-switch-on]="pre-820-candidate"
  # The front rule may refuse with a 403 or a refused connection as well as the designed reset.
  [mcp-reach-negatives]="caller-403 caller-refused"
  # Hola's own recovery starts the stopped upstream again once, inside the down window.
  [mcp-dependency-faults]="upstream-self-restart"
  # The rc.26 real-host run: fixture-b's recovery start still queued, and fixture-a's running, when
  # the round trip reaches its negatives; both settle a few reads later.
  # The rc.26 second run's Omnigraph with a recovery queued that brings it up a few reads later.
  [mcp-isolation-roundtrip]="recovery-queued pilot-recovers-late"
  [mcp-pilot-scope]="pilot-late"
  # A fixture's operation still running when the case starts (the rc.26 run's refused upgrade), and
  # ending a few reads later.
  [mcp-consent-upgrade]="operation-in-progress"
  [mcp-lifecycle]="operation-in-progress"
)

# The round trip's detail (mq_isolation_roundtrip): every fixture container's state, the gateway's
# network names and the fixtures' recent jobs, with no address and no host name in it.
# shellcheck disable=SC2016 # a jq program: $d is jq's
DETAIL_SHAPE='(.at | type == "string" and length > 0)
  and (.gatewayNetworks | type == "array" and length > 0 and all(.[]; type == "string"))
  and (["fixture-a", "fixture-b"] | all(. as $a | $d.containers | any(.app == $a and (.name | type == "string") and (.status | type == "string") and has("exitCode") and has("startedAt"))))
  and (.jobs | type == "array" and length > 0 and all(.[]; has("app") and has("kind") and has("status") and has("error")))'
# The snapshot's fields for every deployment the phase installed (mq_snapshot): each one's recorded
# status and server log lines, and every container with its restart policy. $apps: the names.
# shellcheck disable=SC2016 # a jq program: $s and $apps are jq's
SNAPSHOT_SHAPE='($apps | length > 0)
  and ($apps | all(. as $a | $s.deployments | any(.app == $a and (.id | type == "string") and (.status | type == "string"))))
  and ($apps | all(. as $a | $s.serverLog | any(.app == $a and (.lines | type == "array" and length > 0 and all(.[]; type == "string")))))
  and ($apps | all(. as $a | $s.containers | any(.app == $a and (.name | type == "string") and has("exitCode") and has("startedAt") and has("restartPolicy"))))
  and (.gatewayNetworks | type == "array") and (.jobs | type == "array")'
# snapshot_covers <label> <snapshot> <name>... — the snapshot has every field, for every named app.
snapshot_covers() {
  local what=$1 snap=$2; shift 2
  if jq -e --argjson apps "$(printf '%s\n' "$@" | jq -Rnc '[inputs]')" '. as $s | '"$SNAPSHOT_SHAPE" <<<"${snap:-null}" >/dev/null 2>&1
  then ok; else bad "$what lacks a deployment's status, server log lines or containers (for $*): ${snap:-none}"; fi
}
detail_clean() { # detail_clean <label> <json> — no address and no host name
  if grep -qE '[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+' <<<"$2"; then bad "$1 records an address: $2"; else ok; fi
  if grep -qF "apps.test" <<<"$2"; then bad "$1 records a host name: $2"; else ok; fi
}

# reason_of <id> <bug> — run the case with <bug> from a copy of the state; sets RC, R (the reason)
# and D (the detail).
reason_of() {
  rm -rf "$T/snap"; cp -a "$T/state" "$T/snap"; cp -a "$T/sec" "$T/snap.sec"
  RC=0; ( export QS_BUG=$2; r=0; run_case "$1" > "$T/rs.reason" || r=$?
    printf '%s' "$Q_DETAIL" > "$T/rs.detail"; exit "$r" ) || RC=$?
  rm -rf "$T/state" "$T/sec"; mv "$T/snap" "$T/state"; mv "$T/snap.sec" "$T/sec"
  R=$(cat "$T/rs.reason"); D=$(cat "$T/rs.detail")
}

fn_of() { case "$1" in mcp-stack-up) echo mq_stack_up_case ;; *) local f=${1//-/_}; echo "mq_${f#mcp_}" ;; esac; }
run_case() { # run_case <id> — the case's exit code; its reason on stdout
  local rc=0; Q_REASON=""; Q_DETAIL=""
  "$(fn_of "$1")" >"$T/case.out" 2>"$T/case.err" || rc=$?
  printf '%s' "$Q_REASON"; return "$rc"
}

# The report's trustedTls: mcp-freeze-check sets the flag only when the auth host verifies against
# the test CA. It records no case and does not fail on the answer, and its reason stays its own.
for spec in ":1" "no-ca:0" "tls-unverified:0"; do
  bug=${spec%:*}
  rm -rf "$T/snap"; cp -a "$T/state" "$T/snap"
  got=$( export QS_BUG=$bug; Q_TRUSTED_OK=0; rc=0; run_case mcp-freeze-check >/dev/null || rc=$?; echo "$rc/$Q_TRUSTED_OK/$Q_REASON" 2>/dev/null ) || true
  rm -rf "$T/state"; mv "$T/snap" "$T/state"
  if [[ "$got" == "0/${spec#*:}/"* && "$got" != *"test CA"* ]]; then ok; else bad "trustedTls flag with '${bug:-healthy}': rc/flag/reason $got, want 0/${spec#*:}"; fi
done

for id in "${MCP_CASES[@]}"; do
  [[ -n "${BUGS[$id]:-}" ]] || bad "$id has no perturbation"
  for bug in ${BUGS[$id]:-}; do
    rm -rf "$T/snap"; cp -a "$T/state" "$T/snap"; cp -a "$T/sec" "$T/snap.sec"
    rc=0; reason=$( export QS_BUG=$bug; run_case "$id" ) || rc=$?
    if (( rc != 0 )); then ok; (( VERBOSE == 0 )) || echo "  $id / $bug -> $rc $reason"; else bad "$id passed with $bug"; fi
    rm -rf "$T/state" "$T/sec"; mv "$T/snap" "$T/state"; mv "$T/snap.sec" "$T/sec"
  done
  for variant in ${ACCEPTS[$id]:-}; do
    rm -rf "$T/snap"; cp -a "$T/state" "$T/snap"; cp -a "$T/sec" "$T/snap.sec"
    rc=0; reason=$( export QS_BUG=$variant; run_case "$id" ) || rc=$?
    if (( rc == 0 )); then ok; (( VERBOSE == 0 )) || echo "  $id / $variant accepted"; else bad "$id failed with $variant: rc=$rc $reason"; fi
    rm -rf "$T/state" "$T/sec"; mv "$T/snap" "$T/state"; mv "$T/snap.sec" "$T/sec"
  done
  # The rc.24 failure, again with its detail kept: the case fails, says the container exited, and
  # records the container state, the gateway's networks and the jobs, scrubbed.
  if [[ "$id" == mcp-isolation-roundtrip ]]; then
    rm -rf "$T/snap"; cp -a "$T/state" "$T/snap"; cp -a "$T/sec" "$T/snap.sec"
    rc=0; ( export QS_BUG=app-exits-after-enforce; r=0; run_case "$id" > "$T/rt.reason" || r=$?
      printf '%s' "$Q_DETAIL" > "$T/rt.detail"; exit "$r" ) || rc=$?
    rm -rf "$T/state" "$T/sec"; mv "$T/snap" "$T/state"; mv "$T/snap.sec" "$T/sec"
    d=$(cat "$T/rt.detail"); r=$(cat "$T/rt.reason")
    if (( rc != 0 )); then ok; else bad "$id passed with fixture-a's container exited"; fi
    if jq -e '. as $d | '"$DETAIL_SHAPE" <<<"${d:-null}" >/dev/null 2>&1; then ok; else
      bad "$id failure detail lacks the containers, the gateway's networks or the jobs: ${d:-none}"; fi
    if jq -e '[.containers[] | select(.app == "fixture-a")] | length > 0 and all(.[]; .status == "exited" and .exitCode == 137)' <<<"${d:-null}" >/dev/null 2>&1
    then ok; else bad "$id failure detail does not name fixture-a's exited container (137): ${d:-none}"; fi
    if jq -e '.containers | any(.app == "fixture-b" and .status == "running")' <<<"${d:-null}" >/dev/null 2>&1; then ok; else
      bad "$id failure detail does not record fixture-b's running container: ${d:-none}"; fi
    if jq -e '.jobs | any(.app == "fixture-a" and .kind == "restart" and .status == "failed" and (.error | test("<address>") and test("<host>")))
        and any(.app == "fixture-a" and .kind == "restart" and .status == "completed")' <<<"${d:-null}" >/dev/null 2>&1
    then ok; else bad "$id failure detail does not record fixture-a's interrupted and completed restarts, scrubbed: ${d:-none}"; fi
    if jq -e '.at != "end"' <<<"${d:-null}" >/dev/null 2>&1; then ok; else bad "$id took its snapshot at the end, not at the failure: ${d:-none}"; fi
    if grep -q 'exited (137)' <<<"$r"; then ok; else bad "$id reason does not name the exited container: $r"; fi
    # Both Compose versions are recorded on a failure too, each in its own field (#854).
    if jq -e '.composeVersion == "5.8.1" and .hostComposeVersion == "5.7.1"' <<<"${d:-null}" >/dev/null 2>&1; then ok; else
      bad "$id failure detail does not record hola-server's and the host's Compose versions: ${d:-none}"; fi
    detail_clean "$id failure detail" "$d"
    # The rc.26 shape. Recovery still queued, then done: the case waited for it, so the negatives ran.
    reason_of "$id" recovery-queued
    if (( RC == 0 )) && jq -e '.negatives == "probed" and .at == "end" and all(.containers[]; .status == "running")' <<<"${D:-null}" >/dev/null 2>&1
    then ok; else bad "$id did not wait for the queued recovery and probe: rc=$RC $R ${D:-none}"; fi
    # A recovery job that fails: the case fails at once, naming the app and the job's error, scrubbed,
    # and does not probe.
    reason_of "$id" recovery-fails
    if (( RC != 0 )) && grep -qF "recovery after the round trip: a recovery job failed: fixture-b's start job failed: The start finished, but none of the app's containers is running" <<<"$R" \
        && grep -qF '<address>' <<<"$R" && grep -qF '<host>' <<<"$R"; then ok; else
      bad "$id reason does not name fixture-b's failed recovery and its scrubbed error: rc=$RC $R"; fi
    detail_clean "$id reason on a failed recovery" "$R"
    if jq -e '.negatives == "not probed" and (.at | startswith("recovery after the round trip"))' <<<"${D:-null}" >/dev/null 2>&1; then ok; else
      bad "$id probed, or took its snapshot elsewhere, after a failed recovery: ${D:-none}"; fi
    # Recovery that never settles: the case fails at the limit and names what is still pending.
    reason_of "$id" recovery-never-settles
    if (( RC != 0 )) && grep -qE "recovery after the round trip: not settled within [0-9]+s: .*fixture-b start queued" <<<"$R" \
        && grep -qF "fixture-b has no running container" <<<"$R"; then ok; else
      bad "$id reason does not name the recovery still pending at the limit: rc=$RC $R"; fi
    # The rc.26 second run: Omnigraph left down by the round trip, which had waited for the fixtures
    # alone. The case fails naming Omnigraph, its status, its containers and its last job, scrubbed.
    reason_of "$id" pilot-stays-down
    if (( RC != 0 )) && grep -qE "recovery after the round trip: not settled within [0-9]+s: .*omnigraph reads error \(last job: start failed: Interrupted by server restart" <<<"$R" \
        && grep -qF "omnigraph has no running container" <<<"$R" && grep -qF "omnigraph hola-" <<<"$R" \
        && grep -qF '<address>' <<<"$R" && grep -qF '<host>' <<<"$R"; then ok; else
      bad "$id reason does not name Omnigraph down after the round trip: rc=$RC $R"; fi
    detail_clean "$id reason on a pilot app left down" "$R"
    snapshot_covers "$id detail on a pilot app left down" "$D" fixture-a fixture-b omnigraph hindsight fixture-a2
    if jq -e '(.deployments | any(.app == "omnigraph" and .status == "error"))
        and (.containers | any(.app == "omnigraph" and .status == "exited" and .exitCode == 0 and .restartPolicy == "unless-stopped"))
        and (.containers | any(.app == "omnigraph" and (.name | test("init")) and .restartPolicy == "no"))
        and (.jobs | any(.app == "omnigraph" and .status == "failed" and (.error | test("<address>"))))
        and (.serverLog | any(.app == "omnigraph" and any(.lines[]; test("Reconciled an interrupted deployment"))))' <<<"${D:-null}" >/dev/null 2>&1
    then ok; else bad "$id detail does not record Omnigraph's status, containers, job and log: ${D:-none}"; fi
    detail_clean "$id detail on a pilot app left down" "$D"
    # A host whose Compose cannot be asked: the case is decided as before, and the detail says unknown.
    rm -rf "$T/snap"; cp -a "$T/state" "$T/snap"; cp -a "$T/sec" "$T/snap.sec"
    rc=0; ( export QS_BUG=compose-version-unreadable; r=0; run_case "$id" > "$T/rt.reason" || r=$?
      printf '%s' "$Q_DETAIL" > "$T/rt.detail"; exit "$r" ) || rc=$?
    rm -rf "$T/state" "$T/sec"; mv "$T/snap" "$T/state"; mv "$T/snap.sec" "$T/sec"
    d=$(cat "$T/rt.detail")
    if (( rc == 0 )); then ok; else bad "$id failed when the Compose version could not be read: $(cat "$T/rt.reason")"; fi
    if jq -e '.composeVersion == "unknown" and .hostComposeVersion == "unknown" and .at == "end"' <<<"${d:-null}" >/dev/null 2>&1; then ok; else
      bad "$id detail does not record an unreadable Compose version as unknown: ${d:-none}"; fi
  fi
  # The rc.26 second run's Omnigraph, down when the pilot checks start: the precondition names it,
  # and the failure carries the snapshot of every deployment, scrubbed.
  if [[ "$id" == mcp-pilot-scope ]]; then
    reason_of "$id" pilot-down
    if (( RC != 0 )) && grep -qE "^precondition, before the pilot checks: not settled within [0-9]+s: .*omnigraph reads error" <<<"$R" \
        && grep -qF "omnigraph has no running container" <<<"$R"; then ok; else
      bad "$id reason does not name Omnigraph down before the pilot checks: rc=$RC $R"; fi
    snapshot_covers "$id detail on a pilot app down" "$(jq -c '.snapshot' <<<"${D:-null}" 2>/dev/null)" fixture-a fixture-b omnigraph hindsight ordinary
    if jq -e '.snapshot.at == "precondition" and (.snapshot.deployments | any(.app == "omnigraph" and .status == "error"))' <<<"${D:-null}" >/dev/null 2>&1
    then ok; else bad "$id detail does not record Omnigraph's status: ${D:-none}"; fi
    detail_clean "$id detail on a pilot app down" "$D"
    # Any other failure of the case carries the snapshot too, taken at the first failing step.
    reason_of "$id" ungranted-served
    if (( RC != 0 )) && jq -e '(.snapshot.at | type == "string") and (.omnigraphTools | type == "number")' <<<"${D:-null}" >/dev/null 2>&1; then ok; else
      bad "$id failure detail carries no snapshot: rc=$RC ${D:-none}"; fi
    snapshot_covers "$id failure detail" "$(jq -c '.snapshot' <<<"${D:-null}" 2>/dev/null)" fixture-a fixture-b omnigraph hindsight ordinary
    detail_clean "$id failure detail" "$D"
  fi
  # A precondition that is never met names the operation still running.
  if [[ "$id" == mcp-consent-upgrade || "$id" == mcp-lifecycle ]]; then
    reason_of "$id" operation-stuck
    if (( RC != 0 )) && grep -qE "^precondition, before the (upgrade|lifecycle operations): not settled within [0-9]+s: fixture-a start running" <<<"$R"; then ok; else
      bad "$id reason does not name the operation still in progress: rc=$RC $R"; fi
  fi
  rc=0; export QS_BUG=""
  # In this shell, not a subshell: later cases use the ids this one records.
  Q_REASON=""; Q_DETAIL=""; "$(fn_of "$id")" >"$T/case.out" 2>"$T/case.err" || rc=$?
  if (( rc == 0 )); then ok; (( VERBOSE == 0 )) || echo "PASS $id"; else
    bad "$id healthy run: rc=$rc $Q_REASON"; (( VERBOSE == 0 )) || tail -5 "$T/case.err"
  fi
  # The reach negatives record every probe, by name and by address, and no address itself.
  if [[ "$id" == mcp-reach-negatives || "$id" == mcp-isolation-roundtrip ]]; then
    if jq -e '.probes as $p | all($p[]; .result == "blocked")
        and (["fixture-b:8080", "hola-mcp-auth:9001", "hola-mcp-gateway:15000", "hola-server:3001"] | all(. as $t
          | ($p | any(.target == $t and (.by | startswith("name")))) and ($p | any(.target == $t and (.by | startswith("address"))))))
        and ($p | any(.target == "hola-mcp-gateway:15000" and (.by | endswith("(the app'"'"'s network)"))))
        and ($p | any(.target == "hola-mcp-gateway:15000" and (.by | endswith("(another network)"))))' <<<"${Q_DETAIL:-null}" >/dev/null 2>&1
    then ok; else bad "$id detail does not record every probe by name and by address: ${Q_DETAIL:-none}"; fi
    if grep -qE '[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+' <<<"$Q_DETAIL"; then bad "$id detail records an address: $Q_DETAIL"; else ok; fi
  fi
  # On a pass, the round trip records the same snapshot, taken at the end, with every container running.
  if [[ "$id" == mcp-isolation-roundtrip ]]; then
    if jq -e '. as $d | '"$DETAIL_SHAPE"' and .at == "end" and .negatives == "probed" and all(.containers[]; .status == "running") and .composeVersion == "5.8.1" and .hostComposeVersion == "5.7.1"' <<<"${Q_DETAIL:-null}" >/dev/null 2>&1
    then ok; else bad "$id healthy detail lacks the end snapshot or the Compose versions: ${Q_DETAIL:-none}"; fi
    detail_clean "$id healthy detail" "$Q_DETAIL"
    snapshot_covers "$id healthy detail" "$Q_DETAIL" fixture-a fixture-b omnigraph hindsight fixture-a2
  fi
done

# Evidence kept when a case fails (the rc.28 run failed on an Authentik call and kept no Authentik
# log): authentik-server's, authentik-worker's and hola-server's logs over the case's window,
# scrubbed by the report's redaction, and listed on the failed case's row.
# evidence_run <bug> — record one FAILed case in a fresh report, keep its evidence; sets EV (the row).
evidence_run() {
  local t0 f
  rm -rf "$LOG_DIR/mcp/evidence" "$QS_STATE.vm/log-windows"
  qr_init "$T/ev-report.json" "$CANDIDATE" "" >/dev/null 2>&1
  qr_add_secret HOLA_API_KEY "$API_KEY"   # as the phase registers it; qr_init starts the list afresh
  qr_phase mcp ""
  qr_case mcp-prm-https 1 FAIL "the PRM document is wrong" 3
  qr_case mcp-unauth-401 1 PASS ok 1
  MQ_VM_SECRETS_READ=0
  EV_T0=$(( $(date +%s) - 30 ))
  EV_RC=0; ( export QS_BUG=$1; mq_save_evidence mcp-prm-https "$EV_T0" ) > "$T/ev.out" 2>&1 || EV_RC=$?
  f=$(_qr_phase_file)
  EV=$(jq -c '.cases[] | select(.id == "mcp-prm-https")' "$f")
  EV_OTHER=$(jq -c '.cases[] | select(.id == "mcp-unauth-401")' "$f")
}
evidence_run ""
if jq -e '[.evidence[].container] == ["authentik-server", "authentik-worker", "hola-server"]
    and all(.evidence[]; .status == "saved" and .lines == 3 and (.path | startswith("mcp/evidence/mcp-prm-https/")))' <<<"$EV" >/dev/null 2>&1
then ok; else bad "a failed case does not list the three containers' logs: $EV"; fi
for c in authentik-server authentik-worker hola-server; do
  f="$LOG_DIR/mcp/evidence/mcp-prm-https/$c.log"
  if [[ -s "$f" ]] && grep -q "$c window" "$f"; then ok; else bad "the $c log was not kept at $f"; fi
  if grep -qF "$QS_API_KEY" "$f" || grep -qF selftest-vm-generated-secret-key "$f"; then bad "the kept $c log holds a secret: $(cat "$f")"; else ok; fi
  if grep -qF '<redacted:HOLA_API_KEY>' "$f" && grep -qF '<redacted:AUTHENTIK_SECRET_KEY>' "$f"; then ok; else
    bad "the kept $c log is not redacted by name: $(cat "$f")"; fi
done
# The window: from MCP_EVIDENCE_LEAD_SECS before the case started to now, asked of Docker, not cut here.
if awk -v s=$(( EV_T0 - MCP_EVIDENCE_LEAD_SECS )) -v now="$(date +%s)" 'NF == 3 && $2 == s && $3 >= now - 5 && $3 <= now + 5 { n++ } END { exit n != 3 }' "$QS_STATE.vm/log-windows"
then ok; else bad "the logs were not asked for the case's window: $(cat "$QS_STATE.vm/log-windows" 2>/dev/null)"; fi
if jq -e --argjson s $(( EV_T0 - MCP_EVIDENCE_LEAD_SECS )) 'all(.evidence[]; .since == ($s | todate) and (.until | fromdate) > $s)' <<<"$EV" >/dev/null 2>&1
then ok; else bad "the evidence rows do not record the window: $EV"; fi
if jq -e 'has("evidence") | not' <<<"$EV_OTHER" >/dev/null 2>&1; then ok; else bad "a passing case was given evidence: $EV_OTHER"; fi
# The report lists them on the row, and the verdict is what the cases say.
qr_finish > /dev/null 2>&1
if jq -e '.verdict == "NOT QUALIFIED" and ([.phases[0].cases[] | select(.id == "mcp-prm-https") | .evidence[].path] | length == 3)' "$T/ev-report.json" >/dev/null 2>&1
then ok; else bad "report.json does not list the kept logs: $(cat "$T/ev-report.json")"; fi
# A container Docker cannot read is listed as such, and the others are still kept.
evidence_run evidence-no-worker
if (( EV_RC == 0 )) && jq -e '(.evidence[] | select(.container == "authentik-worker") | .status == "docker-logs-failed")
    and ([.evidence[] | select(.container != "authentik-worker") | .status] == ["saved", "saved"])' <<<"$EV" >/dev/null 2>&1
then ok; else bad "an unreadable container's log is not listed as such: rc=$EV_RC $EV"; fi
# A VM that cannot be reached: every entry says so; keeping evidence never fails the run.
evidence_run evidence-ssh-fails
if (( EV_RC == 0 )) && jq -e '(.evidence | length == 3) and all(.evidence[]; .status == "ssh-failed")' <<<"$EV" >/dev/null 2>&1
then ok; else bad "an unreachable VM's evidence is not listed as ssh-failed: rc=$EV_RC $EV"; fi
# mq_case_failed reads the case's last row: a FAIL keeps evidence, a SKIP or a case never recorded not.
qr_init "$T/ev-report.json" "$CANDIDATE" "" >/dev/null 2>&1; qr_phase mcp ""
qr_case mcp-prm-https 1 SKIP "cannot be performed here" 0; qr_case mcp-bounds 1 FAIL "no bound" 2
if mq_case_failed mcp-bounds; then ok; else bad "mq_case_failed missed a FAIL"; fi
if mq_case_failed mcp-prm-https; then bad "mq_case_failed took a SKIP for a FAIL"; else ok; fi
if mq_case_failed mcp-teardown; then bad "mq_case_failed took a case never recorded for a FAIL"; else ok; fi
# qr_case_evidence refuses anything but an array, and leaves a report without the row unchanged.
if qr_case_evidence mcp-bounds '{"x":1}' 2>/dev/null; then bad "qr_case_evidence took an object"; else ok; fi
before=$(cat "$(_qr_phase_file)")
qr_case_evidence mcp-nosuch-case '[]'
if [[ "$(cat "$(_qr_phase_file)")" == "$before" ]]; then ok; else bad "qr_case_evidence changed the report for a case never recorded"; fi

echo "mcp-qualify selftest: $PASS passed, $FAIL failed"
[[ "$FAIL" == 0 ]]
