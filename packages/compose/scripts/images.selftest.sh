#!/usr/bin/env bash
# Self-test for scripts/_common.sh IMAGES handling (spec 013): a release bundle pins
# the signed server/web digests; malformed files are refused; a stale file is ignored;
# an explicit env value, a local build and the dev stack win. No Docker.
# Run: bash packages/compose/scripts/images.selftest.sh   (exit 0 = pass)
set -euo pipefail
HERE=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
fails=0
ok()  { echo "  ok   $1"; }
bad() { echo "  FAIL $1"; fails=$((fails+1)); }

S="sha256:$(printf 'a%.0s' $(seq 64))"
W="sha256:$(printf 'b%.0s' $(seq 64))"
bundle() { # bundle <dir> <images-content|-> <version>
  rm -rf "$1"; mkdir -p "$1/scripts"
  cp "$HERE/_common.sh" "$1/scripts/"
  printf '%s\n' "$3" > "$1/VERSION"
  [[ "$2" == - ]] || printf '%s\n' "$2" > "$1/IMAGES"
}
probe() { # probe <dir> [env...] -> prints SERVER|WEB or fails
  env -i PATH="$PATH" HOME="$T" "${@:2}" bash -c "source '$1/scripts/_common.sh' >/dev/null && echo \"\${HOLA_SERVER_IMAGE:-tag}|\${HOLA_WEB_IMAGE:-tag}\""
}
GOOD="VERSION=1.2.0
HOLA_SERVER_IMAGE=ghcr.io/try-hola/server@$S
HOLA_WEB_IMAGE=ghcr.io/try-hola/web@$W"

bundle "$T/a" "$GOOD" 1.2.0
[[ "$(probe "$T/a")" == "ghcr.io/try-hola/server@$S|ghcr.io/try-hola/web@$W" ]] && ok "release IMAGES pins both digests" || bad "pinning"
bundle "$T/b" - 1.2.0
[[ "$(probe "$T/b")" == "tag|tag" ]] && ok "no IMAGES: images by tag" || bad "no IMAGES"
bundle "$T/c" "$GOOD" 1.1.0
[[ "$(probe "$T/c" 2>/dev/null)" == "tag|tag" ]] && ok "stale IMAGES for another version is ignored" || bad "stale"
[[ "$(probe "$T/a" HOLA_SERVER_IMAGE=custom:1)" == "custom:1|ghcr.io/try-hola/web@$W" ]] && ok "explicit env wins" || bad "env wins"
[[ "$(probe "$T/a" HOLA_BUILD=1)" == "tag|tag" ]] && ok "HOLA_BUILD ignores IMAGES" || bad "build"
bundle "$T/d" "VERSION=1.2.0
HOLA_SERVER_IMAGE=ghcr.io/evil/server@$S" 1.2.0
probe "$T/d" >/dev/null 2>&1 && bad "foreign repository accepted" || ok "foreign repository refused"
bundle "$T/e" "VERSION=1.2.0
HOLA_SERVER_IMAGE=ghcr.io/try-hola/server:1.2.0" 1.2.0
probe "$T/e" >/dev/null 2>&1 && bad "tag accepted" || ok "a tag (not a digest) is refused"
bundle "$T/f" "VERSION=1.2.0
LD_PRELOAD=/tmp/x" 1.2.0
probe "$T/f" >/dev/null 2>&1 && bad "unknown key accepted" || ok "unknown key refused"

echo
if [[ "$fails" == 0 ]]; then echo "images selftest: PASS"; else echo "images selftest: $fails FAIL"; exit 1; fi
