#!/usr/bin/env bash
# Self-test for bin/check-release-version. No network; builds throwaway trees.
# Run: bash bin/check-release-version.selftest.sh   (exit 0 = pass)
set -euo pipefail
HERE=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
CHECK="$HERE/check-release-version"
TMP=$(mktemp -d); trap 'rm -rf "$TMP"' EXIT

fails=0
ok()  { echo "  ok   $1"; }
bad() { echo "  FAIL $1"; fails=$((fails+1)); }

# tree <dir> <cli_version> <package version...>: a minimal repo with the files the check reads.
tree() {
  local d=$1 cv=$2; shift 2
  mkdir -p "$d/packages/cli/src"
  printf "// Keep in sync with package.json.\nexport const CLI_VERSION = '%s';\n" "$cv" > "$d/packages/cli/src/version.ts"
  local p v
  for p in cli compose sdk server shared; do
    v=${1:-$cv}; shift || true
    mkdir -p "$d/packages/$p"
    printf '{\n  "name": "@hola/%s",\n  "version": "%s",\n  "private": true\n}\n' "$p" "$v" > "$d/packages/$p/package.json"
  done
}
pass() { if "$CHECK" "$1" "$2" >/dev/null 2>&1; then ok "$3"; else bad "$3"; fi; }
fail() { if "$CHECK" "$1" "$2" >/dev/null 2>&1; then bad "$3"; else ok "$3"; fi; }

tree "$TMP/good" 0.11.0-rc.19
pass cli-v0.11.0-rc.19 "$TMP/good" "matching pre-release tag is accepted"
fail cli-v0.11.0-rc.18 "$TMP/good" "a tag for the previous version is refused"
fail cli-v0.11.0-rc.20 "$TMP/good" "a tag ahead of the code is refused"

tree "$TMP/stable" 0.11.0
pass cli-v0.11.0 "$TMP/stable" "matching stable tag is accepted"
fail cli-v0.11.0-rc.1 "$TMP/stable" "a pre-release tag over a stable version is refused"

# The case this exists for: the tag moved, version.ts did not.
tree "$TMP/stale-cli" 0.11.0-rc.18 0.11.0-rc.19 0.11.0-rc.19 0.11.0-rc.19 0.11.0-rc.19 0.11.0-rc.19
fail cli-v0.11.0-rc.19 "$TMP/stale-cli" "a stale CLI_VERSION is refused even when every package.json was bumped"
out=$("$CHECK" cli-v0.11.0-rc.19 "$TMP/stale-cli" 2>&1 || true)
[[ "$out" == *"version.ts CLI_VERSION: 0.11.0-rc.18"* ]] && ok "the refusal names version.ts and its value" || bad "the refusal names version.ts and its value: $out"

tree "$TMP/stale-pkg" 0.11.0-rc.19 0.11.0-rc.19 0.11.0-rc.19 0.11.0-rc.19 0.11.0-rc.18 0.11.0-rc.19
fail cli-v0.11.0-rc.19 "$TMP/stale-pkg" "one stale package.json (server) is refused"
out=$("$CHECK" cli-v0.11.0-rc.19 "$TMP/stale-pkg" 2>&1 || true)
[[ "$out" == *"packages/server/package.json version: 0.11.0-rc.18"* ]] && ok "the refusal names the stale package" || bad "the refusal names the stale package: $out"

tree "$TMP/missing" 0.11.0-rc.19; rm "$TMP/missing/packages/cli/src/version.ts"
fail cli-v0.11.0-rc.19 "$TMP/missing" "a missing version.ts is refused, not skipped"
tree "$TMP/missing-pkg" 0.11.0-rc.19; rm "$TMP/missing-pkg/packages/sdk/package.json"
fail cli-v0.11.0-rc.19 "$TMP/missing-pkg" "a missing package.json is refused, not skipped"

fail v0.11.0 "$TMP/good" "a tag without the cli- prefix is refused"
fail cli-v0.11 "$TMP/good" "a tag that is not semver is refused"
fail 'cli-v0.11.0-rc.19; true' "$TMP/good" "a tag with trailing text is refused"
"$CHECK" >/dev/null 2>&1 && bad "no arguments is a usage error" || { [[ $? -eq 2 ]] && ok "no arguments exits 2" || bad "no arguments exits 2"; }

# The real tree at HEAD must agree with itself.
real=$(sed -n "s/^export const CLI_VERSION = '\([^']*\)';.*/\1/p" "$HERE/../packages/cli/src/version.ts")
pass "cli-v$real" "$HERE/.." "the repository at HEAD matches its own CLI_VERSION ($real)"

echo "check-release-version selftest: $fails failure(s)"
[[ $fails -eq 0 ]]
