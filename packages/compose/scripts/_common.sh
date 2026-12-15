#!/usr/bin/env bash
set -euo pipefail
SCRIPT_DIR=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" &> /dev/null && pwd)
ROOT_DIR=$(cd "$SCRIPT_DIR/.." && pwd)

export COMPOSE_PROJECT_NAME=${COMPOSE_PROJECT_NAME:-hola}

COMPOSE_FILE="$ROOT_DIR/docker-compose.yml"
ENV_FILE="$ROOT_DIR/.env"
DEV_FILE="$ROOT_DIR/docker-compose.dev.yml"
DNS01_FILE="$ROOT_DIR/docker-compose.dns01.yml"
BUILD_FILE="$ROOT_DIR/docker-compose.build.yml"
VERSION_FILE="$ROOT_DIR/VERSION"

# Pin the platform images (server/web) to the released version. The release
# bundle ships a VERSION file; a plain source checkout has none, so dev/local
# falls back to :latest (the dev overlay swaps these images for oven/bun:1
# anyway). An explicit HOLA_VERSION in the environment always wins.
if [[ -z "${HOLA_VERSION:-}" && -f "$VERSION_FILE" ]]; then
  HOLA_VERSION=$(tr -d ' \t\r\n' < "$VERSION_FILE")
fi
export HOLA_VERSION=${HOLA_VERSION:-latest}

# Spec 013: a release bundle also ships IMAGES, naming the exact server/web image
# DIGESTS the release built, scanned and signed. The bundle itself is verified
# (signed SHA256SUMS) before extraction, so pulling by these digests extends that
# verification to the images. Only these two keys, only digest-pinned refs under
# ghcr.io/try-hola; anything else is refused. An explicit HOLA_SERVER_IMAGE /
# HOLA_WEB_IMAGE in the environment wins, and a local build (HOLA_BUILD) or the
# dev stack ignores the file (they do not run the published images). The file names
# its own VERSION: a stale IMAGES left behind by extracting an older bundle over a
# newer one (tar never deletes) does not match and is ignored.
IMAGES_FILE="$ROOT_DIR/IMAGES"
load_release_images() {
  [[ -f "$IMAGES_FILE" ]] || return 0
  [[ "${HOLA_BUILD:-}" == "1" || "${HOLA_BUILD:-}" == "true" || "${HOLA_DEV:-}" == "1" || "${HOLA_DEV:-}" == "true" ]] && return 0
  local line key val for_version
  for_version=$(grep -E '^VERSION=' "$IMAGES_FILE" | head -1 | cut -d= -f2- | tr -d ' \t\r\n' || true)
  if [[ "$for_version" != "$HOLA_VERSION" ]]; then
    echo "[compose] IMAGES is for version '${for_version:-?}', not $HOLA_VERSION; ignoring it (images by tag)" >&2
    return 0
  fi
  while IFS= read -r line || [[ -n "$line" ]]; do
    line=${line%$'\r'}
    [[ -z "$line" || "$line" == \#* ]] && continue
    key=${line%%=*}; val=${line#*=}
    case "$key" in
      VERSION) continue ;;
      HOLA_SERVER_IMAGE) [[ "$val" =~ ^ghcr\.io/try-hola/server@sha256:[0-9a-f]{64}$ ]] || { echo "[compose] IMAGES: malformed $key=$val" >&2; return 1; } ;;
      HOLA_WEB_IMAGE)    [[ "$val" =~ ^ghcr\.io/try-hola/web@sha256:[0-9a-f]{64}$ ]]    || { echo "[compose] IMAGES: malformed $key=$val" >&2; return 1; } ;;
      *) echo "[compose] IMAGES: unexpected key '$key'" >&2; return 1 ;;
    esac
    [[ -n "${!key:-}" ]] || export "$key=$val"
  done < "$IMAGES_FILE"
}
load_release_images || { echo "[compose] refusing to start with a malformed $IMAGES_FILE" >&2; exit 1; }

# Read a key from .env without sourcing it (values may contain spaces/quotes).
env_file_get() { [[ -f "$ENV_FILE" ]] && grep -E "^$1=" "$ENV_FILE" | tail -1 | cut -d= -f2- | xargs || true; }

