# Hola API server image. Build context is the repository root.
# Usage: docker build -f packages/server/Dockerfile -t hola/server:latest .
#
# Reduced runtime image (spec 013, hola#551): a `deps` stage installs ONLY the server's
# production dependency closure; the runtime stage carries that closure plus the server
# and shared sources (tests excluded, packages/server/Dockerfile.dockerignore) and the
# CLIs the server shells out to. No web/cli/sdk sources, no devDependencies (vitest,
# eslint, playwright, vite, typescript...). Re-check the closure without a daemon with
# `bash packages/server/scripts/runtime-closure-check.sh`.

# ---- deps: production install against the committed lockfile ----
FROM oven/bun:1.4.5@sha256:3aa040e5445efa09d75bb428a64ba50db13e2b3ac9b6b0c7f145615f62b2ee18 AS deps
WORKDIR /app
# bun resolves the whole workspace graph against the frozen lockfile, so every
# workspace manifest is needed; no workspace SOURCE is.
COPY package.json bun.lock ./
COPY packages/cli/package.json packages/cli/
COPY packages/compose/package.json packages/compose/
COPY packages/release/package.json packages/release/
COPY packages/sdk/package.json packages/sdk/
COPY packages/server/package.json packages/server/
COPY packages/shared/package.json packages/shared/
COPY packages/web/package.json packages/web/
RUN bun install --frozen-lockfile --production --filter @hola/server

# ---- runtime ----
FROM oven/bun:1.4.5-slim@sha256:b780593f3e10918cbdaec3d5a08d52224b9198069a65eb47812085c2ec007643 AS runtime
WORKDIR /app

