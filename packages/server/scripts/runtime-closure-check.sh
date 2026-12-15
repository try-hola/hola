#!/usr/bin/env bash
# Reproduce the server image's RUNTIME closure without a Docker daemon (spec 013 R11).
#
# Mirrors packages/server/Dockerfile: the same manifests, the same production install,
# the same COPY set with the same exclusions (packages/server/Dockerfile.dockerignore).
# Then asserts that no devDependency of any workspace was installed and boots the server
# to /healthz. Usage (from anywhere):  bash packages/server/scripts/runtime-closure-check.sh
# Env: KEEP=1 keeps the temp tree; PORT (default 39871).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
WORK="$(mktemp -d)"
PORT="${PORT:-39871}"
SERVER_PID=""
cleanup() {
  if [ -n "$SERVER_PID" ]; then kill "$SERVER_PID" 2>/dev/null || true; wait "$SERVER_PID" 2>/dev/null || true; fi
  if [ "${KEEP:-0}" = 1 ]; then echo "kept: $WORK"; else rm -rf "$WORK"; fi
}
trap cleanup EXIT

say() { printf '== %s\n' "$*"; }

# 1) deps stage: root manifests + every workspace manifest (bun resolves the whole
#    workspace graph against the frozen lockfile), production install for the server.
say "deps: production install for @hola/server"
mkdir -p "$WORK/deps"
cp "$ROOT/package.json" "$ROOT/bun.lock" "$WORK/deps/"
for p in "$ROOT"/packages/*/package.json; do
  d="$WORK/deps/packages/$(basename "$(dirname "$p")")"
  mkdir -p "$d" && cp "$p" "$d/"
done
(cd "$WORK/deps" && bun install --frozen-lockfile --production --filter @hola/server >/dev/null)

# 2) runtime stage: node_modules from deps + only server/shared sources, tests excluded.
say "runtime: copy the COPY set"
RT="$WORK/app"
mkdir -p "$RT/packages"
cp "$ROOT/package.json" "$RT/"
cp -a "$WORK/deps/node_modules" "$RT/node_modules"
for pkg in server shared; do
  mkdir -p "$RT/packages/$pkg"
  (cd "$ROOT/packages/$pkg" && tar cf - \
    --exclude='./node_modules' --exclude='__tests__' --exclude='*.test.ts' --exclude='*.it.ts' \
    --exclude='./dist' --exclude='./coverage' --exclude='./scripts' --exclude='*.selftest.sh' --exclude='./test-docker-compose.yml' .) \
    | (cd "$RT/packages/$pkg" && tar xf -)
  if [ -d "$WORK/deps/packages/$pkg/node_modules" ]; then cp -a "$WORK/deps/packages/$pkg/node_modules" "$RT/packages/$pkg/node_modules"; fi
done

# 3) no devDependency of ANY workspace may be present (unless it is also a production
#    dependency of the server closure, e.g. a shared runtime library).
say "closure: no devDependencies"
prod="$(cd "$RT" && bun -e '
  const fs=require("fs");const p=n=>JSON.parse(fs.readFileSync(n,"utf8"));
  const s=new Set();for(const f of ["packages/server/package.json","packages/shared/package.json"])for(const k of Object.keys(p(f).dependencies??{}))s.add(k);
  console.log([...s].join(" "));')"
dev="$(cd "$ROOT" && bun -e '
  const fs=require("fs");const s=new Set();
  for(const d of fs.readdirSync("packages")){const f=`packages/${d}/package.json`;if(!fs.existsSync(f))continue;for(const k of Object.keys(JSON.parse(fs.readFileSync(f,"utf8")).devDependencies??{}))s.add(k)}
  for(const k of Object.keys(JSON.parse(fs.readFileSync("package.json","utf8")).devDependencies??{}))s.add(k);
  console.log([...s].sort().join(" "));')"
leaked=()
for d in $dev; do
  case " $prod " in *" $d "*) continue ;; esac
  if [ -e "$RT/node_modules/$d" ]; then leaked+=("$d"); fi
done
if [ "${#leaked[@]}" -gt 0 ]; then echo "FAIL: devDependencies in the runtime closure: ${leaked[*]}" >&2; exit 1; fi
for w in web cli sdk release compose; do
  if [ -e "$RT/packages/$w" ]; then echo "FAIL: packages/$w is in the runtime tree" >&2; exit 1; fi
done
if find "$RT/packages" -name '__tests__' -o -name '*.test.ts' -o -name '*.it.ts' | grep -q .; then echo "FAIL: tests in the runtime tree" >&2; exit 1; fi
echo "node_modules entries: $(ls "$RT/node_modules" | wc -l)  (top-level, incl. scopes)"
echo "runtime tree size:   $(du -sh "$RT" | cut -f1)"
echo "node_modules size:   $(du -sh "$RT/node_modules" | cut -f1)"

# 4) boot to /healthz exactly as the image does (WORKDIR packages/server, `bun run start`).
say "boot: /healthz"
mkdir -p "$WORK/data"
(cd "$RT/packages/server" && NODE_ENV=production PORT="$PORT" HOLA_DATA_DIR="$WORK/data" bun run start >"$WORK/server.log" 2>&1) &
SERVER_PID=$!
for _ in $(seq 1 60); do
  if code="$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$PORT/healthz")" && [ "$code" = 200 ]; then
    echo "healthz: 200"
    echo "PASS: runtime closure boots"
    exit 0
  fi
  sleep 0.5
done
echo "FAIL: /healthz did not answer 200; server log:" >&2
tail -40 "$WORK/server.log" >&2
exit 1
