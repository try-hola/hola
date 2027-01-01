#!/usr/bin/env bash
# bin/lib/mcp-qualify.sh — the `mcp` phase of bin/vm-qualify (spec 002, slice 07; plan.md
# § The `mcp` phase case list). SOURCED by bin/vm-qualify, which provides the VM lifecycle,
# case recording, the CLI/SSH primitives (at_cli, at_ssh, at_install) and trusted TLS.
#
# Every case is critical except `mcp-teardown`; a case the run cannot perform is a critical
# SKIP. Credentials are generated per run, held in a 0700 directory that is removed when the
# phase ends, passed to the client by file, and registered with the report scrubber.
# TEST-HARNESS ONLY; the VM is disposable.

MCP_CASES=(mcp-freeze-check mcp-stack-up mcp-switch-on mcp-prm-https mcp-unauth-401
  mcp-install-fixtures mcp-install-pilot mcp-two-installs mcp-token-flow mcp-oauth-pkce
  mcp-namespacing mcp-protocol-versions mcp-auth-negatives mcp-revocation-10s mcp-no-passthrough
  mcp-redaction mcp-malicious-input mcp-reach-negatives mcp-isolation-roundtrip mcp-consent-upgrade
  mcp-restore-nonresurrection mcp-lifecycle mcp-reload-failure mcp-dependency-faults mcp-bounds
  mcp-ordinary-apps mcp-private-exposure mcp-pilot-scope mcp-teardown)

MQ_LIB_DIR=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
: "${MCP_FREEZE_FILE:=$ROOT_DIR/specs/002-mcp-aggregation/qualification/freeze.json}"
: "${MCP_POLL_SECS:=2}"
: "${MCP_REVOKE_BOUND_MS:=10000}"   # FR-057 / SC-013
: "${MCP_WAIT_SECS:=90}"

# The custom catalog source the fixture bundles are published in. The server looks an app up in
# the one source an install names (the built-in `hola` when none is named), so every fixture
# install goes through mq_install_fixture; the pilot apps and uptime-kuma come from `hola`.
MQ_SOURCE=mcpq
MQ_DIR=""; MQ_SEC=""; MQ_URL=""; MQ_REGISTRY=""; MQ_A=""; MQ_B=""; MQ_A2=""; MQ_OG=""; MQ_HS=""
MQ_CLIENT_ID=""; MQ_ISSUER=""; MQ_FIXTURE_TOKEN=""; MQ_TID_A=""; MQ_TID_B=""; MQ_TID_A2=""
# Every deployment the phase installed, as `<name> <deployment>` in install order (mq_install), so the
# settle waits and the snapshots cover all of them, not only the fixtures.
MQ_INSTALLED=()

# --- primitives ----------------------------------------------------------------------
mq_fail() { Q_REASON=$1; return 1; }
mq_skip() { Q_REASON=$1; return 77; }
mq_sleep() { sleep "${MCP_POLL_SECS}"; }
mq_now_ms() { date +%s%3N; }

mq_client() { env "$(tt_node_tls_env)" bun "$MQ_LIB_DIR/mcp-client.mjs" "$@"; }
# mq_rpc <token-file|-> <apikey|bearer> [client args] — one JSON answer line.
mq_rpc() {
  local key=$1 auth=$2; shift 2
  local k=(); [[ "$key" == - ]] || k=(--key-file "$key" --auth "$auth")
  mq_client rpc --url "$MQ_URL" "${k[@]}" "$@"
}
mq_list() { local key=$1; shift; mq_rpc "$key" apikey --method tools/list "$@"; }
mq_call() { local key=$1 tool=$2; shift 2; mq_rpc "$key" apikey --method tools/call --params "$(jq -nc --arg n "$tool" '{name:$n, arguments:{}}')" "$@"; }
mq_status_code() { jq -r '.status' <<<"$1"; }
mq_served() { jq -e '.status == 200 and .ok == true' >/dev/null 2>&1 <<<"$1"; }
# A definite refusal: an HTTP error or a JSON-RPC error/no result. A transport failure (0) is not one.
mq_refused() { jq -e '.status != 0 and (.status >= 400 or .ok != true)' >/dev/null 2>&1 <<<"$1"; }
mq_tools() { jq -r '.tools[]?' <<<"$1"; }

# mq_until <secs> <command...> — poll until the command succeeds.
mq_until() {
  local end=$(( $(date +%s) + $1 )); shift
  while :; do
    "$@" && return 0
    (( $(date +%s) < end )) || return 1
    mq_sleep
  done
}
mq_status() { at_cli mcp status --json 2>/dev/null; }
mq_status_is() { jq -e "$1" >/dev/null 2>&1 <<<"$(mq_status)"; }
mq_rows() { at_cli mcp target list --json 2>/dev/null; }
# mq_tid <deployment> <endpoint> — the target id, or nothing.
mq_tid() { jq -r --arg d "$1" --arg e "$2" '.[] | select(.deploymentId == $d and .endpointId == $e) | .targetId // .target.targetId // empty' <<<"$(mq_rows)"; }
mq_target_state() { jq -r --arg d "$1" --arg e "$2" '.[] | select(.deploymentId == $d and .endpointId == $e) | .target.state // "none"' <<<"$(mq_rows)"; }
mq_target_is() { [[ "$(mq_target_state "$1" "$2")" == "$3" ]]; }
mq_target_not() { [[ "$(mq_target_state "$1" "$2")" != "$3" ]]; }

# mq_vm_env <KEY> <value> — set one (non-secret) line of /opt/hola/.env on the VM.
mq_vm_env() {
  at_ssh "sed -i '/^$1=/d' /opt/hola/.env && printf '%s\n' '$1=$2' >> /opt/hola/.env" || mq_fail "could not set $1 on the VM"
}
mq_stack_up() { at_ssh 'cd /opt/hola && ./scripts/up.sh' > "$MQ_DIR/up.log" 2>&1 || mq_fail "scripts/up.sh failed (logs/vm-qualify-mcp/mcp/up.log)"; }
# The API answers: every `mcp status` from a running server names a provider state (denied,
# available, enabled, healthy or degraded; mcp-aggregation.ts computeProviderState). q_verify_stack
# checks the containers and the dashboard URL, not the API, and the first read after a restart can
# come before the server answers (the rc.23 real-host run: no provider on the first read after
# up.sh, denied on the next eight). Every restart of the server waits for this before it reads.
mq_api_answers() { mq_status_is '.provider.state | type == "string" and length > 0'; }
mq_api_ready() {
  mq_until "$MCP_WAIT_SECS" mq_api_answers || mq_fail "the API did not answer hola mcp status with a provider state within ${MCP_WAIT_SECS}s of the restart"
}
# Change a setting and bring the stack to it, then wait for the stack and the API.
mq_apply_env() {
  mq_vm_env "$1" "$2" && mq_stack_up && q_retry 300 q_verify_stack && mq_api_ready
}
MQ_HEALTHY='.gateway.state == "healthy" and .gateway.appliedGeneration == .gateway.desiredGeneration'
mq_gateway_healthy() { mq_status_is "$MQ_HEALTHY"; }
# A healthy gateway may still be on the generation before a change: the next pass bumps the
# desired generation only when it starts. Where a change must re-render the gateway's config
# (a limit it carries), wait for a generation applied after the one read before the change.
mq_generation() { jq -r '.gateway.appliedGeneration // 0' <<<"$(mq_status)"; }
mq_applied_past() { # mq_applied_past <generation> [jq condition]
  [[ "$1" =~ ^[0-9]+$ ]] || return 1
  mq_status_is "($MQ_HEALTHY) and .gateway.appliedGeneration > $1 and (${2:-true})"
}
# A grant widens a profile, and the gateway serves it only from the generation after it; status
# names no generation for a grant, so the listing is polled until it shows what was granted.
# mq_listed <token-file> <apikey|bearer> <want-regex> [forbidden-regex] — one tools/list, true when
# a tool matches want. Sets MQ_LISTING; a listing with a forbidden tool sets MQ_LISTED_BAD, which
# a later, clean listing does not clear.
MQ_LISTING=""; MQ_LISTED_BAD=""
mq_listed() {
  MQ_LISTING=$(mq_rpc "$1" "$2" --method tools/list)
  if [[ -n "${4:-}" ]] && mq_tools "$MQ_LISTING" | grep -qE "$4"; then MQ_LISTED_BAD=1; fi
  mq_tools "$MQ_LISTING" | grep -qE "$3"
}
mq_call_served() { mq_served "$(mq_call "$1" "${MQ_TID_A}_search")"; }

# A command substitution the VM evaluates, so it names the app's container only while it runs:
# `docker ps -q` lists running containers alone. A command that stops the container and later
# starts it must resolve the id once, before the stop (mq_app_cid).
mq_app_container() { printf '$(docker ps -q --filter name=hola-%s | head -1)' "$1"; }
mq_app_cid() { at_ssh "docker ps -q --filter name=hola-$1 | head -1" | tr -d '\r\n '; }
# Counters and modes of a fixture upstream, read inside its container (never through the gateway).
mq_fixture_stats() { at_ssh "docker exec $(mq_app_container "$1") node -e \"fetch('http://127.0.0.1:8080/__control/stats').then(r=>r.text()).then(t=>process.stdout.write(t))\""; }
mq_fixture_control() { # mq_fixture_control <dep> <path> <json>
  at_ssh "docker exec $(mq_app_container "$1") node -e 'fetch(\"http://127.0.0.1:8080$2\",{method:\"POST\",body:process.argv[1]}).then(r=>r.text())' '$3'" >/dev/null
}
mq_tool_calls() { jq '[.toolCalls[]] | add // 0' <<<"$(mq_fixture_stats "$1")"; }

mq_profile() { at_cli mcp profile create "$1" --name "$1" >/dev/null 2>&1; }
mq_grant() { at_cli mcp profile grant "$1" "$2" --tools "$3" >/dev/null 2>"$MQ_DIR/grant.err"; }
# mq_token <name> <profile> — sets MQ_TOKEN_FILE and MQ_TOKEN_ID.
MQ_TOKEN_FILE=""; MQ_TOKEN_ID=""
mq_token() {
  local out; MQ_TOKEN_FILE="$MQ_SEC/$1.token"; rm -f "$MQ_TOKEN_FILE"
  out=$(at_cli mcp token create "$1" --profile "$2" --token-file "$MQ_TOKEN_FILE" --json 2>"$MQ_DIR/token.err") || return 1
  MQ_TOKEN_ID=$(jq -r '.id // empty' <<<"$out")
  [[ -s "$MQ_TOKEN_FILE" && -n "$MQ_TOKEN_ID" ]] || return 1
  qr_add_secret "MCP_TOKEN_$1" "$(cat "$MQ_TOKEN_FILE")"
}
mq_admin_uuid() { q_ak_api GET '/api/v3/core/users/?username=akadmin' | cut -d' ' -f2- | jq -r '.results[0].uuid // empty'; }
mq_admin_pk() { q_ak_api GET '/api/v3/core/users/?username=akadmin' | cut -d' ' -f2- | jq -r '.results[0].pk // empty'; }
mq_digest_of() { jq -r "$1" "$MCP_FREEZE_FILE" | sed -n 's/.*@\(sha256:[0-9a-f]\{64\}\)$/\1/p'; }
# mq_image_is <container> <freeze-key> — the running container's image has the frozen repo digest.
mq_image_is() {
  local want have
  want=$(mq_digest_of ".platformImages.$2")
  [[ -n "$want" ]] || { Q_BAD+="freeze.json has no digest for $2; "; return 0; }
  have=$(at_ssh "docker image inspect --format '{{json .RepoDigests}}' \$(docker inspect --format '{{.Image}}' $1)") || have=""
  [[ "$have" == *"$want"* ]] || Q_BAD+="$1 does not run the frozen $2 ($want); "
}

# --- R1, R6: freeze, stack, switch ----------------------------------------------------
mq_freeze_check() {
  local tag
  [[ -r "$MCP_FREEZE_FILE" ]] || { mq_fail "no freeze.json"; return 1; }
  tag=$(jq -r .candidate.tag "$MCP_FREEZE_FILE")
  [[ "$tag" == "$CANDIDATE" ]] || { mq_fail "freeze.json freezes $tag, not $CANDIDATE: re-freeze before qualifying"; return 1; }
  q_create || return 1
  q_wait_ssh || return 1
  q_fresh_bootstrap mcp || return 1
  q_trust_traefik || { mq_fail "trusted-TLS Traefik certificate failed"; return 1; }
  q_verify_stack || return 1
  q_authentik_ready || return 1
  q_note_trusted_tls   # the report's trustedTls; the mcp case list has no `trusted-tls` case
  MQ_URL="https://mcp.$DOMAIN_BASE/mcp"
  Q_BAD=""
  mq_image_is hola-server server; mq_image_is hola-web web; mq_image_is traefik traefik
  mq_image_is authentik-server authentik; mq_image_is authentik-worker authentikWorker
  q_bad_result "the running platform images are the frozen ones"
}
mq_stack_up_case() {
  local profiles
  profiles=$(at_ssh "grep -m1 '^COMPOSE_PROFILES=' /opt/hola/.env | cut -d= -f2-" | tr -d '\r\n' || true)
  [[ ",$profiles," == *,mcp,* ]] || profiles="${profiles:+$profiles,}mcp"
  mq_vm_env COMPOSE_PROFILES "$profiles" && mq_vm_env HOLA_MCP_ENABLED true && mq_vm_env HOLA_MCP_DOMAIN "mcp.$DOMAIN_BASE" || return 1
  UPD_DIR=mcp q_update || return 1
  q_retry 300 q_verify_stack || return 1
  mq_api_ready || return 1
  Q_BAD=""
  local c
  for c in hola-mcp-gateway hola-mcp-auth; do
    mq_until "$MCP_WAIT_SECS" mq_running "$c" || Q_BAD+="$c is not running and healthy; "
  done
  mq_image_is hola-mcp-gateway agentgateway; mq_image_is hola-mcp-auth server
  q_bad_result "gateway and adapter run the frozen images after hola update with profile mcp"
}
mq_running() {
  local s; s=$(at_ssh "docker inspect --format '{{.State.Running}} {{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' $1" | tr -d '\r')
  [[ "$s" == "true healthy" || "$s" == "true none" ]]
}
mq_switch_on() {
  local answer record
  answer=$(at_cli mcp enable --json 2>"$MQ_DIR/enable.log") || { mq_fail "hola mcp enable failed"; return 1; }
  printf '%s\n' "$answer" > "$MQ_DIR/enable.json"
  jq -e 'type == "object"' >/dev/null 2>&1 <<<"$answer" || { mq_fail "hola mcp enable --json did not answer a JSON object"; return 1; }
  mq_until "$MCP_WAIT_SECS" mq_status_is '.effective == "on"' || { mq_fail "status does not read on"; return 1; }
  # The enable is recorded as the operator switch (config/mcp/provider.json), not left to the host
  # gate (#820). The fix also added `changed` and `recorded` to the answer, so a candidate whose answer
  # carries them must have recorded it; one without them predates the fix (the frozen
  # cli-v0.11.0-rc.22) and is noted in the detail instead of failed.
  if jq -e 'has("recorded")' >/dev/null <<<"$answer"; then
    mq_status_is '.operatorSwitch.state == "on"' || { mq_fail "enable recorded no operator switch (config/mcp/provider.json)"; return 1; }
    record="recorded"
  else
    record="not checked: the candidate predates #820 (its enable answer has no recorded)"
  fi
  mq_until "$MCP_WAIT_SECS" mq_gateway_healthy || { mq_fail "the gateway did not apply its generation"; return 1; }
  local s; s=$(mq_status)
  Q_DETAIL=$(jq -c --arg record "$record" '{generation: .gateway.appliedGeneration, limits: .gateway.limits, concurrencyBound: .gateway.concurrencyBound, route: .endpoint.route, operatorSwitch: {state: .operatorSwitch.state, record: $record}}' <<<"$s")
}
# The OAuth resource is provisioned after the switch is on, and the gateway serves the metadata
# only from the generation that follows it. Status names no generation for that resource (a
# healthy gateway may still be on the one before), so the metadata itself is polled until it is
# right or MCP_WAIT_SECS runs out. MQ_PRM_TLS records whether the last read answered at all.
MQ_PRM_TLS=0
mq_prm_ok() {
  local body
  body=$(curl $(tt_curl_tls) -sS --max-time 20 "https://mcp.$DOMAIN_BASE/.well-known/oauth-protected-resource/mcp") \
    || { MQ_PRM_TLS=0; return 1; }
  MQ_PRM_TLS=1
  jq -e --arg r "$MQ_URL" --arg i "https://auth.$DOMAIN_BASE/" \
    '.resource == $r and (.authorization_servers | length == 1 and (.[0] | startswith($i)))' >/dev/null 2>&1 <<<"$body"
}
mq_prm_https() {
  tt_enabled || { mq_skip "needs trusted TLS (bin/vm-test-ca init) for an https issuer"; return; }
  MQ_PRM_TLS=0
  mq_until "$MCP_WAIT_SECS" mq_prm_ok && return 0
  (( MQ_PRM_TLS )) || { mq_fail "the metadata URL did not answer over verified TLS within ${MCP_WAIT_SECS}s"; return 1; }
  mq_fail "the metadata does not name $MQ_URL and the https Authentik issuer after ${MCP_WAIT_SECS}s"
}
mq_unauth_401() {
  local a; a=$(mq_list -) || a='{}'
  [[ "$(mq_status_code "$a")" == 401 ]] || { mq_fail "no credential answered HTTP $(mq_status_code "$a"), want 401"; return 1; }
  [[ "$(jq -r '.wwwAuthenticate // ""' <<<"$a")" == Bearer* ]] || { mq_fail "the 401 has no WWW-Authenticate"; return 1; }
  jq -r '.body' <<<"$a" | grep -qE '"tools"|inputSchema' && { mq_fail "the 401 body names tools or schemas"; return 1; }
  return 0
}

