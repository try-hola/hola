#!/usr/bin/env bash
# Self-test for the Docker apt key pin in packages/server/Dockerfile (hola#665): runs the
# Dockerfile's own check (the lines between `apt-key-check:begin` and `:end`) against
# throwaway keys. The pinned key passes; a different key, the pinned key plus a second
# one, an empty file and garbage are all refused. No Docker, no network.
# Run: bash packages/server/scripts/apt-key-check.selftest.sh   (exit 0 = pass)
# APT_KEY_LIVE=1 additionally fetches Docker's real key and checks it against the pin.
set -euo pipefail
HERE=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
DOCKERFILE="$HERE/../Dockerfile"
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
fails=0
ok()  { echo "  ok   $1"; }
bad() { echo "  FAIL $1"; fails=$((fails+1)); }

# The check exactly as the image build runs it: comment lines dropped (Docker strips
# them inside a RUN), line continuations joined.
snippet=$(awk '/# apt-key-check:begin/ { on = 1; next } /# apt-key-check:end/ { on = 0 } on && $1 !~ /^#/' "$DOCKERFILE" | sed -e 's/[[:space:]]*\\$//')
[[ -n "$snippet" ]] || { echo "FAIL: no apt-key-check block in $DOCKERFILE" >&2; exit 1; }
pin=$(sed -n 's/^ARG DOCKER_APT_KEY_FINGERPRINT=//p' "$DOCKERFILE")

check() { # check <key-file> <pinned-fingerprint>  -> exit status of the Dockerfile's check
  env -i PATH="$PATH" key="$1" DOCKER_APT_KEY_FINGERPRINT="$2" sh -c "set -eu; $snippet" >/dev/null 2>&1
}

# Throwaway keys, generated in their own keyring.
export GNUPGHOME="$T/gnupg"; mkdir -m 700 "$GNUPGHOME"
gen() { gpg --batch --pinentry-mode loopback --passphrase '' --quick-gen-key "$1" ed25519 sign never 2>/dev/null; }
gen 'Selftest A <a@example.invalid>'; gen 'Selftest B <b@example.invalid>'
fpr() { gpg --with-colons --fingerprint "$1" 2>/dev/null | awk -F: '$1 == "fpr" { print $10; exit }'; }
A=$(fpr a@example.invalid); B=$(fpr b@example.invalid)
gpg --armor --export a@example.invalid > "$T/a.asc" 2>/dev/null
gpg --armor --export b@example.invalid > "$T/b.asc" 2>/dev/null
cat "$T/a.asc" "$T/b.asc" > "$T/ab.asc"
: > "$T/empty.asc"
printf 'not a key\n' > "$T/garbage.asc"
unset GNUPGHOME

[[ "$pin" =~ ^[0-9A-F]{40}$ ]] && ok "the pin is a full v4 fingerprint ($pin)" || bad "the pin '$pin' is not a 40-hex fingerprint"
check "$T/a.asc" "$A" && ok "the pinned key passes" || bad "the pinned key was refused"
check "$T/a.asc" "$B" && bad "a different key passed" || ok "a different key is refused"
check "$T/ab.asc" "$A" && bad "the pinned key plus a second key passed" || ok "an extra key beside the pinned one is refused"
check "$T/empty.asc" "$A" && bad "an empty key file passed" || ok "an empty key file is refused"
check "$T/garbage.asc" "$A" && bad "garbage passed" || ok "garbage is refused"
check "$T/a.asc" "$pin" && bad "a throwaway key passed against the real pin" || ok "the real pin refuses a throwaway key"

# The key is checked before apt is pointed at Docker's repository.
end_line=$(grep -n 'apt-key-check:end' "$DOCKERFILE" | cut -d: -f1)
repo_line=$(grep -n 'download.docker.com/linux/debian ${codename}' "$DOCKERFILE" | cut -d: -f1)
[[ -n "$end_line" && -n "$repo_line" && "$end_line" -lt "$repo_line" ]] && ok "the check runs before the repository is added" || bad "the check does not precede the docker.list entry"

if [[ "${APT_KEY_LIVE:-0}" == 1 ]]; then
  curl -fsSL https://download.docker.com/linux/debian/gpg -o "$T/docker.asc"
  check "$T/docker.asc" "$pin" && ok "Docker's published key matches the pin" || bad "Docker's published key does NOT match the pin"
fi

if [[ $fails -gt 0 ]]; then echo "$fails failure(s)"; exit 1; fi
echo "all passed"
