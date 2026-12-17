#!/usr/bin/env bash
# MCP Gateway 01 — COMBINED proof of concept: one idempotent entry point.
#
#   ./run.sh                  bring everything up, run every gate, write evidence/, tear down
#   KEEP=1 ./run.sh           same, but leave the stack running (and $WORK) for inspection
#   REUSE=1 WORK=/path ./run.sh   re-run only the checks against a stack left by KEEP=1
#
# Exits non-zero if the stack cannot be brought up or any gate FAILs that is not a recorded
# finding (KNOWN_FINDINGS in scripts/checks.mjs). Touches only Docker objects named mcp01-cmb-*
# (containers, networks mcp01-cmb-front / mcp01-cmb-app-*, volumes mcp01-cmb-pgdata /
# mcp01-cmb-agwsock, images mcp01-cmb-fixture:poc); never stops or restarts the daemon.
# Publishes no host port. No real secret: every key/token/password is generated per run under
# $WORK (0700) and removed with it; evidence/ is grepped for every one of them before exit.
#
# Reuses, unchanged in behaviour: poc/auth/scripts/gen-runtime.sh (throwaway CA + Authentik env),
# poc/auth/scripts/bootstrap-authentik.mjs (Authentik objects), poc/auth/client/lib/*.mjs (test
# DNS/TLS, headless sign-in), poc/auth/client/node_modules (SDK, jose, undici), and the
# poc/gateway/fixtures upstream MCP server. The auth PoC files take MCP01_RUN_DIR / MCP01_TRAEFIK
# / MCP01_NET so they can point at this stack (defaults keep the auth PoC's own names).
set -euo pipefail
HERE=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
AUTH=$(cd "$HERE/../auth" && pwd)
GWPOC=$(cd "$HERE/../gateway" && pwd)
P=mcp01-cmb
export AGW_IMAGE=ghcr.io/agentgateway/agentgateway:v1.8.1@sha256:d6298255637ec9712b02287d7eb097dc419dd2093b0946567714b51838b9b695
export NODE_IMAGE=mirror.gcr.io/library/node:22-alpine@sha256:83d923b3c7447fd998cbada9d918d67f64efc7375a104f4ce681f0e8cd496400
export CURL_IMAGE=${CURL_IMAGE:-curlimages/curl:8.11.1}
export BUSYBOX_IMAGE=${BUSYBOX_IMAGE:-busybox:1.37}
export FIX_IMAGE=$P-fixture:poc
# Two deployments of the same app (UUID-shaped ids, as Hola's are) and their short target ids.
export D1=7c1e5a90-2b4d-4f6a-9e3c-1d8b6a4f2e01 T1=7c1e5a90
export D2=9d04b7e3-5c2a-4e8b-a1f6-3b7d9e0c5a24 T2=9d04b7e3
HOLA_UID=1500 GW_GID=1600 AD_GID=1601
KEEP=${KEEP:-0}
REUSE=${REUSE:-0}
# A default (mktemp) WORK is removed on teardown. A WORK you pass in is never removed wholesale:
# teardown deletes only what this script creates inside it (see finish).
WORK_AUTO=0
if [[ -z ${WORK:-} ]]; then WORK=$(mktemp -d -t mcp01-cmb.XXXXXX); WORK_AUTO=1; fi
export WORK
export MCP01_RUN_DIR=$WORK/run MCP01_TRAEFIK=$P-traefik MCP01_NET=$P-front
DCP=(docker compose -p "$P" -f "$HERE/configs/platform.compose.yaml" --env-file "$WORK/run/env")
log() { printf '[run.sh] %s\n' "$*" >&2; }

