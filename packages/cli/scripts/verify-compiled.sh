#!/usr/bin/env bash
# Spec 013 SC-002: prove the release verifier works inside a compiled CLI binary
# (embedded trusted root, offline). Not part of the default gate: it compiles a
# ~100 MB binary. Run from anywhere: packages/cli/scripts/verify-compiled.sh
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
cli="$(cd "$here/.." && pwd)"
out="$(mktemp -d "${TMPDIR:-/tmp}/hola-verify-compiled.XXXXXX")"
trap 'rm -rf "$out"' EXIT
bun build --compile "$here/verify-fixture.ts" --outfile "$out/verify-fixture" >/dev/null
echo "compiled: $(du -h "$out/verify-fixture" | cut -f1)"
# Run from an unrelated directory so nothing but the binary's embedded data is used.
(cd "$out" && ./verify-fixture "$cli/src/__tests__/fixtures/sigstore")
