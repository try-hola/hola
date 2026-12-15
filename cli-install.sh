#!/bin/sh
# Hola CLI installer.
#
#   curl -fsSL https://raw.githubusercontent.com/try-hola/hola/main/cli-install.sh | sh
#
# While only pre-release builds are published (or to grab the latest -rc.N),
# install the newest release INCLUDING pre-releases:
#   curl -fsSL https://raw.githubusercontent.com/try-hola/hola/main/cli-install.sh | sh -s -- --prerelease
#
# Installs the `hola` command from the prebuilt binary of the chosen GitHub
# release for your platform. Until the CLI is published to npm this is the
# supported install path.
#
# Verification (spec 013, docs/release/ARTIFACT_TRUST.md):
#   - The binary's SHA-256 MUST match the release's SHA256SUMS. A mismatch is fatal.
#   - When `cosign` is on PATH, SHA256SUMS's keyless signature is verified against
#     the release workflow identity for that exact tag; a failure is fatal. Without
#     cosign only integrity (not origin) is checked, and the script says so.
#     HOLA_VERIFY=signature makes the signature check mandatory.
#   - A release without SHA256SUMS (legacy, before signing; the server answers 404) is
#     refused unless HOLA_ALLOW_UNSIGNED=1, and ALWAYS refused under
#     HOLA_VERIFY=signature. Any other failure to fetch SHA256SUMS (network, 5xx,
#     rate limit) is fatal: it is never treated as "this release is unsigned".
#   - Every download URL is built from the resolved tag; the release tag must be
#     cli-v<semver>, since it names the signing identity.
#   - Building from source happens ONLY with --from-source, never as a fallback.
#
# Options:
#   --prerelease        Install the newest release INCLUDING pre-releases
#                       (default: only the latest stable release is considered)
#   --from-source       Build from the git checkout of the default branch instead
#                       of installing a release binary (no release artifact is used)
#
# Environment overrides:
#   HOLA_INSTALL_DIR    install directory   (default: $HOME/.local/bin)
#   HOLA_REPO_SLUG      owner/repo          (default: try-hola/hola)
#   HOLA_VERSION        release tag to pull (e.g. cli-v0.7.6-rc.2); overrides --prerelease
#   HOLA_PRERELEASE     set to "true" for the same effect as --prerelease
#   HOLA_VERIFY         "signature" to require cosign signature verification
#   HOLA_ALLOW_UNSIGNED "1" to install a legacy release that has no SHA256SUMS
set -eu

REPO_SLUG="${HOLA_REPO_SLUG:-try-hola/hola}"
INSTALL_DIR="${HOLA_INSTALL_DIR:-$HOME/.local/bin}"
VERSION="${HOLA_VERSION:-latest}"
PRERELEASE="${HOLA_PRERELEASE:-false}"
VERIFY="${HOLA_VERIFY:-}"
ALLOW_UNSIGNED="${HOLA_ALLOW_UNSIGNED:-}"
FROM_SOURCE="false"
BIN_NAME="hola"
OIDC_ISSUER="https://token.actions.githubusercontent.com"

info() { printf '\033[1;36m[hola]\033[0m %s\n' "$1"; }
warn() { printf '\033[1;33m[hola]\033[0m %s\n' "$1" >&2; }
die()  { printf '\033[1;31m[hola] error:\033[0m %s\n' "$1" >&2; exit 1; }

# Args (passed via `sh -s -- <args>` when piped from curl). Kept POSIX-simple.
while [ $# -gt 0 ]; do
  case "$1" in
    --prerelease) PRERELEASE="true"; shift ;;
    --from-source) FROM_SOURCE="true"; shift ;;
    -h|--help)
      printf 'Usage: cli-install.sh [--prerelease] [--from-source]\n'
      printf '  --prerelease   Install the newest release including pre-releases\n'
      printf '  --from-source  Build from the default branch instead of a release binary\n'
      exit 0 ;;
    *) die "Unknown option: $1 (see --help)." ;;
  esac
done

command -v curl >/dev/null 2>&1 || die "curl is required."

# Newest release tag including pre-releases. The /releases list is newest-first,
# so the first cli-v* tag_name is the most recent build (stable or pre-release).
# Empty on any failure so the caller can fall back to the latest stable release.
latest_prerelease_tag() {
  curl -fsSL "https://api.github.com/repos/${REPO_SLUG}/releases?per_page=20" 2>/dev/null \
    | grep '"tag_name"' \
    | sed -E 's/.*"tag_name": *"([^"]+)".*/\1/' \
    | grep -E '^cli-v' \
    | head -1
}

