#!/usr/bin/env bash
# MCP Gateway 01 — AUTH proof of concept: one idempotent entry point.
#   ./run.sh            bring the stack up, run every check, collect evidence, tear down
#   KEEP=1 ./run.sh     same, but leave the stack and .run/ in place for poking around
#   ONLY=gateway,RV3 ./run.sh   run a subset of gates (ids or areas, see client/checks.mjs)
# Exits non-zero if any gate FAILs or the stack cannot be brought up. Touches only Docker
# objects named mcp01-auth-* (compose project `mcp01-auth`); never stops the daemon.
set -euo pipefail
HERE=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
cd "$HERE"
KEEP=${KEEP:-0}
DC=(docker compose -p mcp01-auth -f compose.yaml --env-file .run/env)
log() { printf '[run.sh] %s\n' "$*" >&2; }

collect_evidence() {
  mkdir -p evidence
  # The fixture logs carry booleans and decisions only (never credential values); keep them small.
  for f in upstream adapter; do
    [[ -s .run/logs/$f.jsonl ]] && tail -n 400 ".run/logs/$f.jsonl" > "evidence/$f.jsonl"
  done
  # Gateway log: errors/warnings + JWKS lines, with subjects, session ids and addresses masked.
  if docker inspect mcp01-auth-agw >/dev/null 2>&1; then
    docker logs mcp01-auth-agw 2>&1 | grep -E '\b(error|warn)\b|JWKS|^Error' | tail -n 150 \
      | sed -E 's/jwt\.sub=[^ ]+/jwt.sub=<sub>/g; s/mcp\.session\.id=[^ ]+/mcp.session.id=<sid>/g; s/src\.addr=[^ ]+/src.addr=<addr>/g' \
      > evidence/agentgateway.log || true
  fi
}

cleanup() {
  local rc=$?
  collect_evidence || true
  if [[ "$KEEP" == 1 ]]; then
    log "KEEP=1: stack left running; tear down with: docker compose -p mcp01-auth -f compose.yaml --env-file .run/env down -v --remove-orphans"
  else
    log "tearing down mcp01-auth-* containers, network and volume"
    if [[ -f .run/env ]]; then "${DC[@]}" down -v --remove-orphans >/dev/null 2>&1 || true; fi
    rm -rf .run   # throwaway CA, secrets, rendered configs, raw logs
  fi
  exit "$rc"
}
trap cleanup EXIT

# --- preflight --------------------------------------------------------------------------
for bin in docker node npm openssl curl; do command -v "$bin" >/dev/null || { log "missing $bin"; exit 2; }; done
docker info >/dev/null 2>&1 || { log "Docker daemon not reachable"; exit 2; }
node -e 'require("playwright")' 2>/dev/null || { log "playwright (with Chromium) must be resolvable via NODE_PATH"; exit 2; }

# --- runtime material + client deps -------------------------------------------------------
scripts/gen-runtime.sh
if [[ ! -f client/node_modules/@modelcontextprotocol/sdk/package.json ]]; then
  (cd client && npm ci --no-audit --no-fund --loglevel=error)
fi
mkdir -p .run/logs && : > .run/logs/upstream.jsonl && : > .run/logs/adapter.jsonl

# --- Authentik + edge + upstream fixture ------------------------------------------------
log "starting postgres, authentik, traefik, upstream fixture"
"${DC[@]}" up -d --quiet-pull pg ak-server ak-worker traefik upstream
for _ in $(seq 1 150); do
  [[ "$(docker inspect -f '{{.State.Health.Status}}' mcp01-auth-ak-server 2>/dev/null)" == healthy ]] && break
  sleep 2
done
[[ "$(docker inspect -f '{{.State.Health.Status}}' mcp01-auth-ak-server)" == healthy ]] || { log "authentik did not become healthy"; exit 1; }

log "provisioning authentik (groups, users, mappings, policies, providers)"
node scripts/bootstrap-authentik.mjs
node scripts/render-config.mjs

# --- gateway + adapter ------------------------------------------------------------------
log "starting agentgateway and the ext_authz adapter"
"${DC[@]}" up -d --quiet-pull --force-recreate agw adapter
for _ in $(seq 1 60); do
  code=$(scripts/tcurl.sh -s -o /dev/null -w '%{http_code}' https://mcp.mcp01.test/.well-known/oauth-protected-resource/mcp || true)
  [[ "$code" == 200 ]] && break
  sleep 1
done
[[ "${code:-}" == 200 ]] || { log "gateway did not serve protected resource metadata"; exit 1; }

# --- checks -----------------------------------------------------------------------------
log "running checks"
rc=0
node client/checks.mjs || rc=$?
[[ -s evidence/results.json ]] && node scripts/results-table.mjs
exit "$rc"