# Large-upload lane readTimeout (spec 015, hola#641). Both compose files hand
# HOLA_UPLOAD_LANE_READ_TIMEOUT (default 3600s) to Traefik's `uploads` entrypoint,
# which accepts any duration, so the bound is enforced here before `up`: a whole
# number with an optional s/m/h unit (bare = seconds), between 60s and 6h. A bad
# value is refused, never clamped. The server applies the same rule
# (routing.ts parseUploadLaneReadTimeout) to a stack started without this script;
# keep the two in step. Prints the reason and returns 1 when the value is refused.
# The shell environment wins over .env, as it does for compose itself.
upload_lane_read_timeout_error() {
  local value n unit seconds
  value="${HOLA_UPLOAD_LANE_READ_TIMEOUT:-$(env_file_get HOLA_UPLOAD_LANE_READ_TIMEOUT)}"
  value="${value#"${value%%[![:space:]]*}"}"; value="${value%"${value##*[![:space:]]}"}"
  [[ -n "$value" ]] || value="3600s"
  if [[ ! "$value" =~ ^([1-9][0-9]{0,5})([smh]?)$ ]]; then
    echo "HOLA_UPLOAD_LANE_READ_TIMEOUT='$value' is not a duration like 3600s, 90m or 2h; it must be between 60s and 6h"
    return 1
  fi
  n=${BASH_REMATCH[1]}; unit=${BASH_REMATCH[2]}
  case "$unit" in h) seconds=$((n * 3600)) ;; m) seconds=$((n * 60)) ;; *) seconds=$n ;; esac
  if (( seconds < 60 || seconds > 21600 )); then
    echo "HOLA_UPLOAD_LANE_READ_TIMEOUT='$value' is out of bounds; it must be between 60s and 6h"
    return 1
  fi
  return 0
}

# Default to the PRODUCTION stack. The dev override (Bun dev servers, HTTP only,
# auth disabled) is opt-in via HOLA_DEV=1, so a fresh-host install is correct.
# The dev file is named *.dev.yml (not *.override.yml) so `docker compose` never
# auto-merges it — production stays the default even for a bare `docker compose`.
COMPOSE_FILES=("-f" "$COMPOSE_FILE")
HOLA_MODE="production"
if [[ "${HOLA_DEV:-}" == "1" || "${HOLA_DEV:-}" == "true" ]]; then
  if [[ -f "$DEV_FILE" ]]; then
    COMPOSE_FILES+=("-f" "$DEV_FILE")
    HOLA_MODE="development"
  else
    echo "[compose] HOLA_DEV set but $DEV_FILE not found; using production stack" >&2
  fi
fi
export HOLA_MODE

# Local image-build overlay (opt-in via HOLA_BUILD=1). Restores the build context
# so the production stack builds server/web from source instead of pulling the
# published GHCR images. Pair with `up.sh --build`. Production only — dev already
# runs from source via the Bun dev servers.
if [[ "$HOLA_MODE" == "production" && ( "${HOLA_BUILD:-}" == "1" || "${HOLA_BUILD:-}" == "true" ) ]]; then
  if [[ -f "$BUILD_FILE" ]]; then
    COMPOSE_FILES+=("-f" "$BUILD_FILE")
    echo "[compose] Local image build enabled (docker-compose.build.yml)" >&2
  else
    echo "[compose] HOLA_BUILD set but $BUILD_FILE not found; pulling published images" >&2
  fi
fi

# DNS-01 TLS overlay (opt-in): activated when ACME_DNS_PROVIDER is set in .env.
# For private/homelab hosts not reachable on :80 — issues a wildcard cert via the
# DNS provider's API instead of HTTP-01. Not used in dev (HTTP only).
if [[ "$HOLA_MODE" == "production" && -n "$(env_file_get ACME_DNS_PROVIDER)" ]]; then
  if [[ -f "$DNS01_FILE" ]]; then
    COMPOSE_FILES+=("-f" "$DNS01_FILE")
    echo "[compose] DNS-01 TLS enabled (provider: $(env_file_get ACME_DNS_PROVIDER))" >&2
  else
    echo "[compose] ACME_DNS_PROVIDER set but $DNS01_FILE not found; using HTTP-01" >&2
  fi
fi

if [[ ! -f "$ENV_FILE" ]]; then
  echo "[compose] No .env found, using defaults from .env.example" >&2
fi

cd "$ROOT_DIR"
