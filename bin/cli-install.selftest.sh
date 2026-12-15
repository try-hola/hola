#!/usr/bin/env bash
# Self-test for cli-install.sh release verification (spec 013, FR-009).
# Stubs curl, cosign, git and uname on PATH; no network.
# Run: bash bin/cli-install.selftest.sh   (exit 0 = pass)
set -euo pipefail
HERE=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
SCRIPT="$HERE/../cli-install.sh"
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT

fails=0
ok()  { echo "  ok   $1"; }
bad() { echo "  FAIL $1"; fails=$((fails+1)); }

TAG=cli-v9.9.9
ASSET=hola-linux-x64
# Fake release payloads served by the stub curl.
mkdir -p "$T/rel" "$T/stub"
printf 'BINARY-BYTES\n' > "$T/rel/$ASSET"
GOOD_SUM=$(sha256sum "$T/rel/$ASSET" | cut -d' ' -f1)

cat > "$T/stub/curl" <<'STUB'
#!/bin/sh
# Usage forms: curl -fsSL URL [-o OUT] | curl -fSL URL -o OUT
out=""; url=""
while [ $# -gt 0 ]; do
  case "$1" in -o) out="$2"; shift 2 ;; -*) shift ;; *) url="$1"; shift ;; esac
done
echo "$url" >> "$STUB_LOG"
name="${url##*/}"
case "$url" in
  https://api.github.com/*)
    printf '{"tag_name": "%s", "assets": [{"browser_download_url": "https://github.com/try-hola/hola/releases/download/%s/hola-linux-x64"}]}\n' "$STUB_TAG" "$STUB_TAG"
    exit 0 ;;
