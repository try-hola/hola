#!/usr/bin/env bash
# Fetch the pinned Traefik binary for the real-Traefik routing check (hola#675), verified
# against a pinned SHA-256 before it is unpacked. No Docker.
#
# The version is the one the platform stack runs (packages/compose/docker-compose.yml,
# `traefik:` image tag, before its `@sha256:` digest); the check itself fails if the two ever disagree. The SHA-256s are
# the release's own `traefik_v<version>_checksums.txt` values, and the amd64 binary they
# unpack to is byte-identical to /usr/local/bin/traefik in the `traefik:v<version>` image.
#
# Usage: bash packages/server/scripts/fetch-traefik.sh <dest-dir>
#   then: TRAEFIK_BIN=<dest-dir>/traefik bun run --cwd packages/server test:traefik
set -euo pipefail

TRAEFIK_VERSION=3.5.6
TRAEFIK_SHA256_AMD64=c30a5e777dcdc3339e187da01de64b5db37dd82c024f253754b128257d5af310
TRAEFIK_SHA256_ARM64=c279691991b9ef35eda1b550ab6e0e980d4ccb031f0082b1554c731bcc48b770

dest="${1:?usage: fetch-traefik.sh <dest-dir>}"
case "$(uname -m)" in
  x86_64 | amd64) arch=amd64; sha="$TRAEFIK_SHA256_AMD64" ;;
  aarch64 | arm64) arch=arm64; sha="$TRAEFIK_SHA256_ARM64" ;;
  *) echo "unsupported architecture: $(uname -m)" >&2; exit 1 ;;
esac
[ "$(uname -s)" = Linux ] || { echo "the pinned binary is linux-only; got $(uname -s)" >&2; exit 1; }

mkdir -p "$dest"
tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT
tarball="traefik_v${TRAEFIK_VERSION}_linux_${arch}.tar.gz"
curl -fsSL -o "$tmp/$tarball" "https://github.com/traefik/traefik/releases/download/v${TRAEFIK_VERSION}/${tarball}"
echo "${sha}  $tmp/$tarball" | sha256sum -c -
tar -xzf "$tmp/$tarball" -C "$dest" traefik
chmod 0755 "$dest/traefik"
"$dest/traefik" version
