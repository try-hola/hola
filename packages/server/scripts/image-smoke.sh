#!/usr/bin/env bash
# Smoke-test a BUILT server image (hola#551, hola#675): what it ships, that both of its
# entrypoints come up, and that the CLIs the server shells out to are present.
#
#   1. contents: only the server + shared workspaces, no tests, and no devDependency of any
#      workspace in node_modules (unless it is also a production dependency of the closure);
#   2. the server (the image's CMD) reaches `healthy` by the image's own HEALTHCHECK;
#   3. the MCP auth adapter (`bun src/mcp-auth/main.ts`, run as packages/compose runs it:
#      own uid, read-only root, no capabilities) answers its /healthz;
#   4. docker, docker compose, oras and cosign run.
#
# Usage: bash packages/server/scripts/image-smoke.sh <image>   (needs docker and jq)
# Containers are named hola-smoke-<pid>-* and removed on exit.
set -euo pipefail

IMAGE="${1:?usage: image-smoke.sh <image>}"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
RUN="hola-smoke-$$"
cleanup() { docker rm -f "$RUN-server" "$RUN-auth" >/dev/null 2>&1 || true; }
trap cleanup EXIT
say() { printf '== %s\n' "$*"; }
fail() { echo "FAIL: $*" >&2; exit 1; }

say "contents"
pkgs="$(docker run --rm --entrypoint sh "$IMAGE" -c 'ls /app/packages | tr "\n" " "')"
[ "$pkgs" = "server shared " ] || fail "workspaces in the image: '$pkgs' (want: server shared)"
tests="$(docker run --rm --entrypoint sh "$IMAGE" -c 'find /app/packages -name node_modules -prune -o \( -name __tests__ -o -name "*.test.ts" -o -name "*.it.ts" \) -print')"
[ -z "$tests" ] || fail "tests in the image: $(echo "$tests" | head -5 | tr '\n' ' ')"
prod="$(jq -r '.dependencies // {} | keys[]' "$ROOT/packages/server/package.json" "$ROOT/packages/shared/package.json" | sort -u)"
dev="$(jq -r '.devDependencies // {} | keys[]' "$ROOT/package.json" "$ROOT"/packages/*/package.json | sort -u)"
leaked="$(comm -23 <(echo "$dev") <(echo "$prod") \
  | docker run --rm -i --entrypoint sh "$IMAGE" -c 'while read -r d; do [ -e "/app/node_modules/$d" ] && echo "$d"; done; true')"
[ -z "$leaked" ] || fail "devDependencies in the image: $(echo "$leaked" | tr '\n' ' ')"
echo "ok: server + shared only; no tests; no devDependencies"

say "server: HEALTHCHECK"
docker run -d --name "$RUN-server" "$IMAGE" >/dev/null
status=""
for _ in $(seq 1 90); do
  status="$(docker inspect -f '{{.State.Health.Status}}' "$RUN-server")"
  [ "$status" = healthy ] && break
  [ "$(docker inspect -f '{{.State.Running}}' "$RUN-server")" = true ] || break
  sleep 1
done
if [ "$status" != healthy ]; then docker logs "$RUN-server" 2>&1 | tail -40 >&2; fail "server health: '$status'"; fi
echo "ok: server healthy"

say "mcp-auth adapter: /healthz"
docker run -d --name "$RUN-auth" --user 65533:65533 --group-add 64991 --read-only --tmpfs /tmp \
  --tmpfs /var/lib/hola-mcp-auth:uid=65533,gid=65533 --cap-drop ALL --security-opt no-new-privileges:true \
  "$IMAGE" bun src/mcp-auth/main.ts >/dev/null
probe="fetch('http://127.0.0.1:9001/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
ok=""
for _ in $(seq 1 30); do
  if docker exec "$RUN-auth" bun -e "$probe" 2>/dev/null; then ok=1; break; fi
  sleep 1
done
if [ -z "$ok" ]; then docker logs "$RUN-auth" 2>&1 | tail -40 >&2; fail "mcp-auth adapter did not answer /healthz"; fi
echo "ok: adapter healthy"

say "runtime CLIs"
docker run --rm --entrypoint sh "$IMAGE" -c 'set -e; docker --version; docker compose version; oras version; cosign version' \
  || fail "a runtime CLI is missing"
echo "PASS: $IMAGE"