esac
src="$STUB_REL/$name"
[ -f "$src" ] || exit 22
if [ -n "$out" ]; then cp "$src" "$out"; else cat "$src"; fi
STUB
cat > "$T/stub/uname" <<'STUB'
#!/bin/sh
case "$1" in -s) echo Linux ;; -m) echo x86_64 ;; *) echo Linux ;; esac
STUB
cat > "$T/stub/git" <<'STUB'
#!/bin/sh
echo "git $*" >> "$STUB_LOG"; exit 1
STUB
cat > "$T/cosign-ok" <<'STUB'
#!/bin/sh
echo "cosign $*" >> "$STUB_LOG"; exit 0
STUB
cat > "$T/cosign-bad" <<'STUB'
#!/bin/sh
echo "cosign $*" >> "$STUB_LOG"; exit 1
STUB
chmod +x "$T"/stub/* "$T/cosign-ok" "$T/cosign-bad"

# A PATH with the stubs and the basic tools, but without any real cosign/git/curl.
mkdir -p "$T/sys"
for t in sh cat cp mv rm mkdir mktemp chmod grep sed awk head cut sha256sum printf tr dirname env; do
  # Prefer the system binary over any wrapper earlier on the caller's PATH.
  p=""; for d in /usr/bin /bin /usr/local/bin; do [ -x "$d/$t" ] && { p="$d/$t"; break; }; done
  [ -n "$p" ] || p=$(type -P "$t" 2>/dev/null) || true
  [ -n "$p" ] && ln -sf "$p" "$T/sys/$t"
done

# run <name> <sums: good|bad|none> <cosign: none|ok|bad> [env...] -- [args]
run() {
  local name=$1 sums=$2 cos=$3; shift 3
  local home="$T/home-$name"; mkdir -p "$home"
  rm -f "$T/rel/SHA256SUMS" "$T/rel/SHA256SUMS.sigstore.json" "$T/stub/cosign"
  case "$sums" in
    good) printf '%s  %s\n%s  other\n' "$GOOD_SUM" "$ASSET" "$(printf 0%.0s $(seq 64))" > "$T/rel/SHA256SUMS" ;;
    bad)  printf '%s  %s\n' "$(printf a%.0s $(seq 64))" "$ASSET" > "$T/rel/SHA256SUMS" ;;
  esac
  [ "$sums" = none ] || echo '{}' > "$T/rel/SHA256SUMS.sigstore.json"
  [ "$cos" = none ] || cp "$T/cosign-$cos" "$T/stub/cosign"
  : > "$T/log-$name"
  env -i PATH="$T/stub:$T/sys" HOME="$home" STUB_LOG="$T/log-$name" STUB_REL="$T/rel" STUB_TAG="$TAG" \
    HOLA_INSTALL_DIR="$home/bin" "$@" sh "$SCRIPT" > "$T/out-$name" 2>&1
}
installed() { [ -x "$T/home-$1/bin/hola" ]; }

# 1. good checksum, no cosign -> installs, says integrity only
if run integrity good none && installed integrity && grep -q 'INTEGRITY only' "$T/out-integrity"; then ok "good checksum without cosign installs and says integrity only"; else bad "integrity-only install"; cat "$T/out-integrity"; fi
# 2. bad checksum -> refuses
if ! run badsum bad none && ! installed badsum && grep -q 'checksum mismatch' "$T/out-badsum"; then ok "checksum mismatch refuses"; else bad "checksum mismatch"; cat "$T/out-badsum"; fi
# 3. cosign ok -> verified with exact identity
if run signed good ok && installed signed \
  && grep -q -- "--certificate-identity https://github.com/try-hola/hola/.github/workflows/cli-release.yml@refs/tags/$TAG" "$T/log-signed" \
  && grep -q -- '--certificate-oidc-issuer https://token.actions.githubusercontent.com' "$T/log-signed"; then
  ok "cosign verifies against the exact release identity"; else bad "cosign identity"; cat "$T/out-signed" "$T/log-signed"; fi
# 4. cosign fails -> refuses
if ! run sigfail good bad && ! installed sigfail && grep -q 'signature verification FAILED' "$T/out-sigfail"; then ok "signature failure refuses"; else bad "signature failure"; cat "$T/out-sigfail"; fi
# 5. HOLA_VERIFY=signature without cosign -> refuses
if ! run strict good none HOLA_VERIFY=signature && ! installed strict; then ok "HOLA_VERIFY=signature without cosign refuses"; else bad "strict mode"; fi
# 6. no SHA256SUMS -> refuses; with HOLA_ALLOW_UNSIGNED=1 installs loudly
if ! run legacy none none && ! installed legacy && grep -q 'HOLA_ALLOW_UNSIGNED=1' "$T/out-legacy"; then ok "legacy release refused by default"; else bad "legacy refusal"; cat "$T/out-legacy"; fi
if run legacyok none none HOLA_ALLOW_UNSIGNED=1 && installed legacyok && grep -q 'WITHOUT any verification' "$T/out-legacyok"; then ok "legacy release installs with HOLA_ALLOW_UNSIGNED=1, loudly"; else bad "legacy opt-in"; cat "$T/out-legacyok"; fi
# 7. asset absent -> refuses and never falls back to git
rm -f "$T/rel/$ASSET.bak"; mv "$T/rel/$ASSET" "$T/rel/$ASSET.bak"
if ! run noasset good none && ! installed noasset && ! grep -q '^git ' "$T/log-noasset"; then ok "missing asset refuses without a source fallback"; else bad "missing asset"; cat "$T/out-noasset"; fi
mv "$T/rel/$ASSET.bak" "$T/rel/$ASSET"
# 8. asset not listed -> refuses
printf '%s  other\n' "$GOOD_SUM" > "$T/rel/SHA256SUMS"
env -i PATH="$T/stub:$T/sys" HOME="$T/home-unlisted2" STUB_LOG="$T/log-u2" STUB_REL="$T/rel" STUB_TAG="$TAG" \
  HOLA_INSTALL_DIR="$T/home-unlisted2/bin" sh "$SCRIPT" > "$T/out-u2" 2>&1 && bad "unlisted asset installed" || {
  grep -q 'not listed' "$T/out-u2" && ok "asset missing from SHA256SUMS refuses" || { bad "unlisted message"; cat "$T/out-u2"; }; }

echo
if [ "$fails" -eq 0 ]; then echo "cli-install selftest: PASS"; else echo "cli-install selftest: $fails FAIL"; exit 1; fi