app_compose() { # app_compose <short-id> <compose args...>
    local t=$1; shift
    docker compose -p "$P-hola-$(grep '^DEPLOYMENT_ID=' "$WORK/app-$t.env" | cut -d= -f2)" -f "$HERE/apps/app.compose.yaml" --env-file "$WORK/app-$t.env" "$@"
}
cleanup_docker() {
    docker ps -aq --filter "name=^${P}-" | xargs -r docker rm -f >/dev/null 2>&1 || true
    docker network ls -q --filter "name=^${P}-" | xargs -r docker network rm >/dev/null 2>&1 || true
    docker volume rm "$P-pgdata" "$P-agwsock" >/dev/null 2>&1 || true
}
collect_evidence() {
    mkdir -p "$HERE/evidence"
    if docker inspect "$P-agw" >/dev/null 2>&1; then
        docker logs "$P-agw" 2>&1 | grep -E '\b(WARN|ERROR|warn|error)\b|reload|JWKS' | tail -n 80 \
            | sed -E 's/hola_mcp_[a-z0-9]{12}_[A-Za-z0-9_-]{43}/<hola-mcp-token>/g; s/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*/<jwt>/g; s/src\.addr=[^ ]+/src.addr=<addr>/g' \
            >"$HERE/evidence/gateway-log-excerpt.txt" || true
    fi
    if [[ -s $WORK/logs/adapter.jsonl ]]; then tail -n 300 "$WORK/logs/adapter.jsonl" >"$HERE/evidence/adapter.jsonl"; fi
    if [[ -d $WORK/logs ]]; then (cd "$WORK/logs" && for f in *.jsonl; do printf '%s %s\n' "$f" "$(wc -l <"$f")"; done) >"$HERE/evidence/log-counts.txt" 2>/dev/null || true; fi
    # Secret hygiene: no generated raw secret may appear in kept evidence.
    local leaks=0
    if [[ -d $WORK/run ]]; then
        while IFS= read -r v; do
            [[ ${#v} -ge 12 ]] || continue
            if grep -rqF -- "$v" "$HERE/evidence"; then leaks=$((leaks + 1)); fi
        done < <( { cut -d= -f2- "$WORK/run/env"; cat "$WORK"/app-*/upstream.token 2>/dev/null; jq -r '.. | strings' "$WORK/run/secrets.json" 2>/dev/null; } )
    fi
    if grep -rqE 'hola_mcp_[a-z0-9]{12}_[A-Za-z0-9_-]{43}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.' "$HERE/evidence"; then leaks=$((leaks + 1)); fi
    if ((leaks > 0)); then log "EVIDENCE HYGIENE: $leaks raw secret(s) found in evidence/"; return 1; fi
    log "evidence hygiene: no generated secret in evidence/"
}
finish() {
    local rc=$?
    collect_evidence || rc=1
    if [[ $KEEP == 1 ]]; then
        log "KEEP=1: stack left running; WORK=$WORK (re-run checks: REUSE=1 WORK=$WORK ./run.sh)"
    else
        log "tearing down $P-* containers, networks, volumes"
        cleanup_docker
        docker image rm "$FIX_IMAGE" >/dev/null 2>&1 || true
        if [[ $WORK_AUTO == 1 ]]; then
            rm -rf "$WORK"
        else
            rm -rf "$WORK"/{run,logs,state,fixture-build} "$WORK"/app-* 2>/dev/null || true
            rmdir "$WORK" 2>/dev/null || true
        fi
    fi
    exit "$rc"
}
trap finish EXIT

for bin in docker node npm openssl curl jq; do command -v "$bin" >/dev/null || { log "missing $bin"; exit 2; }; done
docker info >/dev/null 2>&1 || { log "Docker daemon not reachable"; exit 2; }
node -e 'require("playwright")' 2>/dev/null || { log "playwright (with Chromium) must be resolvable via NODE_PATH"; exit 2; }

if [[ $REUSE != 1 ]]; then
    [[ $(id -u) == 0 ]] || { log "run as root: the Hola stand-in's data dir is chowned to uid $HOLA_UID"; exit 2; }
    cleanup_docker
    mkdir -p "$WORK"; chmod 0700 "$WORK"
    mkdir -p "$WORK/logs" "$WORK/state"
    chmod 0777 "$WORK/logs"   # written by the fixtures (uid 1000) and the adapter (uid 65533)
    # Hola's data dir: owned by the (non-root) hola uid, owner-only. Root on the host stands in for
    # the installer that creates it once; everything below it is created by uid 1500 itself.
    chown "$HOLA_UID:$HOLA_UID" "$WORK/state"; chmod 0700 "$WORK/state"

    log "throwaway CA + Authentik secrets (poc/auth/scripts/gen-runtime.sh)"
    "$AUTH/scripts/gen-runtime.sh"
    if [[ ! -f $AUTH/client/node_modules/@modelcontextprotocol/sdk/package.json ]]; then
        (cd "$AUTH/client" && npm ci --no-audit --no-fund --loglevel=error)
    fi

    log "fixture image from poc/gateway/fixtures (deps staged outside the repo)"
    STAGE=$WORK/fixture-build; mkdir -p "$STAGE"
    cp "$GWPOC"/fixtures/{package.json,package-lock.json,Dockerfile,*.mjs} "$STAGE"/
    (cd "$STAGE" && npm ci --ignore-scripts --omit=dev --no-audit --no-fund >/dev/null)
    docker build -q -t "$FIX_IMAGE" "$STAGE" >/dev/null

    log "networks, platform (postgres, authentik, traefik)"
    docker network create "$P-front" >/dev/null
    docker volume create "$P-agwsock" >/dev/null
    docker run --rm --name "$P-sockperm" --user 0 -v "$P-agwsock:/s" "$BUSYBOX_IMAGE" sh -c 'chown 65532:65532 /s && chmod 0700 /s'
    "${DCP[@]}" up -d --quiet-pull pg ak-server ak-worker traefik

    log "two deployments of the same app (service \`mcp\` in both)"
    for pair in "$D1:$T1" "$D2:$T2"; do
        d=${pair%%:*} t=${pair##*:}
        mkdir -p "$WORK/app-$t"; chmod 0755 "$WORK/app-$t"
        openssl rand -base64 32 | tr -d '\n=' | tr '+/' '-_' >"$WORK/app-$t/upstream.token"; chmod 0444 "$WORK/app-$t/upstream.token"
        printf 'DEPLOYMENT_ID=%s\nSHORT_ID=%s\nFIX_IMAGE=%s\nAPP_SECRETS=%s\nLOG_DIR=%s\n' "$d" "$t" "$FIX_IMAGE" "$WORK/app-$t" "$WORK/logs" >"$WORK/app-$t.env"
        app_compose "$t" up -d --quiet-pull
    done

    log "the hola control-plane stand-in (non-root uid $HOLA_UID; writes every secret file)"
    docker run -d --name "$P-hola" --network none --read-only --cap-drop ALL --security-opt no-new-privileges \
        --user "$HOLA_UID:$HOLA_UID" --group-add "$GW_GID" --group-add "$AD_GID" -v "$WORK/state:/state" \
        "$NODE_IMAGE" tail -f /dev/null >/dev/null

    log "waiting for authentik"
    for _ in $(seq 1 150); do
        code=$(curl -s --noproxy '*' -o /dev/null -w '%{http_code}' "http://$(docker inspect -f "{{(index .NetworkSettings.Networks \"$P-front\").IPAddress}}" "$P-ak-server"):9000/-/health/ready/" || true)
        [[ $code == 200 ]] && break
        sleep 2
    done
    [[ ${code:-} == 200 ]] || { log "authentik did not become ready"; exit 1; }
    log "provisioning authentik (poc/auth/scripts/bootstrap-authentik.mjs)"
    node "$AUTH/scripts/bootstrap-authentik.mjs"
fi

log "running checks"
node "$HERE/scripts/checks.mjs"