# --- detect platform -------------------------------------------------------
os="$(uname -s)"; arch="$(uname -m)"
case "$os" in
  Linux) os="linux" ;;
  Darwin) os="darwin" ;;
  *) die "unsupported OS: $os" ;;
esac
case "$arch" in
  x86_64 | amd64) arch="x64" ;;
  aarch64 | arm64) arch="arm64" ;;
  *) die "unsupported architecture: $arch" ;;
esac
ASSET="hola-${os}-${arch}"

mkdir -p "$INSTALL_DIR"
TARGET="$INSTALL_DIR/$BIN_NAME"

# --- resolve which release to pull -----------------------------------------
# An explicit HOLA_VERSION always wins (pin a tag). Otherwise --prerelease picks
# the newest release including pre-releases; the default is the latest STABLE
# release (GitHub's /releases/latest excludes pre-releases).
if [ "$VERSION" != "latest" ]; then
  API_URL="https://api.github.com/repos/${REPO_SLUG}/releases/tags/${VERSION}"
elif [ "$PRERELEASE" = "true" ]; then
  info "Resolving the latest pre-release…"
  tag="$(latest_prerelease_tag || true)"
  if [ -n "${tag:-}" ]; then
    VERSION="$tag"
    API_URL="https://api.github.com/repos/${REPO_SLUG}/releases/tags/${tag}"
  else
    warn "Could not resolve a pre-release; falling back to the latest stable release."
    API_URL="https://api.github.com/repos/${REPO_SLUG}/releases/latest"
  fi
else
  API_URL="https://api.github.com/repos/${REPO_SLUG}/releases/latest"
fi

# sha256 of a file with whatever this host has.
sha256_of() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | cut -d' ' -f1
  elif command -v shasum >/dev/null 2>&1; then shasum -a 256 "$1" | cut -d' ' -f1
  else return 1; fi
}

build_from_source() {
  warn "Building from source: this uses the git checkout of the default branch, NOT a signed release artifact."
  command -v git >/dev/null 2>&1 || die "git is required to build from source."
  if ! command -v bun >/dev/null 2>&1; then
    info "Installing Bun..."
    curl -fsSL https://bun.sh/install | bash
    export BUN_INSTALL="${BUN_INSTALL:-$HOME/.bun}"
    PATH="$BUN_INSTALL/bin:$PATH"
  fi
  command -v bun >/dev/null 2>&1 || die "Bun is not on PATH after install; open a new shell and retry."

  src="$(mktemp -d)"
  info "Cloning source into $src"
  git clone --depth 1 "https://github.com/${REPO_SLUG}.git" "$src"
  (
    cd "$src"
    bun install --frozen-lockfile
    bun build packages/cli/src/index.ts --compile \
      --target="bun-${os}-${arch}" --external react-devtools-core \
      --outfile "$TARGET"
  )
  rm -rf "$src"
}

if [ "$FROM_SOURCE" = "true" ]; then
  build_from_source