# Runtime CLIs the server shells out to: the Docker CLI + compose plugin (deploy
# lifecycle), ORAS (pulls catalog app bundles from GHCR via `oras pull`,
# RealBundleService.ensurePulled) and cosign (bundle signature verification, F05).
# Installed before the source COPY so this layer caches independently of app changes.
#
# Docker's apt signing key is checked against its pinned fingerprint before apt trusts it.
# Every downloaded binary is checked against a pinned SHA-256 before it is unpacked
# (values: specs/013-artifact-trust-publishing/research.md R4; cosign's were taken from
# its release `cosign_checksums.txt`, itself verified against its Sigstore bundle).
#
# cosign (F05 history): it was once deliberately left out because a cosign PRESENT with no
# trust root used to pass having checked nothing. That inversion is fixed (no trust root ->
# `unverifiable`, which `required` refuses), and the official `hola` catalog source now
# carries a built-in trust root (the try-hola/apps publishing workflow identity, spec 013),
# so cosign is now useful here. It is the SAME version that signs in CI
# (.github/workflows/cli-release.yml COSIGN_VERSION). Custom sources still need an
# operator-configured HOLA_SIGNATURE_TRUST_*; see docs/OPERATIONS.md#bundle-signature-verification.
#
# GHCR auth: try-hola/* app packages are public, so no credentials / `oras login`
# are needed. Pulling private packages would require a GHCR token + `oras login`
# at startup — out of scope here.
#
# Docker's apt signing key ("Docker Release (CE deb) <docker@docker.com>") is pinned by
# its PRIMARY-key fingerprint as published in Docker's install docs
# (9DC8 5822 9FC7 DD38 854A  E2D8 8D81 803C 0EBF CD88), hola#665. The downloaded key file
# must hold exactly that one primary key: a second key would be trusted by `signed-by`.
ARG DOCKER_APT_KEY_FINGERPRINT=9DC858229FC7DD38854AE2D88D81803C0EBFCD88
# The Docker CLI and Compose plugin are pinned to exact apt versions (hola#891): the Compose
# version decides which keys exist and how they behave, so it changes only by editing these.
# The value carries the Debian release of the base image (`~debian.13~trixie`); a base image
# on a newer Debian fails this install until both are moved. Nothing bumps them
# automatically (Dependabot does not read apt packages): list the available versions with
# `apt-cache madison docker-ce-cli docker-compose-plugin` against Docker's repository, and
# check a new Compose version against the real-Docker integration tests.
ARG DOCKER_CE_CLI_VERSION=5:29.10.2-1~debian.13~trixie
ARG DOCKER_COMPOSE_PLUGIN_VERSION=5.8.1-1~debian.13~trixie
ARG ORAS_VERSION=1.3.6
ARG ORAS_SHA256_AMD64=66fb0ad7206f3f6fa77ed5b552049d364ccf4b50b1684554f731f76302b52ca0
ARG ORAS_SHA256_ARM64=b84269e78dfc2d5329a4aab373da3200de95e6c138338cf6c66c10c0a3f248c1
ARG COSIGN_VERSION=3.1.6
ARG COSIGN_SHA256_AMD64=318a99ade4156a0c4113aa983b46c0a0830fa7896a096c63121ee47b610a94c6
ARG COSIGN_SHA256_ARM64=bbb2ebc765f483cf9fac42da8763dddc2b55b350ee12ea0c44a520a6d6d52334
RUN set -eux; \
    apt-get update; \
    # Take the base image's pending Debian security/point-release fixes (e.g. perl-base,
    # an Essential package the slim base ships). The image-scan gate fails on any FIXABLE
    # CRITICAL, and the base tag can lag Debian's fixes by weeks.
    apt-get upgrade -y --no-install-recommends; \
    apt-get install -y --no-install-recommends curl ca-certificates gnupg; \
    arch="$(dpkg --print-architecture)"; \
    # --- Docker CLI + compose plugin (from Docker's official apt repo) ---
    # The deploy lifecycle shells out to `docker compose up` / `docker version`
    # (services/core/docker.ts) against the host engine via the mounted
    # /var/run/docker.sock. Without these, every app install fails preflight with
    # "docker: not found".
    install -m 0755 -d /etc/apt/keyrings; \
    curl -fsSL https://download.docker.com/linux/debian/gpg -o /etc/apt/keyrings/docker.asc; \
    key=/etc/apt/keyrings/docker.asc; \
    # apt-key-check:begin (exercised by packages/server/scripts/apt-key-check.selftest.sh)
    GNUPGHOME="$(mktemp -d)"; export GNUPGHOME; \
    primaries="$(gpg --batch --with-colons --show-keys "$key" | awk -F: '$1 == "pub" { want = 1; next } want && $1 == "fpr" { print $10; want = 0 }')"; \
    rm -rf "$GNUPGHOME"; unset GNUPGHOME; \
    if [ "$primaries" != "$DOCKER_APT_KEY_FINGERPRINT" ]; then echo "Docker apt key: expected exactly ${DOCKER_APT_KEY_FINGERPRINT}, got '${primaries}'" >&2; exit 1; fi; \
    # apt-key-check:end
    chmod a+r /etc/apt/keyrings/docker.asc; \
    codename="$(. /etc/os-release && echo "$VERSION_CODENAME")"; \
    echo "deb [arch=${arch} signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/debian ${codename} stable" > /etc/apt/sources.list.d/docker.list; \
    apt-get update; \
    apt-get install -y --no-install-recommends \
      "docker-ce-cli=${DOCKER_CE_CLI_VERSION}" "docker-compose-plugin=${DOCKER_COMPOSE_PLUGIN_VERSION}"; \
    case "$arch" in \
      amd64) oras_sha="$ORAS_SHA256_AMD64"; cosign_sha="$COSIGN_SHA256_AMD64" ;; \
      arm64) oras_sha="$ORAS_SHA256_ARM64"; cosign_sha="$COSIGN_SHA256_ARM64" ;; \
      *) echo "unsupported architecture: $arch" >&2; exit 1 ;; \
    esac; \
    # --- ORAS CLI (pulls catalog app bundles from GHCR), checksum-verified ---
    curl -fsSL -o /tmp/oras.tar.gz \
      "https://github.com/oras-project/oras/releases/download/v${ORAS_VERSION}/oras_${ORAS_VERSION}_linux_${arch}.tar.gz"; \
    echo "${oras_sha}  /tmp/oras.tar.gz" | sha256sum -c -; \
    tar -xzf /tmp/oras.tar.gz -C /usr/local/bin oras; \
    rm -f /tmp/oras.tar.gz; \
    # --- cosign (bundle signature verification), checksum-verified ---
    curl -fsSL -o /usr/local/bin/cosign \
      "https://github.com/sigstore/cosign/releases/download/v${COSIGN_VERSION}/cosign-linux-${arch}"; \
    echo "${cosign_sha}  /usr/local/bin/cosign" | sha256sum -c -; \
    chmod 0755 /usr/local/bin/cosign; \
    # gnupg was only needed to fetch the apt key; curl stays for operator debugging.
    apt-get purge -y --auto-remove gnupg; \
    rm -rf /var/lib/apt/lists/*; \
    oras version; cosign version; docker --version; docker compose version

# The production dependency closure, then only the sources the server runs.
COPY --from=deps /app/node_modules ./node_modules
COPY package.json ./
COPY packages/shared packages/shared
COPY packages/server packages/server

ENV NODE_ENV=production \
    PORT=3001 \
    HOLA_DATA_DIR=/data

# Persistent state: deployments, releases, sqlite, logs, generated Traefik config.
VOLUME ["/data"]
EXPOSE 3001

# The server runs TypeScript directly under Bun.
WORKDIR /app/packages/server

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD bun -e "fetch('http://localhost:3001/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["bun", "run", "start"]