# --- R7, R23: installs ----------------------------------------------------------------
# A throwaway TLS registry and catalog on the VM, then the two fixture bundles pushed with the
# server container's own oras and installed from that custom source.
mq_fixture_source() {
  local d work="/tmp/mcpq" ip_dir
  ip_dir=$("$BIN_DIR/vm-test-ca" issue --ip "$IP" 2>/dev/null) || { mq_fail "could not issue a leaf for the registry"; return 1; }
  MQ_REGISTRY="registry.$DOMAIN_BASE:5443"
  at_ssh "rm -rf $work && mkdir -p $work/tls $work/image $work/catalog $work/bundles && chmod 700 $work/tls" || { mq_fail "could not prepare the VM"; return 1; }
  at_ssh "cat > $work/tls/cert.pem" < "$ip_dir/cert.pem" && at_ssh "cat > $work/tls/key.pem" < "$ip_dir/key.pem" || { mq_fail "could not copy the leaf to the VM"; return 1; }
  at_ssh "cat > $work/image/Dockerfile" < "$MQ_LIB_DIR/mcp-fixtures/Dockerfile" \
    && at_ssh "cat > $work/image/server.mjs" < "$ROOT_DIR/packages/server/src/__tests__/fixtures/mcp/upstream/server.mjs" \
    && at_ssh "docker build -q -t hola-mcp-fixture:1.0.0 $work/image" >/dev/null || { mq_fail "could not build the fixture image"; return 1; }
  local registry_image; registry_image=$(jq -r .platformImages.registry "$MCP_FREEZE_FILE")
  at_ssh "docker rm -f mcpq-registry >/dev/null 2>&1; docker run -d --name mcpq-registry --restart unless-stopped -p 5443:5000 -v $work/tls:/tls:ro -e REGISTRY_HTTP_TLS_CERTIFICATE=/tls/cert.pem -e REGISTRY_HTTP_TLS_KEY=/tls/key.pem $registry_image" >/dev/null \
    || { mq_fail "the throwaway registry did not start"; return 1; }
  # The daemon trusts the test CA for this one registry, so apps can pull the fixture image.
  # /etc/docker belongs to root and the SSH user is not root: the write goes through q_ssh_root.
  q_ssh_root "sh -c 'mkdir -p /etc/docker/certs.d/$MQ_REGISTRY && cat > /etc/docker/certs.d/$MQ_REGISTRY/ca.crt'" < "$CA_DIR/ca.pem" \
    || { mq_fail "could not install the test CA for the throwaway registry under /etc/docker/certs.d (needs root or sudo -n)"; return 1; }
  at_ssh "docker tag hola-mcp-fixture:1.0.0 $MQ_REGISTRY/hola-mcp-fixture:1.0.0 && docker push -q $MQ_REGISTRY/hola-mcp-fixture:1.0.0" >/dev/null \
    || { mq_fail "could not push the fixture image to the throwaway registry"; return 1; }
  for d in fixture-a fixture-b; do mq_push "$d" 1.0.0 "$MQ_LIB_DIR/mcp-fixtures/$d/manifest.json" "$MQ_LIB_DIR/mcp-fixtures/$d/compose.yaml" || return 1; done
  mq_publish_catalog fixture-a:1.0.0 fixture-b:1.0.0 || return 1
  at_cli source add "$MQ_SOURCE" --url "https://registry.$DOMAIN_BASE:5444/catalog.json" --allow-registry "$MQ_REGISTRY/*" \
    > "$MQ_DIR/source.log" 2>&1 || { mq_fail "hola source add failed (logs/vm-qualify-mcp/mcp/source.log)"; return 1; }
}
# mq_push <app> <version> <manifest> <compose> — oras runs in the server container, which trusts the test CA.
mq_push() {
  local app=$1 ver=$2 work="/tmp/mcpq/bundles/$1-$2"
  at_ssh "mkdir -p $work && cat > $work/manifest.json" < "$3" \
    && sed "s#image: hola-mcp-fixture:1.0.0#image: $MQ_REGISTRY/hola-mcp-fixture:1.0.0#" "$4" | at_ssh "cat > $work/compose.yaml" \
    && at_ssh "docker exec hola-server rm -rf /tmp/push && docker cp $work hola-server:/tmp/push && docker exec -w /tmp/push hola-server oras push $MQ_REGISTRY/$app:$ver manifest.json compose.yaml" >/dev/null \
    || { mq_fail "could not push $app:$ver to the throwaway registry"; return 1; }
}
# mq_publish_catalog app:version... — the custom source's catalog.json, served over TLS.
mq_publish_catalog() {
  local json
  json=$(printf '%s\n' "$@" | jq -Rnc --arg reg "$MQ_REGISTRY" '
    [inputs | split(":")] | group_by(.[0]) | {apps: map({id: .[0][0], name: .[0][0], description: "Qualification fixture", category: "developer-tools", tags: ["mcp"],
      versions: map({version: .[1], channel: "stable", refs: {oci: ($reg + "/" + .[0] + ":" + .[1])}})})}')
  at_ssh "cat > /tmp/mcpq/catalog/catalog.json" <<<"$json" || { mq_fail "could not write the catalog"; return 1; }
  at_ssh "docker inspect mcpq-catalog >/dev/null 2>&1 || docker run -d --name mcpq-catalog --restart unless-stopped -p 5444:5444 -v /tmp/mcpq/tls:/tls:ro -v /tmp/mcpq/catalog:/srv:ro --user 0 hola-mcp-fixture:1.0.0 node -e \"const f=require('fs');require('https').createServer({cert:f.readFileSync('/tls/cert.pem'),key:f.readFileSync('/tls/key.pem')},(q,s)=>{s.end(f.readFileSync('/srv/catalog.json'))}).listen(5444)\"" >/dev/null \
    || { mq_fail "the catalog server did not start"; return 1; }
}
# mq_install <app[@version]> <name> [--set…] — install, then consent every declared endpoint.
mq_install() {
  local ref=$1 name=$2; shift 2
  AT_INSTALL_EXTRA=(--name "$name" "$@")
  mkdir -p "$MQ_DIR/$name"
  local rc=0; at_install "$ref" "$MQ_DIR/$name" || rc=$?
  AT_INSTALL_EXTRA=()
  (( rc == 0 )) || { mq_fail "install of $ref ${AT_SKIP_REASON:-failed} (logs/vm-qualify-mcp/mcp/$name/)"; return 1; }
  MQ_INSTALLED+=("$name $AT_DEPLOY_ID")
}
# mq_install_fixture <app[@version]> <name> [--set…] — mq_install from the fixture source.
mq_install_fixture() { mq_install "$@" --source "$MQ_SOURCE"; }
mq_consent() {
  at_cli mcp target enable "$1" --all-declared > "$MQ_DIR/consent-$1.log" 2>&1 || { mq_fail "consent for $1 failed"; return 1; }
}
mq_install_fixtures() {
  tt_enabled || { mq_skip "the throwaway registry needs the test CA (bin/vm-test-ca init)"; return; }
  MQ_FIXTURE_TOKEN=$(q_rand 24); qr_add_secret MCP_FIXTURE_TOKEN "$MQ_FIXTURE_TOKEN"
  mq_fixture_source || return 1
  mq_install_fixture fixture-a@1.0.0 fixture-a || return 1; MQ_A=$AT_DEPLOY_ID
  mq_install_fixture fixture-b@1.0.0 fixture-b --set "FIXTURE_TOKEN=$MQ_FIXTURE_TOKEN" || return 1; MQ_B=$AT_DEPLOY_ID
  mq_consent "$MQ_A" && mq_consent "$MQ_B" || return 1
  mq_until "$MCP_WAIT_SECS" mq_target_is "$MQ_A" default active || { mq_fail "fixture-a's target is not active"; return 1; }
  mq_until "$MCP_WAIT_SECS" mq_target_is "$MQ_B" default active || { mq_fail "fixture-b's target is not active"; return 1; }
  MQ_TID_A=$(mq_tid "$MQ_A" default); MQ_TID_B=$(mq_tid "$MQ_B" default)
}
# Hindsight's default LLM provider (anthropic) exits at start without a key: "LLM API key is
# required". The bundle declares LLM_API_KEY isSecret, required false, so the install does not ask.
# No case needs a working LLM: mcp-namespacing needs only an HTTP 200 from one bank1 tool, and
# mcp-pilot-scope lists tools, has a bank2 call refused by the gateway and opens the direct route
# with `initialize`; none of these extracts, consolidates or reflects. A placeholder that is not a
# key lets the app start; it is not registered as a secret because it is not one.
MQ_LLM_PLACEHOLDER=hola-qualify-placeholder-not-an-llm-key
mq_install_pilot() {
  local app ver want have details='{}'
  for app in omnigraph hindsight; do
    ver=$(jq -r --arg a "$app" '.bundles[] | select(.app == $a) | .version' "$MCP_FREEZE_FILE")
    want=$(mq_digest_of ".bundles[] | select(.app == \"$app\") | .oci")
    # The REST key is chosen here so mcp-pilot-scope can prove the app's own /mcp refuses it.
    (umask 077; q_rand 24 > "$MQ_SEC/$app.fresh.rest"); qr_add_secret "REST_KEY_$app" "$(cat "$MQ_SEC/$app.fresh.rest")"
    if [[ "$app" == hindsight ]]; then
      mq_install "$app@$ver" "$app" --set HINDSIGHT_MCP_BANK_1=bank1 --set HINDSIGHT_MCP_BANK_2=bank2 --set "HINDSIGHT_API_KEY=$(cat "$MQ_SEC/$app.fresh.rest")" \
        --set "LLM_API_KEY=$MQ_LLM_PLACEHOLDER" || return 1; MQ_HS=$AT_DEPLOY_ID
    else mq_install "$app@$ver" "$app" --set "OMNIGRAPH_TOKEN=$(cat "$MQ_SEC/$app.fresh.rest")" || return 1; MQ_OG=$AT_DEPLOY_ID; fi
    have=$(at_cli show "$AT_DEPLOY_ID" --json 2>/dev/null | jq -r '.signature.digest // empty')
    details=$(jq -c --arg a "$app" --arg d "$have" '. + {($a): $d}' <<<"$details")
    [[ -n "$want" && "$have" == "$want" ]] || { Q_DETAIL=$details; mq_fail "$app@$ver installed bundle digest '${have:-none}', freeze.json says '$want'"; return 1; }
    mq_consent "$AT_DEPLOY_ID" || return 1
  done
  Q_DETAIL=$details
  local t
  for t in "$MQ_OG graphs" "$MQ_HS bank1" "$MQ_HS bank2"; do
    # shellcheck disable=SC2086
    mq_until 300 mq_target_is $t active || { mq_fail "target $t is not active"; return 1; }
  done
}
# fixture-a's manifest declares multiInstance, so the single-instance guard admits the second copy
# as an app built to run twice; no operator override (--allow-multiple) is involved.
mq_two_installs() {
  mq_install_fixture fixture-a@1.0.0 fixture-a2 || return 1; MQ_A2=$AT_DEPLOY_ID
  [[ "$MQ_A2" != "$MQ_A" ]] || { mq_fail "the second install reused the first deployment"; return 1; }
  mq_consent "$MQ_A2" || return 1
  mq_until "$MCP_WAIT_SECS" mq_target_is "$MQ_A2" default active || { mq_fail "the second install's target is not active"; return 1; }
  MQ_TID_A2=$(mq_tid "$MQ_A2" default)
  [[ -n "$MQ_TID_A2" && "$MQ_TID_A2" != "$MQ_TID_A" ]] || { mq_fail "the two installs share a tool prefix"; return 1; }
}

# --- R8, R7, R10: clients -------------------------------------------------------------
mq_token_flow() {
  mq_profile qualify && mq_grant qualify "$MQ_A/default" search,echo && mq_grant qualify "$MQ_B/default" search \
    || { mq_fail "could not create the profile and its grants"; return 1; }
  mq_token qualify qualify || { mq_fail "hola mcp token create failed"; return 1; }
  local auth a
  for auth in apikey bearer; do
    MQ_LISTED_BAD=""
    mq_until "$MCP_WAIT_SECS" mq_listed "$MQ_TOKEN_FILE" "$auth" "^${MQ_TID_A}_search\$" admin_secret \
      || { mq_fail "$auth: tools/list does not name ${MQ_TID_A}_search"; return 1; }
    a=$MQ_LISTING
    [[ -z "$MQ_LISTED_BAD" ]] || { mq_fail "$auth: an ungranted tool is listed"; return 1; }
    mq_tools "$a" | grep -q "admin_secret" && { mq_fail "$auth: an ungranted tool is listed"; return 1; }
    mq_served "$(mq_rpc "$MQ_TOKEN_FILE" "$auth" --method tools/call --params "{\"name\":\"${MQ_TID_A}_search\",\"arguments\":{}}")" \
      || { mq_fail "$auth: the granted call was not served"; return 1; }
  done
  local dir="$MQ_DIR/sdk"
  mkdir -p "$dir"
  local pins; pins=$(jq -r '.clients[] | "\(.name)@\(.version)"' "$MCP_FREEZE_FILE" | paste -sd' ' -)
  [[ -f "$dir/package.json" ]] || echo '{"private":true}' > "$dir/package.json"
  # shellcheck disable=SC2086
  (cd "$dir" && timeout 300 bun add --exact $pins) > "$dir/install.log" 2>&1 || { mq_fail "could not install the pinned SDK clients"; return 1; }
  local major
  for major in 1 2; do
    a=$(mq_client sdk --url "$MQ_URL" --key-file "$MQ_TOKEN_FILE" --auth bearer --major "$major" --sdk-dir "$dir" --tool "${MQ_TID_A}_echo" 2>"$dir/v$major.err") \
      && jq -e '.called == true and .tools >= 1' >/dev/null 2>&1 <<<"$a" || { mq_fail "SDK v$major did not list and call (logs/vm-qualify-mcp/mcp/sdk/)"; return 1; }
  done
  Q_REASON="raw JSON-RPC with both header forms and SDK v1 and v2 listed and called"
}
mq_oauth_pkce() {
  tt_enabled || { mq_skip "OAuth needs trusted TLS (bin/vm-test-ca init)"; return; }
  local s pw uuid spki out
  s=$(mq_status)
  MQ_ISSUER=$(jq -r '.auth.oauth.issuer // empty' <<<"$s"); MQ_CLIENT_ID=$(jq -r '.auth.oauth.clientId // empty' <<<"$s")
  [[ -n "$MQ_ISSUER" && -n "$MQ_CLIENT_ID" ]] || { mq_fail "status reports no ready OAuth resource"; return 1; }
  uuid=$(mq_admin_uuid); [[ -n "$uuid" ]] || { mq_fail "could not read akadmin's uuid"; return 1; }
  at_cli mcp binding add "$uuid" --profile qualify >/dev/null 2>"$MQ_DIR/bind.err" || { mq_fail "binding akadmin failed"; return 1; }
  pw=$(at_ssh "grep -m1 '^AUTHENTIK_BOOTSTRAP_PASSWORD=' /opt/hola/.env" | cut -d= -f2- | tr -d '\r\n')
  [[ -n "$pw" ]] || { mq_fail "no Authentik password on the VM"; return 1; }
  qr_add_secret AUTHENTIK_BOOTSTRAP_PASSWORD "$pw"
  spki=$("$BIN_DIR/vm-test-ca" spki --ip "$IP" 2>/dev/null || true)
  rm -f "$MQ_SEC/oauth.token" "$MQ_SEC/oauth.idtoken"
  out=$(env "$(tt_node_tls_env)" MCP_ISSUER="$MQ_ISSUER" MCP_CLIENT_ID="$MQ_CLIENT_ID" MCP_RESOURCE="$MQ_URL" \
    MCP_REDIRECT="http://127.0.0.1:33418/callback" MCP_USER=akadmin MCP_PASSWORD="$pw" MCP_SPKI="$spki" \
    MCP_ACCESS_FILE="$MQ_SEC/oauth.token" MCP_ID_FILE="$MQ_SEC/oauth.idtoken" \
    timeout 300 bun "$MQ_LIB_DIR/mcp-oauth.mjs" 2>"$MQ_DIR/oauth.err") || { mq_fail "the PKCE sign-in failed (logs/vm-qualify-mcp/mcp/oauth.err)"; return 1; }
  Q_DETAIL=$(jq -c '{iss, aud}' <<<"$out")
  qr_add_secret MCP_ACCESS_TOKEN "$(cat "$MQ_SEC/oauth.token")"
  [[ ! -s "$MQ_SEC/oauth.idtoken" ]] || qr_add_secret MCP_ID_TOKEN "$(cat "$MQ_SEC/oauth.idtoken")"
  mq_until "$MCP_WAIT_SECS" mq_listed "$MQ_SEC/oauth.token" bearer "^${MQ_TID_A}_search\$" \
    || { mq_fail "the access token does not list the bound profile's tools"; return 1; }
  mq_served "$(mq_rpc "$MQ_SEC/oauth.token" bearer --method tools/call --params "{\"name\":\"${MQ_TID_A}_search\",\"arguments\":{}}")" \
    || { mq_fail "the call with the access token was not served"; return 1; }
}
mq_namespacing() {
  mq_profile wide || { mq_fail "could not create the profile"; return 1; }
  mq_grant wide "$MQ_A/default" search && mq_grant wide "$MQ_B/default" search && mq_grant wide "$MQ_A2/default" search \
    || { mq_fail "could not grant the fixtures"; return 1; }
  local t
  for t in "$MQ_OG/graphs" "$MQ_HS/bank1" "$MQ_HS/bank2"; do
    at_cli mcp profile grant wide "$t" --all-tools --accept-all-tools-risk >/dev/null 2>&1 || { mq_fail "could not grant $t"; return 1; }
  done
  mq_token wide wide || { mq_fail "token create failed"; return 1; }
  local a tids tool
  MQ_NS_WANT=$( { echo "$MQ_TID_A"; echo "$MQ_TID_B"; echo "$MQ_TID_A2"; mq_tid "$MQ_OG" graphs; mq_tid "$MQ_HS" bank1; mq_tid "$MQ_HS" bank2; } | sort -u)
  MQ_LISTED_BAD=""
  mq_until "$MCP_WAIT_SECS" mq_ns_listed || { mq_fail "the listed prefixes are not exactly the six consented targets"; return 1; }
  a=$MQ_LISTING
  tids=$(mq_tools "$a" | sed 's/_.*//' | sort -u)
  [[ -z "$MQ_LISTED_BAD" && "$tids" == "$MQ_NS_WANT" ]] || { mq_fail "the listed prefixes are not exactly the six consented targets"; return 1; }
  [[ "$(mq_tools "$a" | sort | uniq -d | wc -l)" == 0 ]] || { mq_fail "two tools share a public name"; return 1; }
  for t in "$MQ_TID_A" "$MQ_TID_B" "$(mq_tid "$MQ_OG" graphs)" "$(mq_tid "$MQ_HS" bank1)"; do
    tool=$(mq_tools "$a" | grep -m1 -x "${t}_search\|${t}_.*list.*" || mq_tools "$a" | grep -m1 "^${t}_")
    local c; c=$(mq_call "$MQ_TOKEN_FILE" "$tool")
    # A pilot tool may refuse empty arguments; reaching it is what namespacing proves.
    [[ "$(mq_status_code "$c")" == 200 ]] || { mq_fail "a call to $tool answered HTTP $(mq_status_code "$c")"; return 1; }
  done
}
# One listing for the wide profile: true once every consented prefix is listed. A listing with a
# prefix outside the six sets MQ_LISTED_BAD.
MQ_NS_WANT=""
mq_ns_listed() {
  local have
  MQ_LISTING=$(mq_list "$MQ_TOKEN_FILE")
  have=$(mq_tools "$MQ_LISTING" | sed 's/_.*//' | sort -u)
  [[ -z "$(comm -23 <(printf '%s\n' "$have") <(printf '%s\n' "$MQ_NS_WANT") | sed '/^$/d')" ]] || MQ_LISTED_BAD=1
  [[ -z "$(comm -13 <(printf '%s\n' "$have") <(printf '%s\n' "$MQ_NS_WANT") | sed '/^$/d')" ]]
}
mq_protocol_versions() {
  local v a seen='{}'
  for v in 2025-03-26 2025-06-18 2025-11-25 2026-07-28; do
    a=$(mq_list "$MQ_SEC/qualify.token" --version "$v")
    seen=$(jq -c --arg v "$v" --argjson a "$a" '. + {($v): {status: $a.status, tools: ($a.tools | if . == null then null else length end)}}' <<<"$seen")
    local s; s=$(mq_status_code "$a")
    (( s >= 200 && s < 500 )) || { Q_DETAIL=$seen; mq_fail "version $v answered HTTP $s"; return 1; }
  done
  Q_DETAIL=$seen
  # A connected client survives a target-set change.
  at_cli mcp target disable "$MQ_A2" --yes >/dev/null 2>&1 || { mq_fail "could not disable a target"; return 1; }
  # Healthy alone may be the generation before the disable: wait for the target to leave first.
  mq_until "$MCP_WAIT_SECS" mq_target_not "$MQ_A2" default active && mq_until "$MCP_WAIT_SECS" mq_gateway_healthy \
    || { mq_fail "the gateway did not apply the change"; return 1; }
  mq_served "$(mq_call "$MQ_SEC/qualify.token" "${MQ_TID_A}_search")" || { mq_fail "the client failed after the target set changed"; return 1; }
  mq_consent "$MQ_A2" || return 1
  mq_until "$MCP_WAIT_SECS" mq_target_is "$MQ_A2" default active || { mq_fail "the target did not return"; return 1; }
}

# --- R11–R15: security ----------------------------------------------------------------
mq_auth_negatives() {
  local before_a before_b a bad=""
  before_a=$(mq_tool_calls "$MQ_A"); before_b=$(mq_tool_calls "$MQ_B")
  # Unreadable counters would compare equal (both empty) and prove nothing.
  [[ "$before_a" =~ ^[0-9]+$ && "$before_b" =~ ^[0-9]+$ ]] || { mq_fail "could not read the upstream counters"; return 1; }
  local admin="$MQ_SEC/admin.token"; (umask 077; printf '%s' "$API_KEY" > "$admin")
  for a in "$(mq_rpc "$admin" bearer --method tools/list)" "$(mq_rpc "$admin" apikey --method tools/list)"; do
    [[ "$(mq_status_code "$a")" == 401 ]] || bad+="the dashboard API key was not refused with 401; "
  done
  if [[ -s "$MQ_SEC/oauth.idtoken" ]]; then
    [[ "$(mq_status_code "$(mq_rpc "$MQ_SEC/oauth.idtoken" bearer --method tools/list)")" == 401 ]] || bad+="the ID token was accepted; "
  else bad+="no ID token to present; "; fi
  a=$(mq_rpc - apikey --method tools/list --header 'x-hola-profile: qualify' --header 'x-hola-principal: token:x' --header 'x-forwarded-for: 127.0.0.1' --header 'x-auth-request-user: akadmin')
  [[ "$(mq_status_code "$a")" == 401 ]] || bad+="forged identity headers were not refused; "
  mq_refused "$(mq_call "$MQ_SEC/qualify.token" "${MQ_TID_B}_admin_secret")" || bad+="an ungranted tool named directly was served; "
  [[ "$(mq_tool_calls "$MQ_A")" == "$before_a" && "$(mq_tool_calls "$MQ_B")" == "$before_b" ]] || bad+="a refused request reached an upstream; "
  # An expired access token: wait out its own lifetime (Authentik issues short ones).
  if [[ -s "$MQ_SEC/oauth.token" ]]; then
    local exp left; exp=$(cut -d. -f2 "$MQ_SEC/oauth.token" | tr '_-' '/+' | awk '{ while (length($0) % 4) $0 = $0 "="; print }' | base64 -d 2>/dev/null | jq -r '.exp // 0')
    left=$(( exp - $(date +%s) + 65 ))
    if (( left > ${MCP_EXPIRY_WAIT_MAX:-900} )); then bad+="the access token lives too long (${left}s) to prove expiry; "
    else (( left <= 0 )) || sleep "$left"
      [[ "$(mq_status_code "$(mq_rpc "$MQ_SEC/oauth.token" bearer --method tools/list)")" == 401 ]] || bad+="an expired access token was accepted; "; fi
  else bad+="no access token to let expire; "; fi
  [[ -z "$bad" ]] || { mq_fail "${bad%; }"; return 1; }
}
# mq_revoked_within <token-file> <command...> — the same open credential with a cached list: serve,
# revoke, and time until the next call is refused.
mq_revoked_within() {
  local file=$1; shift
  mq_served "$(mq_call "$file" "${MQ_TID_A}_search")" || { MQ_MS=-1; return 1; }
  local start; start=$(mq_now_ms)
  "$@" >/dev/null 2>"$MQ_DIR/revoke.err" || { MQ_MS=-1; return 1; }
  while :; do
    local c; c=$(mq_call "$file" "${MQ_TID_A}_search")
    MQ_MS=$(( $(mq_now_ms) - start ))
    mq_refused "$c" && break
    (( MQ_MS <= MCP_REVOKE_BOUND_MS )) || return 1
    sleep 0.3
  done
  (( MQ_MS <= MCP_REVOKE_BOUND_MS ))
}
mq_fresh_profile() { # mq_fresh_profile <id> — a profile with fixture-a's search and a token the gateway serves
  mq_profile "$1" && mq_grant "$1" "$MQ_A/default" search && mq_token "$1" "$1" && mq_until "$MCP_WAIT_SECS" mq_gateway_healthy \
    && mq_until "$MCP_WAIT_SECS" mq_call_served "$MQ_TOKEN_FILE"
}
mq_revocation_10s() {
  local t='{}' bad="" MQ_MS=0
  mq_fresh_profile r1 || { mq_fail "setup failed"; return 1; }
  mq_revoked_within "$MQ_TOKEN_FILE" at_cli mcp token revoke "$MQ_TOKEN_ID" --yes || bad+="token revoke; "; t=$(jq -c --argjson m "$MQ_MS" '.tokenMs = $m' <<<"$t")
  mq_fresh_profile r2 || { mq_fail "setup failed"; return 1; }
  mq_revoked_within "$MQ_TOKEN_FILE" at_cli mcp profile revoke r2 "$MQ_A/default" --yes || bad+="grant revoke; "; t=$(jq -c --argjson m "$MQ_MS" '.grantMs = $m' <<<"$t")
  mq_fresh_profile r3 || { mq_fail "setup failed"; return 1; }
  mq_revoked_within "$MQ_TOKEN_FILE" at_cli mcp profile delete r3 --yes || bad+="profile delete; "; t=$(jq -c --argjson m "$MQ_MS" '.profileMs = $m' <<<"$t")
  if [[ -s "$MQ_SEC/oauth.token" ]]; then
    local uuid; uuid=$(mq_admin_uuid)
    env "$(tt_node_tls_env)" true
    # A fresh sign-in (the earlier token has expired by now), then unbind.
    mq_oauth_pkce >/dev/null || bad+="a fresh sign-in failed; "
    mq_revoked_within_bearer "$MQ_SEC/oauth.token" at_cli mcp binding remove "$uuid" --yes || bad+="unbind; "; t=$(jq -c --argjson m "$MQ_MS" '.unbindMs = $m' <<<"$t")
    mq_until 30 mq_no_access_tokens || bad+="Authentik still holds MCP access tokens after unbind; "
  else bad+="unbind not exercised (no OAuth sign-in); "; fi
  Q_DETAIL=$t
  [[ -z "$bad" ]] || { mq_fail "not refused within ${MCP_REVOKE_BOUND_MS} ms or not exercised: ${bad%; }"; return 1; }
}
mq_revoked_within_bearer() {
  local file=$1; shift
  local p="{\"name\":\"${MQ_TID_A}_search\",\"arguments\":{}}"
  mq_served "$(mq_rpc "$file" bearer --method tools/call --params "$p")" || { MQ_MS=-1; return 1; }
  local start; start=$(mq_now_ms)
  "$@" >/dev/null 2>"$MQ_DIR/revoke.err" || { MQ_MS=-1; return 1; }
  while :; do
    local c; c=$(mq_rpc "$file" bearer --method tools/call --params "$p")
    MQ_MS=$(( $(mq_now_ms) - start ))
    mq_refused "$c" && break
    (( MQ_MS <= MCP_REVOKE_BOUND_MS )) || return 1
    sleep 0.3
  done
  (( MQ_MS <= MCP_REVOKE_BOUND_MS ))
}
mq_no_access_tokens() {
  local pk out; pk=$(mq_admin_pk)
  out=$(q_ak_api GET "/api/v3/oauth2/access_tokens/?user=$pk")
  [[ "${out%% *}" == 200 ]] && jq -e --arg c "$MQ_CLIENT_ID" '[.results[] | select(.provider.client_id == $c)] | length == 0' >/dev/null 2>&1 <<<"${out#* }"
}
mq_no_passthrough() {
  mq_fresh_profile np || { mq_fail "setup failed"; return 1; }
  mq_fixture_control "$MQ_A" /__control/reset '{}' && mq_fixture_control "$MQ_B" /__control/reset '{}' || { mq_fail "could not reset the upstream counters"; return 1; }
  mq_served "$(mq_call "$MQ_TOKEN_FILE" "${MQ_TID_A}_search")" || { mq_fail "the granted call was not served"; return 1; }
  mq_refused "$(mq_call "$MQ_TOKEN_FILE" "${MQ_TID_B}_search")" || { mq_fail "the denied target's call was served"; return 1; }
  local a b; a=$(mq_fixture_stats "$MQ_A"); b=$(mq_fixture_stats "$MQ_B")
  jq -e '(.seenHeaders | length) > 0 and all(.seenHeaders[]; .authorization == "absent" and (.names | index("x-api-key") | not))' >/dev/null 2>&1 <<<"$a" \
    || { mq_fail "fixture-a (no auth) received a credential header, or received nothing"; return 1; }
  jq -e '([.toolCalls[]] | add // 0) == 0 and .unauthorized == 0 and all(.seenHeaders[]; .names | index("x-api-key") | not)' >/dev/null 2>&1 <<<"$b" \
    || { mq_fail "the denied target received a call or a client credential"; return 1; }
  # Listing fans out to every target (a stated limit); those requests carry only the upstream's own token.
  Q_DETAIL=$(jq -c '{deniedRequests: .requests, deniedToolCalls: ([.toolCalls[]] | add // 0)}' <<<"$b")
}
# R14: known secret values are absent from the server, gateway, adapter and Traefik logs, the
# rendered gateway config, a backup archive of hola-data, status, `hola doctor` output and the
# support bundle. Two lists: Hola's own credentials (the MCP tokens, the OAuth access and ID tokens,
# the dashboard API key) are searched on every surface, and fixture-b's FIXTURE_TOKEN is searched on
# every surface but one: the store where Hola keeps an app's own configuration, which holds the value
# the operator set by design (FR-031, owner-only files). That store is, inside the archive, exactly
# fixture-b's release manifests and runtime .env (deployment.ts) and the install drafts and their
# finalized manifests (draft.ts). Anywhere else, the server's own log files under /data/logs
# included, the app's value is a leak.
mq_redaction() {
  local values="$MQ_SEC/values" app_values="$MQ_SEC/app-values" f
  { for f in "$MQ_SEC"/*.token "$MQ_SEC"/*.idtoken; do [[ -s "$f" ]] && { cat "$f"; echo; }; done
    echo "$API_KEY"; } | awk 'length($0) >= 16' > "$values"
  printf '%s\n' "$MQ_FIXTURE_TOKEN" | awk 'length($0) >= 16' > "$app_values"
  [[ -s "$values" && -s "$app_values" ]] || { mq_fail "no secret values to look for"; return 1; }
  [[ "$MQ_B" =~ ^[A-Za-z0-9_-]+$ ]] || { mq_fail "fixture-b has no usable deployment id"; return 1; }
  # The VM greps; only surface names come back. The values travel on stdin, never on a command line.
  at_ssh "umask 077; cat > /tmp/mcpq/values" < "$values" && at_ssh "umask 077; cat > /tmp/mcpq/app-values" < "$app_values" \
    || { mq_fail "could not copy the sweep list"; return 1; }
  local store="deployments/$MQ_B/releases/[^/]+/manifest\.json|deployments/$MQ_B/runtime/\.env|drafts/[^/]+/draft\.json|drafts/[^/]+/finalized/manifest\.json"
  local found
  found=$(at_ssh 'cd /tmp/mcpq && rm -rf sweep && mkdir sweep
    for c in hola-server hola-mcp-gateway hola-mcp-auth traefik; do docker logs $c > sweep/$c.log 2>&1; done
    docker exec hola-server sh -c "cat /data/runtime/mcp/gateway/*.yaml" > sweep/rendered-config 2>/dev/null
    docker run --rm -v hola_hola-data:/data:ro -v $PWD/sweep:/out alpine:3.20 tar czf /out/backup.tgz -C /data . && mkdir sweep/backup && tar xzf sweep/backup.tgz -C sweep/backup && rm sweep/backup.tgz
    test -s sweep/hola-server.log && test -s sweep/rendered-config && test -d sweep/backup/deployments || echo MISSING-SURFACE
    grep -rlFf values sweep || true
    find sweep -regextype posix-extended -type f ! -regex '"'sweep/backup/($store)'"' -print0 | xargs -0 -r grep -lFf app-values || true
    rm -f values app-values') || { mq_fail "the sweep could not run on the VM"; return 1; }
  [[ "$found" != *MISSING-SURFACE* ]] || { mq_fail "a surface to sweep is empty"; return 1; }
  at_cli mcp status --json > "$MQ_DIR/sweep-status.json" 2>&1
  # .log, not .txt: kept logs are scrubbed by extension, and this one matters most when it leaks.
  at_cli doctor --export "$MQ_DIR/support-bundle.json" --yes --force > "$MQ_DIR/sweep-doctor.log" 2>&1
  [[ -s "$MQ_DIR/support-bundle.json" ]] || { mq_fail "hola doctor --export wrote nothing"; return 1; }
  local local_found; local_found=$(grep -lF -f "$values" -f "$app_values" "$MQ_DIR/sweep-status.json" "$MQ_DIR/support-bundle.json" "$MQ_DIR/sweep-doctor.log" 2>/dev/null || true)
  [[ -z "$found$local_found" ]] || {
    mq_fail "a secret value appears in: $( { sed -n 's#^sweep/##p' <<<"$found"; xargs -r -n1 basename <<<"$local_found"; } | sort -u | paste -sd' ' -)"; return 1; }
}
mq_malicious_input() {
  local base="$MQ_LIB_DIR/mcp-fixtures/fixture-a" bad="" i=0 filter refs=()
  for filter in \
    '.mcp[0].path = "/mcp/../admin"' '.mcp[0].path = "/%2e%2e/"' '.mcp[0].path = "http://169.254.169.254/"' \
    '.mcp[0].path = "/mcp?x=1"' '.mcp[0].service = "upstream.internal"' '.mcp[0].id = "a\"||true"'; do
    i=$(( i + 1 ))
    jq --arg v "1.0.$i" "$filter | .name = \"fixture-bad\" | .version = \$v" "$base/manifest.json" > "$MQ_DIR/bad-$i.json"
    mq_push fixture-bad "1.0.$i" "$MQ_DIR/bad-$i.json" "$base/compose.yaml" || return 1
    refs+=("fixture-bad:1.0.$i")
  done
  mq_publish_catalog fixture-a:1.0.0 fixture-b:1.0.0 "${refs[@]}" || return 1
  at_cli refresh --source "$MQ_SOURCE" >/dev/null 2>&1 || true
  for (( i = 1; i <= ${#refs[@]}; i++ )); do
    mq_install_fixture "fixture-bad@1.0.$i" "bad-$i" || return 1
    [[ -z "$(jq -r --arg d "$AT_DEPLOY_ID" '.[] | select(.deploymentId == $d) | .endpointId' <<<"$(mq_rows)")" ]] || bad+="manifest $i registered an endpoint; "
    at_cli uninstall "$AT_DEPLOY_ID" --yes >/dev/null 2>&1 || true
  done
  mq_fixture_control "$MQ_A" /__control/mode '{"mode":"redirect"}' || { mq_fail "could not set the upstream mode"; return 1; }
  local a; a=$(mq_call "$MQ_SEC/qualify.token" "${MQ_TID_A}_search")
  mq_fixture_control "$MQ_A" /__control/mode '{"mode":"ok"}'
  { mq_refused "$a" && [[ "$(mq_status_code "$a")" != 30* ]]; } || bad+="an upstream redirect reached the client; "
  for filter in "--host evil.$DOMAIN_BASE" "--host 127.0.0.1.nip.io"; do
    # shellcheck disable=SC2086
    [[ "$(mq_status_code "$(mq_list "$MQ_SEC/qualify.token" $filter)")" == 404 ]] || bad+="a foreign Host ($filter) got a route; "
  done
  a=$(mq_list "$MQ_SEC/qualify.token" --header 'origin: https://evil.example')
  [[ "$(mq_status_code "$a")" == 403 ]] || bad+="a browser Origin was answered HTTP $(mq_status_code "$a"); "
  [[ -z "$bad" ]] || { mq_fail "${bad%; }"; return 1; }
}

# --- R16–R23: isolation, lifecycle, faults, bounds ------------------------------------
mq_ctr_ip() { at_ssh "docker inspect --format '{{range .NetworkSettings.Networks}}{{.IPAddress}} {{end}}' $1" | tr -d '\r\n'; }
# The gateway's address on the app's own network. Empty when the app has no running container as
# well as when the gateway is not on its network: `docker ps -q` names running containers alone, and
# a stopped container has no address and no namespace to probe from, so the running-only lookup is
# right; mq_reach_negatives tells the two causes apart before it reads this (the rc.24 real-host run
# reported "no address" for a fixture container that had exited).
mq_gw_ip_for() {
  at_ssh "n=\$(docker inspect --format '{{range \$k, \$v := .NetworkSettings.Networks}}{{\$k}} {{end}}' $(mq_app_container "$1") | awk '{print \$1}'); docker inspect --format \"{{(index .NetworkSettings.Networks \\\"\$n\\\").IPAddress}}\" hola-mcp-gateway" | tr -d '\r\n '
}
# --- evidence of the isolation round trip ----------------------------------------------
# What the rc.24 real-host failure ("the gateway has no address on the app network") left no trace
# of: the fixtures' containers, the gateway's networks and the fixtures' recent jobs. Network and
# container names only, never an address; a job's error has addresses and the host's domain
# replaced (the report scrubber removes credentials, not addresses).
# MQ_JQ_SCRUB: a jq `scrub` that does that to a string, reading $dom (the domain, or "").
# shellcheck disable=SC2016 # a jq program: $dom is jq's
MQ_JQ_SCRUB='def scrub: if type != "string" then . else
  gsub("[0-9]{1,3}(\\.[0-9]{1,3}){3}"; "<address>")
  | gsub("[0-9A-Fa-f:]*::[0-9A-Fa-f:]*|([0-9A-Fa-f]{1,4}:){2,7}[0-9A-Fa-f]{1,4}"; "<address>")
  | (if $dom == "" then . else gsub("[A-Za-z0-9.-]*" + ($dom | gsub("\\."; "\\.")); "<host>") end)
  | .[0:240] end;'
# mq_ctr_states <label> <deployment> [<label> <deployment>...] — every container of each
# deployment's Compose project (hola-<id>), running or not, as a JSON array of {app, name, status,
# exitCode, startedAt, restartPolicy}; one with none gives {app, name: null, status: "no container"}. By the
# project label, not a name filter, so fixture-a's id does not also match another deployment.
mq_ctr_states() {
  local cmd="" labels=() i args=("$@")
  for (( i = 0; i + 1 < ${#args[@]}; i += 2 )); do
    labels+=("${args[i]}")
    [[ "${args[i+1]}" =~ ^[A-Za-z0-9_-]+$ && "${args[i]}" =~ ^[A-Za-z0-9_-]+$ ]] || continue
    cmd+="for c in \$(docker ps -aq --filter label=com.docker.compose.project=hola-${args[i+1]}); do docker inspect --format '${args[i]} {{.Name}} {{.State.Status}} {{.State.ExitCode}} {{.State.StartedAt}} {{.HostConfig.RestartPolicy.Name}}' \$c; done; "
  done
  { [[ -z "$cmd" ]] || at_ssh "$cmd" 2>/dev/null || true; } | tr -d '\r' | jq -Rnc --args \
    '[inputs | select(length > 0) | split(" ") | {app: .[0], name: (.[1] // "" | ltrimstr("/")), status: .[2], exitCode: (.[3] | tonumber? // .), startedAt: .[4], restartPolicy: (.[5] // "")}] as $r
     | $r + [$ARGS.positional[] as $a | select(($r | map(.app) | index($a)) == null) | {app: $a, name: null, status: "no container"}]' \
    "${labels[@]}"
}
# mq_gw_networks — the names of the networks the gateway container is on, as a JSON array.
mq_gw_networks() {
  at_ssh "docker inspect --format '{{range \$k,\$v := .NetworkSettings.Networks}}{{\$k}} {{end}}' hola-mcp-gateway" 2>/dev/null \
    | tr -d '\r' | jq -Rnc '[inputs | split(" ")[] | select(length > 0)]'
}
# mq_jobs <label> <deployment> [...] — the five newest jobs of each deployment (GET /api/jobs, newest
# first), as a JSON array of {app, kind, status, startedAt, finishedAt, error}.
mq_jobs() {
  local rows="[]" more body i args=("$@")
  for (( i = 0; i + 1 < ${#args[@]}; i += 2 )); do
    [[ "${args[i+1]}" =~ ^[A-Za-z0-9_-]+$ ]] || continue
    # shellcheck disable=SC2046 # tt_curl_tls is one flag pair or nothing
    body=$(curl $(tt_curl_tls) -sS --max-time 20 -H "Authorization: Bearer $API_KEY" \
      "$DASHBOARD_URL/api/jobs?deploymentId=${args[i+1]}&limit=5" 2>/dev/null) || body=""
    more=$(jq -c --arg app "${args[i]}" --arg dom "${DOMAIN_BASE:-}" "$MQ_JQ_SCRUB"'
      [.items[] | {app: $app, kind: .type, status, startedAt, finishedAt, error: ((.error // null) | scrub)}]' <<<"$body" 2>/dev/null) \
      && [[ -n "$more" ]] || more=$(jq -nc --arg app "${args[i]}" '[{app: $app, kind: null, status: "jobs not readable"}]')
    rows=$(jq -c --argjson m "$more" '. + $m' <<<"$rows")
  done
  printf '%s\n' "$rows"
}
# --- every deployment the phase installed --------------------------------------------
# mq_dep_statuses — every deployment's recorded status, as a JSON array of {id, status}; null when
# the API cannot be read.
mq_dep_statuses() {
  local v
  v=$(at_cli deployments --json 2>/dev/null | jq -c '[.items[] | {id, status}]' 2>/dev/null) || v=""
  printf '%s\n' "${v:-null}"
}
# mq_collect_all — MQ_ALL: `<name> <deployment>` pairs, flat, of every deployment the phase
# installed that is still installed (an uninstalled one drops out; all of them when the list cannot
# be read). Every installed deployment is the harness's own: the VM is created for the phase.
MQ_ALL=()
mq_collect_all() {
  local listed e
  listed=$(mq_dep_statuses)
  MQ_ALL=()
  for e in "${MQ_INSTALLED[@]}"; do
    [[ "$listed" == null ]] || jq -e --arg id "${e#* }" 'any(.[]; .id == $id)' >/dev/null 2>&1 <<<"$listed" || continue
    MQ_ALL+=("${e%% *}" "${e#* }")
  done
}
# --- waiting for the deployments' own operations to settle --------------------------------
# A switch of the isolation mode, a restore or a restart of the server leaves the apps' recovery
# jobs behind it, and the server runs one operation per deployment at a time. The rc.26 real-host
# run judged the round trip while fixture-b's recovery start was still queued ("fixture-b has no
# running container to probe"), and the next case's upgrade was refused because fixture-a's start
# was still running ("Another operation is already running for this deployment"). Its second run
# found Omnigraph, which the round trip had never waited for, down 17 minutes later
# (mcp-pilot-scope: a 502 from its route, no tool through the gateway). Settled means, for every
# named deployment: no queued or running job (mq_jobs, the same query the snapshots use), the
# recorded status `running`, and every container running, except a one-shot (restart policy `no`,
# as an init service declares) that exited 0. A deployment whose every container exited 0 is down,
# not finished: at least one must run.
: "${MCP_SETTLE_SECS:=300}"
MQ_SETTLE_ARGS=(); MQ_SETTLE_BASE="[]"; MQ_PENDING=""; MQ_SETTLE_FAILED=""
# A job's identity across reads; the API's id is not in mq_jobs' rows.
# shellcheck disable=SC2016 # a jq program
MQ_JQ_JOB_KEY='def jobkey: "\(.app)|\(.kind)|\(.startedAt)";'
# MQ_JQ_PENDING: what keeps the named deployments ($ARGS.positional, label/deployment pairs) from
# settled, as one string, from the jobs ($j), the containers ($c) and the statuses ($s, or null).
# shellcheck disable=SC2016 # a jq program
MQ_JQ_PENDING='def ctr: "\(.name // "-") \(.status)\(if .exitCode != null and .status != "running" then " (\(.exitCode))" else "" end)";
  def oneshot: (.restartPolicy // "") as $p | $p == "no" or $p == "";
  def ok: .status == "running" or (oneshot and .status == "exited" and .exitCode == 0);
  [$ARGS.positional | range(0; length; 2) as $i | {app: .[$i], id: .[$i + 1]}] as $deps
  | ([$j[] | select(.status == "queued" or .status == "running") | "\(.app) \(.kind) \(.status) since \(.startedAt // "-")"]
    + [$j[] | select(.status == "jobs not readable") | "\(.app) jobs not readable"]
    + [$deps[] | .app as $a | .id as $id
       | ([$c[] | select(.app == $a)]) as $mine
       | (if $s == null then [] else
            (([$s[] | select(.id == $id) | .status] | first) // "not listed") as $st
            | if $st == "running" then [] else
                ([$j[] | select(.app == $a)] | first) as $last
                | ["\($a) reads \($st)\(if $last.status == "failed" then " (last job: \($last.kind) failed: \($last.error // "no error recorded"))" else "" end)"]
              end end)
         + (if ($mine | any(.status == "running")) then [] else ["\($a) has no running container"] end)
         + [$mine[] | select(.name != null and (ok | not)) | "\($a) \(ctr)"]
       | .[]])
  | join(", ")'
# mq_settle_poll — one look. True when settled, or when a job failed that had not failed when the
# wait began (MQ_SETTLE_FAILED names it, with its error scrubbed by mq_jobs), so the wait stops at
# once on a real failure. Otherwise false, with MQ_PENDING naming what is still pending.
mq_settle_poll() {
  local jobs ctrs sts args=("${MQ_SETTLE_ARGS[@]}")
  jobs=$(mq_jobs "${args[@]}")
  MQ_SETTLE_FAILED=$(jq -r --argjson base "$MQ_SETTLE_BASE" "$MQ_JQ_JOB_KEY"'
    [.[] | select(.status == "failed" and (jobkey as $k | $base | index($k) | not))
     | "\(.app)'"'"'s \(.kind) job failed: \(.error // "no error recorded")"] | join("; ")' <<<"$jobs" 2>/dev/null) || MQ_SETTLE_FAILED=""
  [[ -z "$MQ_SETTLE_FAILED" ]] || return 0
  ctrs=$(mq_ctr_states "${args[@]}"); sts=$(mq_dep_statuses)
  MQ_PENDING=$(jq -rn --argjson j "${jobs:-[]}" --argjson c "${ctrs:-[]}" --argjson s "${sts:-null}" \
    "$MQ_JQ_PENDING" --args "${args[@]}" 2>/dev/null) || MQ_PENDING="the deployments' state could not be read"
  [[ -z "$MQ_PENDING" ]]
}
# mq_await_settled <secs> <label> <deployment> [...] — wait until the deployments are settled. Fails
# at once when a job fails during the wait, naming the app and the job's error; fails at the limit
# naming what is still pending. A job that had already failed when the wait began (the one the switch
# interrupted) is history, not a failure of the recovery.
mq_await_settled() {
  local secs=$1; shift
  MQ_SETTLE_ARGS=("$@"); MQ_PENDING=""; MQ_SETTLE_FAILED=""
  MQ_SETTLE_BASE=$(mq_jobs "$@" | jq -c "$MQ_JQ_JOB_KEY"'[.[] | select(.status == "failed") | jobkey]' 2>/dev/null) || MQ_SETTLE_BASE="[]"
  [[ -n "$MQ_SETTLE_BASE" ]] || MQ_SETTLE_BASE="[]"
  if mq_until "$secs" mq_settle_poll; then
    [[ -z "$MQ_SETTLE_FAILED" ]] || { mq_fail "a recovery job failed: $MQ_SETTLE_FAILED"; return 1; }
    return 0
  fi
  mq_fail "not settled within ${secs}s: ${MQ_PENDING:-pending}"
}
# mq_await_all_settled <secs> — mq_await_settled for every deployment the phase installed.
mq_await_all_settled() {
  mq_collect_all
  (( ${#MQ_ALL[@]} > 0 )) || return 0
  mq_await_settled "$1" "${MQ_ALL[@]}"
}
# mq_no_operation <before what> <label> <deployment> [...] — a case's precondition: no operation of
# the named deployments still in progress, and each running, before the case starts its own.
mq_no_operation() {
  local what=$1; shift
  mq_await_settled "$MCP_SETTLE_SECS" "$@" || { mq_fail "precondition, before $what: $Q_REASON"; return 1; }
}
# mq_server_log <label> <deployment> [...] — the last MQ_LOG_LINES lines of hola-server's log that
# name each deployment, as a JSON array of {app, lines}, each line scrubbed as mq_jobs scrubs a
# job's error (no address, no host name; the report scrubber removes the run's secrets). At most
# MQ_LOG_BYTES of lines per deployment, the newest kept: the detail is passed to jq as one argument,
# which Linux bounds at 128 KiB.
: "${MQ_LOG_LINES:=40}" "${MQ_LOG_BYTES:=8000}"
mq_server_log() {
  local rows="[]" more i args=("$@")
  for (( i = 0; i + 1 < ${#args[@]}; i += 2 )); do
    [[ "${args[i+1]}" =~ ^[A-Za-z0-9_-]+$ ]] || continue
    more=$({ at_ssh "docker logs --tail 5000 hola-server 2>&1 | grep -F -- '${args[i+1]}' | tail -n $MQ_LOG_LINES" 2>/dev/null || true; } \
      | tr -d '\r' | jq -Rnc --arg app "${args[i]}" --arg dom "${DOMAIN_BASE:-}" --argjson cap "$MQ_LOG_BYTES" "$MQ_JQ_SCRUB"'
        [inputs | select(length > 0) | scrub] | reverse
        | reduce .[] as $l ({n: 0, full: false, out: []};
            if .full or .n + ($l | length) > $cap then .full = true else {n: (.n + ($l | length)), full: false, out: (.out + [$l])} end)
        | {app: $app, lines: (.out | reverse)}' 2>/dev/null) \
      && [[ -n "$more" ]] || more=$(jq -nc --arg app "${args[i]}" '{app: $app, lines: null}')
    rows=$(jq -c --argjson m "$more" '. + [$m]' <<<"$rows")
  done
  printf '%s\n' "$rows"
}
# mq_snapshot — {containers, deployments, gatewayNetworks, jobs, serverLog} for every deployment the
# phase installed (mq_collect_all): each container's name, status, exit code, start time and restart
# policy, each
# deployment's recorded status, the gateway's network names, the recent jobs and the server's log
# lines naming each one. Names only, never an address.
mq_snapshot() {
  local c n j st lg
  mq_collect_all
  c=$(mq_ctr_states "${MQ_ALL[@]}"); n=$(mq_gw_networks); j=$(mq_jobs "${MQ_ALL[@]}"); st=$(mq_dep_statuses)
  lg=$(mq_server_log "${MQ_ALL[@]}")
  jq -nc --argjson c "${c:-[]}" --argjson n "${n:-[]}" --argjson j "${j:-[]}" --argjson st "${st:-null}" --argjson lg "${lg:-[]}" \
    --args '[$ARGS.positional | range(0; length; 2) as $i | {app: .[$i], id: .[$i + 1]}] as $deps
    | {containers: $c,
       deployments: [$deps[] | .id as $id | {app, id, status: (if $st == null then "not readable" else (([$st[] | select(.id == $id) | .status] | first) // "not listed") end)}],
       gatewayNetworks: $n, jobs: $j, serverLog: $lg}' "${MQ_ALL[@]}"
}
# mq_unprobed <why> — mq_reach_negatives could not probe: fail with the containers and the gateway's
# networks in the reason and the detail.
mq_unprobed() {
  local snap; snap=$(mq_snapshot)
  Q_DETAIL=$snap
  mq_fail "$1 ($(jq -r '[(.containers[] | "\(.app) \(.name // "-") \(.status)\(if .exitCode != null and .status != "running" then " (\(.exitCode))" else "" end)"),
    "the gateway on \(.gatewayNetworks | length) networks: \(.gatewayNetworks | join(" "))"] | join("; ")' <<<"$snap"))"
}
# The round trip's snapshot, taken once: at the first failing step, else at the end (MQ_RT_SNAP
# gains {at}). mq_rt_bad <why> takes it and adds <why> to the caller's `bad`.
MQ_RT_SNAP=""
mq_rt_snapshot() {
  [[ -z "$MQ_RT_SNAP" ]] || return 0
  MQ_RT_SNAP=$(jq -c --arg at "$1" '{at: $at} + .' <<<"$(mq_snapshot)")
}
mq_rt_bad() { mq_rt_snapshot "$1"; bad+="$1; "; }
# The caller probe, run in an app's network namespace with a valid credential on stdin: one
# tools/call of a granted tool to the gateway's data-plane address. It prints `CODE <status>` when an
# HTTP answer came back, else `ERR <wget's last line>`. Single quotes are not allowed in it: it is
# passed to the probe container inside them.
# shellcheck disable=SC2016  # expanded by the probe container's sh
MQ_CALLER_SCRIPT='read -r K; o=$(wget -S -q -T 8 -O /dev/null --header "x-api-key: $K" --header "content-type: application/json" --header "accept: application/json, text/event-stream" --post-data "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"tools/call\",\"params\":{\"name\":\"$2\",\"arguments\":{}}}" "$1" 2>&1); c=$(printf "%s\n" "$o" | sed -n "s/^ *HTTP\/[0-9.]* \([0-9][0-9][0-9]\).*/\1/p" | head -1); if [ -n "$c" ]; then echo "CODE $c"; else echo "ERR $(printf "%s\n" "$o" | tail -1)"; fi'
# mq_reach_record — the per-probe rows of the last q_probe_blocked as a JSON array, one
# {target, by, result} per probe (result: blocked, REACHED or not reported). An address is recorded
# by its label, never itself: the report keeps no platform addresses.
mq_reach_record() {
  local i res
  for i in "${!MQ_RT[@]}"; do
    if grep -qxF "BLOCKED ${MQ_RT[$i]}" <<<"$Q_PROBE_OUT"; then res=blocked
    elif grep -qxF "REACH ${MQ_RT[$i]}" <<<"$Q_PROBE_OUT"; then res=REACHED
    else res="not reported"; fi
    printf '%s\t%s\t%s\n' "${MQ_RN[$i]}" "${MQ_RB[$i]}" "$res"
  done | jq -Rnc '[inputs | split("\t") | {target: .[0], by: .[1], result: .[2]}]'
}
# mq_reach_add <target> <by> <host:port>... — queue probes of one target for mq_reach_negatives.
mq_reach_add() { local name=$1 by=$2 t n=0; shift 2; for t in "$@"; do n=$(( n + 1 )); MQ_RT+=("$t"); MQ_RN+=("$name"); MQ_RB+=("${by/\#/$n}"); done; }
MQ_RT=(); MQ_RN=(); MQ_RB=()
mq_reach_negatives() {
  local ctr gw b_ctr t probes rc=0
  ctr=$(mq_app_container "$MQ_A")
  [[ -n "$(mq_app_cid "$MQ_A")" ]] || { mq_unprobed "fixture-a has no running container to probe from"; return 1; }
  gw=$(mq_gw_ip_for "$MQ_A"); [[ -n "$gw" ]] || { mq_unprobed "the gateway has no address on fixture-a's network"; return 1; }
  [[ "$MQ_B" =~ ^[A-Za-z0-9_-]+$ ]] || { mq_fail "fixture-b has no usable deployment id"; return 1; }
  b_ctr=$(mq_app_cid "$MQ_B"); [[ -n "$b_ctr" ]] || { mq_fail "fixture-b has no running container to probe"; return 1; }
  MQ_RT=(); MQ_RN=(); MQ_RB=()
  # Each target by name and by every address: a name probe alone passes on a name-resolution miss.
  # The platform containers' addresses are the ones on networks fixture-a is not on (q_ip_targets,
  # as isolation-platform builds them); the gateway, the one container on both the app's network
  # and the platform's, is probed on the app's network too. fixture-b: all of its addresses, and
  # its routing alias.
  for t in hola-mcp-auth:9001 hola-server:3001 hola-mcp-gateway:15000; do
    mq_reach_add "$t" name "$t"
    q_ip_targets "$ctr" "$t" || { mq_fail "$Q_REASON"; return 1; }
    # shellcheck disable=SC2086 # Q_IP_TARGETS is ip:port words
    mq_reach_add "$t" "address # (another network)" $Q_IP_TARGETS
  done
  mq_reach_add hola-mcp-gateway:15000 "address (the app's network)" "$gw:15000"
  mq_reach_add fixture-b:8080 "name ($MQ_B)" "$MQ_B:8080"
  t=$(mq_ctr_ip "$b_ctr" | tr -s ' ' '\n' | grep -E '^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$' | sed 's/$/:8080/' | paste -sd' ' -)
  [[ -n "$t" ]] || { mq_fail "fixture-b has no address to probe"; return 1; }
  # shellcheck disable=SC2086 # ip:port words
  mq_reach_add fixture-b:8080 "address #" $t
  q_probe_blocked "$ctr" "${MQ_RT[@]}" || rc=1
  probes=$(mq_reach_record)
  Q_DETAIL=$(jq -nc --argjson p "$probes" '{probes: $p}')
  if (( rc != 0 )); then
    t=$(jq -r '[.[] | select(.result != "blocked") | "\(.target) by \(.by) \(.result)"] | join(", ")' <<<"$probes")
    # Q_REASON names the probes by label; a run or control failure keeps q_probe_blocked's own.
    [[ -z "$t" ]] || Q_REASON="from fixture-a's network: $t"
    return 1
  fi
  # The front rule is the gateway's frontendPolicies.networkAuthorization (render.ts): it is
  # evaluated per connection, before any route policy, so the adapter is never called and the
  # designed refusal is a closed connection, not an HTTP status (spec.md "Network and Isolation",
  # amended 2026-12-17, CIDR-NETAUTHZ; contracts/attachment-row.md item 8). A 403 is accepted as a
  # refusal as well. Any other answer fails, and so does a call that reached the upstream.
  [[ "$MQ_TID_A" =~ ^[A-Za-z0-9_-]+$ ]] || { mq_fail "fixture-a has no usable target id"; return 1; }
  local out before after
  before=$(mq_tool_calls "$MQ_A")
  [[ "$before" =~ ^[0-9]+$ ]] || { mq_fail "could not read fixture-a's call counter"; return 1; }
  out=$(at_ssh "docker run --rm -i --network container:$ctr $PROBE_IMAGE sh -c '$MQ_CALLER_SCRIPT' sh http://$gw:3000/mcp ${MQ_TID_A}_search" < <(cat "$MQ_SEC/qualify.token"; echo)) \
    || { mq_fail "the caller probe did not run"; return 1; }
  out=$(tr -d '\r' <<<"$out" | tail -1)
  after=$(mq_tool_calls "$MQ_A")
  [[ "$after" == "$before" ]] || { mq_fail "a caller on the app network with a valid credential reached the upstream ('${out:-no answer}')"; return 1; }
  case "$out" in
    "CODE 403") Q_DETAIL=$(jq -nc --argjson p "$probes" '{caller: "HTTP 403", probes: $p}') ;;
    "ERR "*) grep -qiE 'connection reset|connection refused|error getting response' <<<"$out" \
      || { mq_fail "a caller on the app network got '${out#ERR }', want the connection refused or reset (or 403)"; return 1; }
      Q_DETAIL=$(jq -nc --arg e "${out#ERR }" --argjson p "$probes" '{caller: $e, probes: $p}') ;;
    *) mq_fail "a caller on the app network with a valid credential got '${out:-no answer}', want the connection refused or reset (or 403)"; return 1 ;;
  esac
}
# mq_compose_version [server] — a Docker Compose version, `unknown` when it cannot be read. With
# `server`, the Compose inside hola-server, which is the one Hola runs every `up` with; without, the
# host's. The round trip records both, passed or failed: what the first `up` after an interrupted
# recreate does depends on it (#854), and the host's alone named the wrong one (the rc.25 run's
# server ran 5.8.1).
mq_compose_version() {
  local v cmd="docker compose version --short"
  [[ "${1:-}" == server ]] && cmd="docker exec hola-server $cmd"
  v=$(at_ssh "$cmd" 2>/dev/null | tr -d '\r' | tail -1) || v=""
  [[ "$v" =~ ^v?[0-9]+\.[0-9]+\.[0-9]+([-+][0-9A-Za-z.-]+)?$ ]] || v=unknown
  printf '%s' "$v"
}
mq_isolation_roundtrip() {
  local bad="" neg="" compose host_compose
  MQ_RT_SNAP=""
  compose=$(mq_compose_version server)
  host_compose=$(mq_compose_version)
  if mq_apply_env HOLA_APP_NETWORK_ISOLATION legacy; then
    mq_status_is '.provider.state == "denied"' || mq_rt_bad "MCP is not denied under legacy isolation"
    mq_served "$(mq_call "$MQ_SEC/qualify.token" "${MQ_TID_A}_search")" && mq_rt_bad "a call was served under legacy isolation"
    # Each restart of the server queues one restart per app, and the next switch cuts short the ones
    # still running (the rc.26 second run: Omnigraph, whose shutdown is the slowest, was left down).
    # So every deployment the phase installed settles before the switch back, and again after it.
    mq_await_all_settled "$MCP_SETTLE_SECS" || mq_rt_bad "recovery after the switch to legacy: $Q_REASON"
    if mq_apply_env HOLA_APP_NETWORK_ISOLATION enforce; then
      mq_until 180 mq_target_is "$MQ_A" default active || mq_rt_bad "the attachment was not restored"
      mq_until 180 mq_gateway_healthy || mq_rt_bad "the gateway did not converge"
      mq_until 120 mq_call_ok || mq_rt_bad "calls are not served again"
      # The switch interrupts the apps' jobs and the server queues their recovery; the negatives
      # probe fixture-b's container, so they wait for every deployment to settle (the rc.26
      # real-host run probed while fixture-b's recovery start was still queued). A recovery that
      # fails, or does not settle, fails the case here, and the negatives are not run.
      Q_DETAIL=""
      if mq_await_all_settled "$MCP_SETTLE_SECS"; then
        mq_reach_negatives || mq_rt_bad "negatives after the round trip: $Q_REASON"
      else
        mq_rt_bad "recovery after the round trip: $Q_REASON"
      fi
      neg=${Q_DETAIL:-}
    else
      mq_rt_bad "applying enforce isolation: $Q_REASON"
    fi
  else
    mq_rt_bad "applying legacy isolation: $Q_REASON"
  fi
  mq_rt_snapshot end
  # The snapshot, then the reach negatives' own rows when that step ran (absent when it stopped
  # before probing, or was not reached).
  Q_DETAIL=$(jq -nc --argjson s "$MQ_RT_SNAP" --argjson n "${neg:-null}" --arg cv "$compose" --arg hcv "$host_compose" \
    '$s + {composeVersion: $cv, hostComposeVersion: $hcv, negatives: (if ($n // {}) | has("probes") then "probed" else "not probed" end)} + (($n // {}) | {probes, caller} | with_entries(select(.value != null)))')
  [[ -z "$bad" ]] || { mq_fail "${bad%; }"; return 1; }
}
mq_call_ok() { mq_served "$(mq_call "$MQ_SEC/qualify.token" "${MQ_TID_A}_search")"; }
mq_call_not_ok() { ! mq_call_ok; }
mq_consent_upgrade() {
  local base="$MQ_LIB_DIR/mcp-fixtures/fixture-a"
  # The server refuses an upgrade while another operation on the deployment runs (the rc.26 run:
  # fixture-a's recovery start from the round trip was still running, and this case failed in 2 s).
  mq_no_operation "the upgrade" fixture-a "$MQ_A" || return 1
  jq '.version = "1.1.0" | .mcp[0].path = "/mcp/"' "$base/manifest.json" > "$MQ_DIR/upgrade.json"
  mq_push fixture-a 1.1.0 "$MQ_DIR/upgrade.json" "$base/compose.yaml" && mq_publish_catalog fixture-a:1.0.0 fixture-a:1.1.0 fixture-b:1.0.0 || return 1
  at_cli refresh --source "$MQ_SOURCE" >/dev/null 2>&1 || true
  at_cli upgrade "$MQ_A" --app-version 1.1.0 > "$MQ_DIR/upgrade.log" 2>&1 || { mq_fail "upgrade to 1.1.0 failed"; return 1; }
  mq_until "$MCP_WAIT_SECS" mq_target_not "$MQ_A" default active || { mq_fail "a widened endpoint stayed active without new consent"; return 1; }
  mq_until "$MCP_WAIT_SECS" mq_call_not_ok || { mq_fail "a widened endpoint was still served"; return 1; }
  at_cli rollback "$MQ_A" > "$MQ_DIR/rollback.log" 2>&1 || { mq_fail "rollback failed"; return 1; }
  local state; state=$(mq_target_state "$MQ_A" default)
  Q_DETAIL=$(jq -nc --arg s "$state" '{stateAfterRollback: $s}')
  if [[ "$state" != active ]]; then mq_consent "$MQ_A" || return 1; fi
  mq_until "$MCP_WAIT_SECS" mq_target_is "$MQ_A" default active || { mq_fail "the target is not active after rollback and consent"; return 1; }
  MQ_TID_A=$(mq_tid "$MQ_A" default)
  mq_grant qualify "$MQ_A/default" search,echo || { mq_fail "could not re-grant"; return 1; }
}
# mq_data_volume <tar|restore>. The archive is taken with the control plane stopped. The restore
# follows the documented platform restore (packages/compose/README.md § Backup & restore,
# docs/DISASTER_RECOVERY.md § 5): the whole stack down, the volume replaced, the stack up. Traefik
# mounts hola-data read-only and its file provider watches /data/runtime/traefik: deleting that
# directory under a running Traefik ends the watch for good, so it keeps the routes it had and never
# loads another (the third real-host run: an app installed after the restore answered 404 until
# Traefik alone was restarted). mkdir -p is what traefik-init does on every start.
mq_data_volume() {
  local log="$MQ_DIR/restore.log"
  if [[ "$1" == tar ]]; then
    at_ssh "docker stop hola-server hola-mcp-gateway hola-mcp-auth >/dev/null && docker run --rm -v hola_hola-data:/data -v /tmp/mcpq:/b alpine:3.20 sh -c 'tar czf /b/hola-data.tgz -C /data .' && docker start hola-mcp-auth hola-server hola-mcp-gateway >/dev/null" \
      || { mq_fail "could not tar the hola-data volume"; return 1; }
  else
    at_ssh "cd /opt/hola && ./scripts/down.sh && docker run --rm -v hola_hola-data:/data -v /tmp/mcpq:/b alpine:3.20 sh -c 'find /data -mindepth 1 -delete && tar xzf /b/hola-data.tgz -C /data && mkdir -p /data/runtime/traefik' && ./scripts/up.sh" > "$log" 2>&1 \
      || { mq_fail "could not restore the hola-data volume (logs/vm-qualify-mcp/mcp/restore.log)"; return 1; }
  fi
  q_retry 300 q_verify_stack || return 1
  # The server was restarted either way, and the next step is a CLI call.
  mq_api_ready || return 1
  [[ "$1" == tar ]] && return 0
  # The whole stack was recreated: wait for what the later cases use, as mcp-stack-up does.
  local c
  for c in traefik hola-mcp-gateway hola-mcp-auth; do
    mq_until "$MCP_WAIT_SECS" mq_running "$c" || { mq_fail "$c is not running and healthy after the restore"; return 1; }
  done
  q_authentik_ready || return 1
}
mq_restore_nonresurrection() {
  mq_fresh_profile rs || { mq_fail "setup failed"; return 1; }
  local file=$MQ_TOKEN_FILE id=$MQ_TOKEN_ID
  mq_data_volume tar || return 1
  at_cli mcp token revoke "$id" --yes >/dev/null 2>&1 || { mq_fail "revoke failed"; return 1; }
  mq_until 30 mq_revoked "$file" || { mq_fail "the revoked token was not refused before the restore"; return 1; }
  mq_data_volume restore || return 1
  local bad=""
  mq_until 120 mq_status_is '.effective == "off" and .operatorSwitch.reason == "restore"' || bad+="MCP is not off with reason restore; "
  mq_status_is '.counts.bindings == 0 and .counts.activeTokens == 0' || bad+="bindings or tokens survived the restore; "
  at_cli mcp enable >/dev/null 2>&1 || bad+="enable after restore failed; "
  mq_until 180 mq_gateway_healthy || bad+="the gateway did not converge after enable; "
  mq_refused "$(mq_call "$file" "${MQ_TID_A}_search")" || bad+="the revoked token works again; "
  [[ -z "$bad" ]] || { mq_fail "${bad%; }"; return 1; }
  # Later cases need a working credential again.
  mq_fresh_profile post || { mq_fail "could not issue a new token after the restore"; return 1; }
  cp "$MQ_TOKEN_FILE" "$MQ_SEC/qualify.token"
  mq_profile qualify >/dev/null 2>&1; mq_grant qualify "$MQ_A/default" search,echo
}
mq_revoked() { mq_refused "$(mq_call "$1" "${MQ_TID_A}_search")"; }
# A target app's tools disappear within 10 s of <command> and the other target keeps answering.
mq_gone_within() {
  local start c; start=$(mq_now_ms)
  "$@" > "$MQ_DIR/lifecycle.log" 2>&1 || return 1
  while :; do
    c=$(mq_list "$MQ_SEC/life.token")
    mq_tools "$c" | grep -q "^${MQ_TID_B}_" || break
    (( $(mq_now_ms) - start <= MCP_REVOKE_BOUND_MS )) || return 1
    sleep 0.5
  done
  mq_served "$(mq_call "$MQ_SEC/life.token" "${MQ_TID_A}_search")"
}
mq_back() { mq_until "$MCP_WAIT_SECS" mq_lists_b; }
mq_lists_b() { mq_tools "$(mq_list "$MQ_SEC/life.token")" | grep -q "^${MQ_TID_B}_"; }
mq_lifecycle() {
  # It stops, starts, upgrades, rolls back and deletes fixture-b, and the restore before it recreated
  # the stack: no operation of either fixture may still be in progress.
  mq_no_operation "the lifecycle operations" fixture-a "$MQ_A" fixture-b "$MQ_B" || return 1
  mq_profile life && mq_grant life "$MQ_A/default" search && mq_grant life "$MQ_B/default" search && mq_token life life || { mq_fail "setup failed"; return 1; }
  mq_back || { mq_fail "fixture-b is not listed before the test"; return 1; }
  local bad=""
  mq_gone_within at_cli stop "$MQ_B" || bad+="stop; "
  at_cli start "$MQ_B" >/dev/null 2>&1 && mq_back || bad+="start did not bring the tools back; "
  jq '.version = "1.1.0"' "$MQ_LIB_DIR/mcp-fixtures/fixture-b/manifest.json" > "$MQ_DIR/upgrade-b.json"
  mq_push fixture-b 1.1.0 "$MQ_DIR/upgrade-b.json" "$MQ_LIB_DIR/mcp-fixtures/fixture-b/compose.yaml" \
    && mq_publish_catalog fixture-a:1.0.0 fixture-a:1.1.0 fixture-b:1.0.0 fixture-b:1.1.0 || return 1
  at_cli refresh --source "$MQ_SOURCE" >/dev/null 2>&1 || true
  at_cli upgrade "$MQ_B" --app-version 1.1.0 >/dev/null 2>&1 && mq_back || bad+="upgrade; "
  at_cli rollback "$MQ_B" >/dev/null 2>&1 && mq_back || bad+="rollback; "
  mq_gone_within at_cli uninstall "$MQ_B" --yes || bad+="delete; "
  mq_refused "$(mq_call "$MQ_SEC/life.token" "${MQ_TID_B}_search")" || bad+="a stale client still reaches the deleted app; "
  # Put fixture-b back for the later cases.
  mq_install_fixture fixture-b@1.0.0 fixture-b --set "FIXTURE_TOKEN=$MQ_FIXTURE_TOKEN" || return 1; MQ_B=$AT_DEPLOY_ID
  mq_consent "$MQ_B" && mq_until "$MCP_WAIT_SECS" mq_target_is "$MQ_B" default active || { mq_fail "fixture-b did not come back"; return 1; }
  MQ_TID_B=$(mq_tid "$MQ_B" default)
  [[ -z "$bad" ]] || { mq_fail "not reflected within ${MCP_REVOKE_BOUND_MS} ms, or the healthy target stopped answering: ${bad%; }"; return 1; }
}
mq_reload_failure() {
  local image bad=""
  image=$(at_ssh "docker inspect --format '{{.Config.Image}}' hola-mcp-gateway" | tr -d '\r\n ')
  # The validator the server runs before every apply refuses a broken file, and nothing changes.
  at_ssh "printf 'binds: [{port: notaport' > /tmp/mcpq/bad.yaml; ! docker run --rm -v /tmp/mcpq/bad.yaml:/bad.yaml:ro $image -f /bad.yaml --validate-only >/dev/null 2>&1" \
    || bad+="--validate-only accepted an invalid generation; "
  mq_fresh_profile rf || { mq_fail "setup failed"; return 1; }
  local file=$MQ_TOKEN_FILE
  mq_served "$(mq_call "$file" "${MQ_TID_A}_search")" || bad+="the new grant was not served; "
  at_cli mcp profile revoke rf "$MQ_A/default" --yes >/dev/null 2>&1 || bad+="withdrawal failed; "
  at_ssh 'docker restart hola-server >/dev/null' || bad+="restart failed; "
  q_retry 300 q_verify_stack || bad+="the server did not come back; "
  mq_api_ready || bad+="$Q_REASON; "
  mq_until 180 mq_gateway_healthy || bad+="the gateway did not reconstruct after the restart; "
  mq_revoked "$file" || bad+="the withdrawal did not survive the restart; "
  mq_until 120 mq_call_ok || bad+="granted calls are not served after the restart; "
  [[ -z "$bad" ]] || { mq_fail "${bad%; }"; return 1; }
  Q_REASON="invalid file refused by --validate-only (the server cannot be made to render one here; that path is the Docker lane's); a withdrawal survived a restart mid-apply"
}
mq_app_up() { [[ "$(at_http_code "$1")" =~ $AT_HEALTHY_HTTP ]]; }
# The container's running flag and start time. Hola's own recovery may start a stopped app again
# (the rc.23 real-host runs: once after about 20 s, once not within 50 s); a container started
# between two reads shows a different start time, so the two reads bracket a window it was
# stopped throughout.
mq_ctr_run() { at_ssh "docker inspect --format '{{.State.Running}} {{.State.StartedAt}}' $1" | tr -d '\r'; }
: "${MCP_RECOVER_SECS:=120}"   # a restarted app's target was pending for 36-46 s on the bench
# mq_fault <container> — stopped: calls fail closed; started: the target is active and calls return.
# <container> is a name or an id resolved before the call: it is stopped and started by that same
# value. The down check counts only a call made while the container was stopped before and after
# it; when the container comes back in between, it is stopped again, at most three times. Sets
# MQ_FAULT_WHY on failure.
MQ_FAULT_WHY=""
mq_fault() {
  local ctr=$1 c before after _try clean=0
  MQ_FAULT_WHY=""
  [[ -n "$ctr" ]] || { MQ_FAULT_WHY="no container to stop"; return 1; }
  for _try in 1 2 3; do
    at_ssh "docker stop $ctr >/dev/null" || { MQ_FAULT_WHY="could not stop it"; return 1; }
    before=$(mq_ctr_run "$ctr")
    [[ "$before" == "false "* ]] || continue
    c=$(mq_call "$MQ_SEC/qualify.token" "${MQ_TID_A}_search")
    after=$(mq_ctr_run "$ctr")
    [[ "$after" == "$before" ]] || continue
    clean=1
    if mq_served "$c"; then MQ_FAULT_WHY="a call was served while it was stopped"; fi
    # The rest of the platform is unaffected.
    [[ "$(q_api_code GET /api/system/status)" == 200 ]] || MQ_FAULT_WHY+="${MQ_FAULT_WHY:+, }the platform API did not answer while it was stopped"
    break
  done
  (( clean )) || MQ_FAULT_WHY="it did not stay stopped for one call in three tries"
  at_ssh "docker start $ctr >/dev/null" || MQ_FAULT_WHY+="${MQ_FAULT_WHY:+, }could not start it"
  [[ -z "$MQ_FAULT_WHY" ]] || return 1
  mq_until "$MCP_RECOVER_SECS" mq_target_is "$MQ_A" default active \
    || { MQ_FAULT_WHY="fixture-a's target was not active within ${MCP_RECOVER_SECS}s of the start"; return 1; }
  mq_until "$MCP_WAIT_SECS" mq_call_ok || { MQ_FAULT_WHY="calls were not served again"; return 1; }
}
mq_dependency_faults() {
  local bad="" c cid
  # Resolved while it runs: `docker ps -q` would name nothing once it is stopped.
  cid=$(mq_app_cid "$MQ_A")
  mq_fault "$cid" || bad+="upstream down ($MQ_FAULT_WHY); "
  mq_fault hola-mcp-gateway || bad+="gateway down ($MQ_FAULT_WHY); "
  mq_fault hola-mcp-auth || bad+="adapter down ($MQ_FAULT_WHY); "
  # Authentik down: a Hola token keeps working (it is verified from the store), and nothing opens up.
  at_ssh 'docker stop authentik-server >/dev/null' || bad+="could not stop authentik; "
  c=$(mq_call "$MQ_SEC/qualify.token" "${MQ_TID_A}_search"); mq_served "$c" || bad+="a Hola token stopped working with Authentik down; "
  [[ "$(mq_status_code "$(mq_list -)")" == 401 ]] || bad+="no-credential was not refused with Authentik down; "
  at_ssh 'docker start authentik-server >/dev/null' || bad+="could not start authentik; "
  [[ -z "$bad" ]] || { mq_fail "did not fail closed and recover: ${bad%; }"; return 1; }
}
mq_bounds() {
  mq_status_is '.gateway.concurrencyBound == "ingress"' || { mq_fail "the candidate reports no in-flight cap at the ingress (it predates the cap; freeze a candidate that has it)"; return 1; }
  local bad="" figures c n gen
  # The idle timeout is in the gateway's config: wait for the generation that carries it.
  gen=$(mq_generation)
  mq_apply_env HOLA_MCP_RESPONSE_IDLE_TIMEOUT_SECONDS 10 && mq_apply_env HOLA_MCP_MAX_IN_FLIGHT 8 \
    && mq_until 180 mq_applied_past "$gen" '.gateway.limits.responseIdleTimeoutSeconds == 10 and .gateway.limits.maxInFlightRequests == 8' \
    && mq_until 180 mq_call_ok || { mq_fail "could not apply the test limits"; return 1; }
  mq_fixture_control "$MQ_A" /__control/reset '{}'
  mq_fixture_control "$MQ_A" /__control/mode '{"mode":"slow","delayMs":15000}'
  c=$(mq_call "$MQ_SEC/qualify.token" "${MQ_TID_A}_search" --timeout 60000)
  mq_served "$c" && bad+="an upstream slower than the idle timeout was served; "
  [[ "$(mq_tool_calls "$MQ_A")" == 1 ]] || bad+="a slow call was invoked more than once; "
  mq_fixture_control "$MQ_A" /__control/reset '{}'
  mq_call "$MQ_SEC/qualify.token" "${MQ_TID_A}_search" --timeout 1000 >/dev/null
  sleep "${MCP_SETTLE_SECS:-6}"
  [[ "$(mq_tool_calls "$MQ_A")" == 1 ]] || bad+="a cancelled call was invoked more than once; "
  mq_fixture_control "$MQ_A" /__control/mode '{"mode":"slow","delayMs":5000}'
  c=$(mq_client burst --url "$MQ_URL" --key-file "$MQ_SEC/qualify.token" --count 20 --tool "${MQ_TID_A}_search")
  figures=$(jq -c . <<<"$c")
  jq -e '.accepted <= 8 and .refused429 >= 12' >/dev/null 2>&1 <<<"$c" || bad+="the in-flight cap of 8 did not hold under 20 concurrent calls; "
  # #816: the pinned gateway reads an upstream's JSON answer up to 2,097,152 bytes (agentgateway v1.8.1
  # crates/http/src/lib.rs:56). The fixture answers with a body of exactly that size, then one byte more:
  # the first is served, the second is HTTP 500 with JSON-RPC -32603 "failed to send message".
  mq_fixture_control "$MQ_A" /__control/mode '{"mode":"exact","bytes":2097152}'
  c=$(mq_call "$MQ_SEC/qualify.token" "${MQ_TID_A}_search")
  figures=$(jq -c --argjson h "$c" '. + {atBound: {status: $h.status, bytes: $h.bytes, served: $h.ok}}' <<<"$figures")
  mq_served "$c" || bad+="an upstream answer of exactly 2097152 bytes was not served (status $(mq_status_code "$c")); "
  mq_fixture_control "$MQ_A" /__control/mode '{"mode":"exact","bytes":2097153}'
  c=$(mq_call "$MQ_SEC/qualify.token" "${MQ_TID_A}_search")
  figures=$(jq -c --argjson h "$c" '. + {oversize: {status: $h.status, bytes: $h.bytes, errorCode: $h.errorCode, error: $h.error}}' <<<"$figures")
  jq -e '.status == 500 and .errorCode == -32603 and .error == "failed to send message" and .ok == false' >/dev/null 2>&1 <<<"$c" \
    || bad+="an upstream answer of 2097153 bytes was not HTTP 500 with JSON-RPC -32603 \"failed to send message\"; "
  mq_fixture_control "$MQ_A" /__control/mode '{"mode":"ok"}'
  mq_call_ok || bad+="the gateway stopped serving after an oversized answer; "
  gen=$(mq_generation)
  mq_apply_env HOLA_MCP_RATE_LIMIT_PER_MINUTE 5 && mq_until 180 mq_applied_past "$gen" '.gateway.limits.rateLimitPerMinute == 5' || bad+="could not apply the rate limit; "
  if mq_rate_limit_exact 5; then
    figures=$(jq -c --argjson r "$MQ_RATE_FIGURES" '. + {rateLimit: $r}' <<<"$figures")
  else bad+="the rate limit of 5 a minute did not hold exactly over twelve requests: $MQ_RATE_BAD; "; fi
  mq_apply_env HOLA_MCP_RATE_LIMIT_PER_MINUTE "" && mq_apply_env HOLA_MCP_MAX_IN_FLIGHT "" && mq_apply_env HOLA_MCP_RESPONSE_IDLE_TIMEOUT_SECONDS "" && mq_until 180 mq_call_ok || bad+="could not restore the defaults; "
  # Concurrency at the default limits: a measurement, not a pass/fail.
  mq_fixture_control "$MQ_A" /__control/mode '{"mode":"slow","delayMs":5000}'
  for n in 10 50 200; do
    c=$(mq_client burst --url "$MQ_URL" --key-file "$MQ_SEC/qualify.token" --count "$n" --tool "${MQ_TID_A}_search")
    local mem; mem=$(at_ssh "docker stats --no-stream --format '{{.MemUsage}}' hola-mcp-gateway hola-mcp-auth" | paste -sd';' -)
    figures=$(jq -c --arg n "$n" --arg m "$mem" --argjson c "$c" '.["n" + $n] = ($c + {memoryAfter: $m})' <<<"$figures")
  done
  mq_fixture_control "$MQ_A" /__control/mode '{"mode":"ok"}'
  Q_DETAIL=$figures
  [[ -z "$bad" ]] || { mq_fail "${bad%; }"; return 1; }
}
# The rate limit (owner decision 2026-12-29, option A; contracts/gateway-config.md, rule 8). Over the
# limit agentgateway v1.8.1 answers on the MCP route with an MCP refusal (mcp/mod.rs:299-355,
# 410-485): HTTP 200 with JSON-RPC error -32003 and data.retryAfterSeconds for a request with an id,
# HTTP 200 with an isError result for tools/call, and HTTP 429 with Retry-After only for a message
# without an id. The bucket is refilled whole every 60 s, so the check first waits for a refill
# (x-ratelimit-reset on a served answer), then sends twelve requests and one notification in one
# process, well inside one interval: exactly <limit> are served, every later one is refused that
# way, and fixture-a sees only the tools/call answers that were served.
MQ_RATE_STEPS=list,call,list,call,list,list,call,list,call,list,call,list,notify
MQ_RATE_BAD=""; MQ_RATE_FIGURES='{}'
mq_rate_limit_exact() { # mq_rate_limit_exact <limit>
  local limit=$1 probe reset seq calls want
  MQ_RATE_BAD=""; MQ_RATE_FIGURES='{}'
  probe=$(mq_client sequence --url "$MQ_URL" --key-file "$MQ_SEC/qualify.token" --steps list --tool "${MQ_TID_A}_search")
  reset=$(jq -r '.answers[0] | select(.served == true) | .rateLimitReset // empty' <<<"$probe" 2>/dev/null)
  if ! [[ "$reset" =~ ^[0-9]+$ ]] || (( reset > 60 )); then
    MQ_RATE_BAD="the request before the sequence was not served with an x-ratelimit-reset"; return 1
  fi
  sleep $(( reset + 1 ))
  mq_fixture_control "$MQ_A" /__control/reset '{}' || { MQ_RATE_BAD="could not reset fixture-a's counters"; return 1; }
  seq=$(mq_client sequence --url "$MQ_URL" --key-file "$MQ_SEC/qualify.token" --steps "$MQ_RATE_STEPS" --tool "${MQ_TID_A}_search")
  calls=$(mq_tool_calls "$MQ_A")
  jq -e --arg n "$(tr ',' '\n' <<<"$MQ_RATE_STEPS" | wc -l)" '.answers | length == ($n | tonumber)' >/dev/null 2>&1 <<<"$seq" \
    || { MQ_RATE_BAD="the sequence did not answer every request"; return 1; }
  MQ_RATE_BAD=$(jq -r --argjson limit "$limit" '
    def rpc: map(select(.step != "notify"));
    .answers as $all | ($all | rpc) as $r | [
      ($r[:$limit][] | select(.status != 200 or .served != true) | "a \(.step) within the limit answered HTTP \(.status), not served"),
      ($r[$limit:][] | select(.served) | "a \(.step) over the limit was served"),
      ($r[$limit:][] | select(.step == "list") | select(.status != 200 or .errorCode != -32003
        or ((.errorMessage // "") | test("rate limit") | not) or (.retryAfterSeconds | type) != "number")
        | "a tools/list over the limit answered HTTP \(.status) code \(.errorCode), want 200 with JSON-RPC -32003 and retryAfterSeconds"),
      ($r[$limit:][] | select(.step == "call") | select(.status != 200 or .isError != true or ((.text // "") | contains("rate limit exceeded") | not))
        | "a tools/call over the limit answered HTTP \(.status), want 200 with an isError result saying rate limit exceeded"),
      ($all[] | select(.step == "notify") | select(.status != 429 or ((.retryAfter // "") | test("^[0-9]+$") | not))
        | "a notification over the limit answered HTTP \(.status), want 429 with Retry-After")
    ] | unique | join("; ")' <<<"$seq" 2>/dev/null) || MQ_RATE_BAD="the answers could not be read"
  # The tools/call requests among the first <limit>: only those may reach the upstream.
  want=$(tr ',' '\n' <<<"$MQ_RATE_STEPS" | grep -v notify | head -n "$limit" | grep -c '^call$' || true)
  if ! [[ "$calls" =~ ^[0-9]+$ ]]; then MQ_RATE_BAD+="${MQ_RATE_BAD:+; }could not read fixture-a's call counter"
  elif [[ "$calls" != "$want" ]]; then MQ_RATE_BAD+="${MQ_RATE_BAD:+; }fixture-a counted $calls tool calls, want $want"; fi
  MQ_RATE_FIGURES=$(jq -c --arg c "$calls" '{answers: [.answers[] | {step, status, served, errorCode, retryAfterSeconds, isError, retryAfter}], upstreamCalls: $c}' <<<"$seq" 2>/dev/null || echo '{}')
  [[ -z "$MQ_RATE_BAD" ]]
}
mq_config_hash() { at_ssh "docker inspect --format '{{index .Config.Labels \"com.docker.compose.config-hash\"}}' $(mq_app_container "$1")" | tr -d '\r\n '; }
MQ_ORDINARY_URL=""
mq_ordinary_apps() {
  local bad="" dep hash
  mq_install uptime-kuma ordinary || return 1
  dep=$AT_DEPLOY_ID; MQ_ORDINARY_URL=$AT_APP_URL
  hash=$(mq_config_hash "$dep"); [[ -n "$hash" ]] || { mq_fail "no compose config hash for the app"; return 1; }
  mq_until 180 mq_app_up "$MQ_ORDINARY_URL" || bad+="not reachable with the gateway on; "
  at_cli mcp disable --yes >/dev/null 2>&1 || bad+="disable failed; "
  at_cli restart "$dep" >/dev/null 2>&1 && mq_until 180 mq_app_up "$MQ_ORDINARY_URL" || bad+="not reachable with MCP off; "
  [[ "$(mq_config_hash "$dep")" == "$hash" ]] || bad+="its compose render changed with MCP off; "
  at_cli mcp enable >/dev/null 2>&1 || bad+="enable failed; "
  at_ssh 'docker stop hola-mcp-gateway >/dev/null' || bad+="could not stop the gateway; "
  at_cli stop "$dep" >/dev/null 2>&1 && at_cli start "$dep" >/dev/null 2>&1 || bad+="stop/start failed with the gateway stopped; "
  mq_until 180 mq_app_up "$MQ_ORDINARY_URL" || bad+="not reachable with the gateway stopped; "
  at_ssh 'docker start hola-mcp-gateway >/dev/null' || bad+="could not start the gateway; "
  mq_until 180 mq_call_ok || bad+="MCP did not come back; "
  [[ -z "$bad" ]] || { mq_fail "${bad%; }"; return 1; }
}
mq_private_exposure() {
  local bad="" s
  mq_status_is '.exposure.mode == "private"' || { mq_fail "the exposure is not private"; return 1; }
  mq_call_ok || { mq_fail "a private-source client was not served"; return 1; }
  # No public source exists on the bench LAN: narrowing the private set so this client is outside it
  # exercises the same allow list with the same source address.
  mq_apply_env HOLA_MCP_PRIVATE_SOURCES 10.255.255.254/32 || return 1
  mq_until 120 mq_code_is 403 || bad+="a source outside the private set was not refused with 403; "
  s=$(at_ssh 'docker logs --since 2m traefik 2>&1; docker logs --since 2m hola-mcp-gateway 2>&1' | grep -oE '(client|source|ClientAddr|src\.addr)[^ ,}]*[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+' | tail -4 | paste -sd' ' - || true)
  mq_apply_env HOLA_MCP_PRIVATE_SOURCES "" && mq_until 180 mq_call_ok || bad+="the default private set did not restore access; "
  Q_DETAIL=$(jq -nc --arg s "$s" '{sourceAddressSeen: (if $s == "" then "not logged by Traefik or the gateway" else $s end)}')
  [[ -z "$bad" ]] || { mq_fail "${bad%; }"; return 1; }
}
mq_code_is() { [[ "$(mq_status_code "$(mq_list "$MQ_SEC/qualify.token")")" == "$1" ]]; }
# mq_direct_code <deployment> <path> <key-file> — an MCP initialize on the app's own route with its REST key.
mq_direct_code() {
  local url hdr="$MQ_SEC/direct.header"
  url=$(at_cli deployments --json 2>/dev/null | jq -r --arg id "$1" '.items[] | select(.id == $id) | .url // empty')
  [[ -n "$url" ]] || { echo 000; return 0; }
  (umask 077; printf 'Authorization: Bearer %s\n' "$(cat "$3")" > "$hdr")   # -H @file keeps the key out of argv
  curl $(tt_curl_tls) -s -o /dev/null -w '%{http_code}' --max-time 20 -X POST -H @"$hdr" \
    -H 'content-type: application/json' -H 'accept: application/json, text/event-stream' \
    -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"hola-qualify","version":"1.0.0"}}}' \
    "${url%/}$2" 2>/dev/null || echo 000
}
: "${MCP_PILOT_PREVIOUS:=omnigraph=0.1.1 hindsight=0.2.1}"   # the last published bundles without MCP
# mq_pilot_upgraded <app> <rest-key-env> <path> [--set…] — an install from before the pilot, upgraded
# to the frozen bundle, keeps its direct endpoint for existing clients (slice 06 P11). The fresh
# install from mcp-install-pilot is still there and neither pilot app declares multiInstance, so
# this second copy needs the operator override, as an operator keeping an old install beside a new
# one would.
mq_pilot_upgraded() {
  local app=$1 var=$2 path=$3 prev ver keyfile="$MQ_SEC/$1.rest" code name="$1-old" dep
  shift 3
  prev=$(tr ' ' '\n' <<<"$MCP_PILOT_PREVIOUS" | sed -n "s/^$app=//p")
  ver=$(jq -r --arg a "$app" '.bundles[] | select(.app == $a) | .version' "$MCP_FREEZE_FILE")
  (umask 077; q_rand 24 > "$keyfile"); qr_add_secret "REST_KEY_$app" "$(cat "$keyfile")"
  mq_install "$app@$prev" "$name" --allow-multiple --set "$var=$(cat "$keyfile")" "$@" || return 1
  dep=$AT_DEPLOY_ID
  at_cli upgrade "$dep" --app-version "$ver" > "$MQ_DIR/upgrade-$app.log" 2>&1 || { mq_fail "upgrade of $app $prev to $ver failed"; return 1; }
  mq_until "$MCP_WAIT_SECS" mq_direct_is "$dep" "$path" "$keyfile" 200 || { code=$(mq_direct_code "$dep" "$path" "$keyfile"); mq_fail "an upgraded $app install lost its direct endpoint (HTTP $code)"; return 1; }
  at_cli uninstall "$dep" --yes >/dev/null 2>&1 || true
}
mq_direct_is() { [[ "$(mq_direct_code "$1" "$2" "$3")" == "$4" ]]; }
# mq_only_listed <target-id> — one listing for MQ_TOKEN_FILE: true once it lists the target's
# tools. A listing with any other tool sets MQ_LISTED_BAD.
mq_only_listed() {
  MQ_LISTING=$(mq_list "$MQ_TOKEN_FILE")
  if mq_tools "$MQ_LISTING" | grep -qv "^${1}_"; then MQ_LISTED_BAD=1; fi
  mq_tools "$MQ_LISTING" | grep -q "^${1}_"
}
# The pilot checks' snapshot (mq_snapshot), taken once: at the first failing step. mq_ps_bad <why>
# takes it and adds <why> to the caller's `bad`.
MQ_PS_SNAP=""
mq_ps_bad() {
  [[ -n "$MQ_PS_SNAP" ]] || MQ_PS_SNAP=$(jq -c --arg at "$1" '{at: $at} + .' <<<"$(mq_snapshot)")
  bad+="$1; "
}
mq_pilot_scope() {
  local bad="" code hs1 hs2 og a
  MQ_PS_SNAP=""
  # Every deployment, the pilot apps included, has settled from the restarts of the server before
  # this case (the round trip's, the restore's and the reload failure's): the rc.26 second run found
  # Omnigraph down here with nothing in the report to say why.
  if ! mq_await_all_settled "$MCP_SETTLE_SECS"; then
    mq_fail "precondition, before the pilot checks: $Q_REASON"
    Q_DETAIL=$(jq -nc --arg at "precondition" --argjson s "$(mq_snapshot)" '{snapshot: ({at: $at} + $s)}')
    return 1
  fi
  # A fresh install's direct /mcp is closed even to the app's own REST key.
  for a in "$MQ_OG omnigraph /mcp" "$MQ_HS hindsight /mcp/bank1/"; do
    local dep app path
    read -r dep app path <<<"$a"
    code=$(mq_direct_code "$dep" "$path" "$MQ_SEC/$app.fresh.rest")
    [[ "$code" =~ ^(401|403|404)$ ]] || mq_ps_bad "a fresh install's direct $path answered HTTP $code, want closed"
  done
  # Hindsight bank scope through the real route: a profile holding bank1 sees only bank1's prefix.
  mq_profile bank && at_cli mcp profile grant bank "$MQ_HS/bank1" --all-tools --accept-all-tools-risk >/dev/null 2>&1 && mq_token bank bank || { mq_fail "setup failed"; return 1; }
  mq_until "$MCP_WAIT_SECS" mq_gateway_healthy || mq_ps_bad "the gateway did not converge"
  hs1=$(mq_tid "$MQ_HS" bank1); hs2=$(mq_tid "$MQ_HS" bank2)
  MQ_LISTED_BAD=""
  mq_until "$MCP_WAIT_SECS" mq_only_listed "$hs1" || true
  a=$MQ_LISTING
  { [[ -z "$MQ_LISTED_BAD" ]] && mq_tools "$a" | grep -q "^${hs1}_" && ! mq_tools "$a" | grep -qv "^${hs1}_"; } || mq_ps_bad "a bank1 profile does not see exactly bank1"
  mq_refused "$(mq_call "$MQ_TOKEN_FILE" "${hs2}_list_memories")" || mq_ps_bad "a bank1 profile reached bank2"
  # Omnigraph actor confinement: the gateway's actor is offered no administrative tool.
  og=$(mq_tid "$MQ_OG" graphs)
  # A new token: the restore case revoked every earlier one.
  mq_token pilot-wide wide || { mq_fail "setup failed"; return 1; }
  mq_until "$MCP_WAIT_SECS" mq_gateway_healthy || mq_ps_bad "the gateway did not converge"
  mq_until "$MCP_WAIT_SECS" mq_listed "$MQ_TOKEN_FILE" apikey "^${og}_" || true
  a=$MQ_LISTING
  mq_tools "$a" | grep -q "^${og}_" || mq_ps_bad "the Omnigraph target lists no tool"
  if mq_tools "$a" | grep "^${og}_" | grep -qiE 'admin|policy|token|delete_graph'; then mq_ps_bad "the Omnigraph target offers an administrative tool"; fi
  local tools; tools=$(mq_tools "$a" | grep -c "^${og}_" || true)
  mq_pilot_upgraded omnigraph OMNIGRAPH_TOKEN /mcp || mq_ps_bad "$Q_REASON"
  mq_pilot_upgraded hindsight HINDSIGHT_API_KEY /mcp/bank1/ --set "LLM_API_KEY=$MQ_LLM_PLACEHOLDER" || mq_ps_bad "$Q_REASON"
  # On a failure, the snapshot from the first failing step goes with it.
  Q_DETAIL=$(jq -nc --argjson n "$tools" --argjson s "${MQ_PS_SNAP:-null}" '{omnigraphTools: $n} + (if $s == null then {} else {snapshot: $s} end)')
  [[ -z "$bad" ]] || { mq_fail "${bad%; }"; return 1; }
}
# --- evidence kept when a case fails -----------------------------------------------------------
# The rc.28 run failed on an Authentik call and kept no Authentik log. When a case FAILs, the logs
# of the containers such a failure lives in are saved at once, cut to the case's window: a
# recreated container keeps no earlier log, and later cases recreate them (the round trip, the
# restore). They are .log files under the phase's directory, scrubbed here with the report's
# redaction (qr_scrub, with the VM's own .env secrets added to what it redacts) and again when
# the run finishes, and listed on the case's row as `evidence`, paths relative to the log directory.
MQ_EVIDENCE_CONTAINERS=(authentik-server authentik-worker hola-server)
: "${MCP_EVIDENCE_LEAD_SECS:=120}"     # how long before the case started the window opens
: "${MCP_EVIDENCE_MAX_LINES:=20000}"   # the last lines of each container's window, at most
MQ_VM_SECRETS_READ=0
# The VM's .env holds secrets its installer generated, which nothing else tells qr_scrub.
mq_register_vm_secrets() {
  [[ "$MQ_VM_SECRETS_READ" == 0 ]] || return 0
  local line name
  while IFS= read -r line; do
    line=${line%$'\r'}
    [[ "$line" == *=* && "$line" != \#* ]] || continue
    name=${line%%=*}
    if _qr_is_secret_name "$name" && [[ -n "${line#*=}" ]]; then qr_add_secret "$name" "${line#*=}"; fi
  done < <(at_ssh 'cat /opt/hola/.env' 2>/dev/null || true)
  MQ_VM_SECRETS_READ=1
}
# mq_save_evidence <case-id> <case-start-epoch> — save and list the containers' logs for the case.
mq_save_evidence() {
  local id=$1 since=$(( $2 - MCP_EVIDENCE_LEAD_SECS )) upto dir c f status lines entries='[]'
  upto=$(( $(date +%s) + 1 ))
  dir="$MQ_DIR/evidence/$id"; mkdir -p "$dir"
  mq_register_vm_secrets
  for c in "${MQ_EVIDENCE_CONTAINERS[@]}"; do
    f="$dir/$c.log"; status=saved
    if at_ssh "{ docker logs --timestamps --since $since --until $upto $c 2>&1 || echo \"[vm-qualify] docker logs $c exited \$?\"; } | tail -n $MCP_EVIDENCE_MAX_LINES" > "$f"; then
      if grep -q "^\[vm-qualify\] docker logs $c exited" "$f"; then status=docker-logs-failed; fi
    else
      status=ssh-failed
    fi
    qr_scrub "$f"
    lines=$(wc -l < "$f" | tr -d ' ')
    entries=$(jq -c --arg c "$c" --arg p "${f#"$LOG_DIR"/}" --argjson s "$since" --argjson u "$upto" --arg st "$status" --argjson n "$lines" \
      '. + [{container: $c, path: $p, since: ($s | todate), until: ($u | todate), lines: $n, status: $st}]' <<<"$entries")
  done
  qr_case_evidence "$id" "$entries"
}
# True when the case's last recorded row is a FAIL (not a SKIP, not a case never recorded).
mq_case_failed() {
  jq -e --arg id "$1" '[.cases[] | select(.id == $id)] | last | .result == "FAIL"' "$(_qr_phase_file)" >/dev/null 2>&1
}

mq_teardown() {
  local bad="" d
  for d in "$MQ_A" "$MQ_B" "$MQ_A2"; do
    [[ -n "$d" ]] || continue
    at_cli uninstall "$d" --yes >/dev/null 2>&1 || bad+="uninstall $d; "
  done
  mq_until "$MCP_WAIT_SECS" mq_status_is '.counts.targets.active <= 3' || bad+="targets were not withdrawn; "
  [[ -z "$bad" ]] || { mq_fail "${bad%; }"; return 1; }
}

run_mcp_phase() {
  log "── phase: mcp (candidate $CANDIDATE)"
  q_reset_vm; qr_phase mcp ""
  MQ_DIR="$LOG_DIR/mcp"; mkdir -p "$MQ_DIR"
  MQ_SEC=$(mktemp -d); chmod 700 "$MQ_SEC"
  MQ_A=""; MQ_B=""; MQ_A2=""; MQ_OG=""; MQ_HS=""; MQ_ORDINARY_URL=""; MQ_INSTALLED=()
  if is_dry; then
    local id
    for id in "${MCP_CASES[@]}"; do
      qr_case "$id" "$([[ $id == mcp-teardown ]] && echo 0 || echo 1)" SKIP "dry run: not exercised" 0; q_log_case SKIP "$id" 1 "dry run" 0
    done
    rm -rf "$MQ_SEC"; q_phase_failed_check; q_teardown_phase; return 0
  fi
  local id fn fatal t0
  MQ_VM_SECRETS_READ=0
  for id in "${MCP_CASES[@]}"; do
    case "$id" in
      mcp-stack-up) fn=mq_stack_up_case ;;
      *) fn=${id//-/_}; fn=mq_${fn#mcp_} ;;
    esac
    # Everything after these depends on them.
    case "$id" in mcp-freeze-check|mcp-stack-up|mcp-switch-on|mcp-install-fixtures) fatal=1 ;; *) fatal=0 ;; esac
    t0=$(date +%s)
    if ! q_case MCP_CASES "$id" "$([[ $id == mcp-teardown ]] && echo 0 || echo 1)" "$fatal" "$fn" && mq_case_failed "$id"; then
      mq_save_evidence "$id" "$t0" || warn "could not keep the container logs of $id"
    fi
  done
  rm -rf "$MQ_SEC"
  q_phase_failed_check
  q_teardown_phase
}