else
  RELEASE_JSON="$(curl -fsSL "$API_URL" 2>/dev/null || true)"
  DL_URL="$(printf '%s\n' "$RELEASE_JSON" \
    | grep -oE "https://[^\"]*/${ASSET}([\"[:space:]]|$)" \
    | sed 's/[",[:space:]]*$//' \
    | head -1 || true)"
  TAG="$(printf '%s\n' "$RELEASE_JSON" | grep '"tag_name"' | sed -E 's/.*"tag_name": *"([^"]+)".*/\1/' | head -1 || true)"
  [ -n "${TAG:-}" ] || { [ "$VERSION" != "latest" ] && TAG="$VERSION"; } || true

  [ -n "${DL_URL:-}" ] || die "No prebuilt ${ASSET} in release ${TAG:-$VERSION}. Re-run with --from-source to build from the default branch instead (not a release artifact)."
  [ -n "${TAG:-}" ] || die "Could not determine the release tag for ${DL_URL}; refusing to install without knowing which signing identity to expect."
  # The tag names the signing identity and every URL below: it must be exactly
  # cli-v<semver>, and the assets come from that tag's release, never from a URL
  # found elsewhere in the API response.
  printf '%s\n' "$TAG" | grep -Eq '^cli-v[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$' \
    || die "release tag '${TAG}' is not cli-v<semver>; refusing to install."
  BASE_URL="https://github.com/${REPO_SLUG}/releases/download/${TAG}"
  DL_URL="${BASE_URL}/${ASSET}"

  work="$(mktemp -d)"
  trap 'rm -rf "$work"' EXIT
  info "Downloading prebuilt ${ASSET} (${TAG})"
  curl -fSL "$DL_URL" -o "$work/$ASSET" || die "failed to download $DL_URL"

  # 200: the list exists and is checked. 404: a legacy release with no list. Anything
  # else (network, 5xx, rate limit): we cannot tell, so we stop rather than treat the
  # release as unsigned.
  sums_code="$(curl -sSL -o "$work/SHA256SUMS" -w '%{http_code}' "$BASE_URL/SHA256SUMS" 2>/dev/null || true)"
  case "$sums_code" in
    200) ;;
    404) rm -f "$work/SHA256SUMS" ;;
    *) die "could not download ${TAG}'s SHA256SUMS (HTTP ${sums_code:-error}); refusing to install without checking it. Retry later." ;;
  esac
  if [ "$sums_code" = 200 ]; then
    want="$(awk -v n="$ASSET" '($2 == n || $2 == "*" n) { print $1 }' "$work/SHA256SUMS" | head -1)"
    [ -n "$want" ] || die "${ASSET} is not listed in ${TAG}'s SHA256SUMS; refusing to install."
    got="$(sha256_of "$work/$ASSET")" || die "neither sha256sum nor shasum is available to verify the download."
    [ "$got" = "$want" ] || die "checksum mismatch for ${ASSET}: got ${got}, SHA256SUMS says ${want}. Refusing to install."

    identity="https://github.com/${REPO_SLUG}/.github/workflows/cli-release.yml@refs/tags/${TAG}"
    if command -v cosign >/dev/null 2>&1; then
      curl -fsSL "$BASE_URL/SHA256SUMS.sigstore.json" -o "$work/SHA256SUMS.sigstore.json" 2>/dev/null \
        || die "${TAG} has SHA256SUMS but no SHA256SUMS.sigstore.json; refusing to install."
      cosign verify-blob --bundle "$work/SHA256SUMS.sigstore.json" \
        --certificate-identity "$identity" --certificate-oidc-issuer "$OIDC_ISSUER" \
        "$work/SHA256SUMS" >/dev/null 2>&1 \
        || die "signature verification FAILED for ${TAG}'s SHA256SUMS (expected ${identity}). Refusing to install."
      info "Verified: ${ASSET} matches SHA256SUMS, signed by ${identity}."
    elif [ "$VERIFY" = "signature" ]; then
      die "HOLA_VERIFY=signature but cosign is not installed; install cosign and retry."
    else
      warn "Checked INTEGRITY only: ${ASSET} matches ${TAG}'s SHA256SUMS, but cosign is not installed,"
      warn "so the signature (who published it) was NOT verified. Install cosign, or set HOLA_VERIFY=signature, for origin verification."
    fi
  elif [ "$VERIFY" = "signature" ]; then
    die "${TAG} publishes no SHA256SUMS, so there is no signature to verify, and HOLA_VERIFY=signature requires one."
  elif [ "$ALLOW_UNSIGNED" = "1" ]; then
    warn "${TAG} publishes no SHA256SUMS (a legacy, unsigned release). Installing WITHOUT any verification because HOLA_ALLOW_UNSIGNED=1."
  else
    die "${TAG} publishes no SHA256SUMS, so it cannot be verified. Set HOLA_ALLOW_UNSIGNED=1 to install this legacy release anyway."
  fi

  chmod +x "$work/$ASSET"
  mv "$work/$ASSET" "$TARGET"
fi

chmod +x "$TARGET"
info "Installed $BIN_NAME to $TARGET"

# --- PATH + usage hints ----------------------------------------------------
case ":$PATH:" in
  *":$INSTALL_DIR:"*) ;;
  *) warn "$INSTALL_DIR is not on your PATH. Add it:"
     warn "  export PATH=\"$INSTALL_DIR:\$PATH\"" ;;
esac

info "Next steps:"
info "  • No server yet?  Set one up on a host:   $BIN_NAME bootstrap --host user@your-vm"
info "    (or generate a .env locally first with:  $BIN_NAME init)"
info "  • Already have a server?  Point the CLI at it:"
info "      export HOLA_API_URL=https://<your-hola-domain>"
info "      export HOLA_TOKEN=<admin-api-key>"
info "Run '$BIN_NAME --help' to see all commands."
