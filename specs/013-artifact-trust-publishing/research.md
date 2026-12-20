# Research: Signed Artifacts, Reproducible Releases and Trusted Catalog Publishing

All decisions below were taken for this unattended run, under the user's confirmation of the prompt. Each lists the decision, the rationale and the rejected alternatives. Measurements were taken read-only on 2026-12-15.

## R1 — Signing mechanism: keyless Sigstore through GitHub Actions OIDC

- **Decision**: `cosign` v3.1.6 (installed with `sigstore/cosign-installer`) signs everything keylessly. The certificate is issued by Fulcio, the entry is logged in Rekor, and the issuer is `https://token.actions.githubusercontent.com`. Release files also get GitHub artifact attestations (`actions/attest-build-provenance`, SLSA provenance stored in GitHub's attestation store). Images get BuildKit SBOM and provenance attestations.
- **Rationale**: hola#527 rec. 1. There is no key custody, and the trust root fits in one sentence: "built by that workflow at that ref".
- **Rejected**: a long-lived cosign key (nobody rotates it, and a compromise is silent); GPG-signed checksums (same custody problem, and no transparency log).

## R2 — Trust identities

| Artifact | Identity (`--certificate-identity` / SAN) | Match |
|---|---|---|
| Release checksum list, server/web image digests | `https://github.com/try-hola/hola/.github/workflows/cli-release.yml@refs/tags/cli-v<version>` | exact, per version |
| Official bundle, stable version | `https://github.com/try-hola/apps/.github/workflows/build-and-publish.yml@refs/heads/main` | exact |
| Official bundle, pre-release version | `^https://github\.com/try-hola/apps/\.github/workflows/build-and-publish\.yml@refs/(heads/main\|pull/[1-9][0-9]*/merge)$` | anchored regexp, only when the version has a semver pre-release part |

The issuer is always `https://token.actions.githubusercontent.com`, exact.

- **Rationale**: hola#527 owner comment, option 3. Stable stays exact. Pre-release accepts the `main` identity (needed by the backfill in R12) or a same-repository pull-request merge ref. Fork pull requests never reach a signing step (R9). The pattern is anchored at both ends, and the repository, workflow path and ref grammar are fixed, so a fork's workflow of the same name (`github.com/<fork>/apps/...`) cannot match.
- **Rejected**: option 1 (sign only on `main`) makes every rc incompatible with `required`. Option 2 (one regexp for both stable and rc) widens stable trust to pull-request builds.

## R3 — Per-source trust on the server

- **Decision**: `resolveBundleTrust({ source, ociRef, version, envTrust, official })` returns one of three trust roots:
  - `official`: the caller passed `source === 'hola'` EXPLICITLY, the repository is under `ghcr.io/try-hola/`, AND `SignatureSettings.official` is present (populated by `resolveSignatureSettings` from the constants in `config/official-trust.ts`). The built-in root from R2 applies, and it wins over operator env trust for these bundles.
  - `operator`: any other case where `HOLA_SIGNATURE_TRUST_*` is configured. This includes custom sources, install-by-ref (`(ref)`), and a call that passes no source at all. The existing F05 env trust applies.
  - `none`: the result is `unverifiable` with the existing reason "no signing trust root is configured", plus the source.
- **Why `official` needs an explicit source and an injected setting**: The F05 suite calls `ensurePulled` and `verifySignature` without a `source`, against `ghcr.io/try-hola/app:1.0`, and expects (a) env trust to apply and (b) "no signing trust root is configured" when the env is empty. Gating `official` this way leaves every one of those assertions untouched. Production always passes the source (T027), and `resolveSignatureSettings` always injects `official`.
- **Rationale**: Official trust differs explicitly from custom trust (acceptance). Requiring the namespace too means an operator who repoints `HOLA_CATALOG_URL` at another catalog does not get an "official" label on it. For official bundles the official root wins over env trust, because the operator's identity is not the publisher of the official catalog. This is a behaviour change on the official source only. It is documented, and harmless today because nothing is signed.
- **Rejected**:
  - applying operator trust to official bundles (an operator's key would "verify" bundles it never signed);
  - applying the official root to every source (it would claim official provenance for third-party catalogs);
  - inferring `official` from an absent source (it would break the existing F05 assertions).

## R4 — Server verifier

- **Decision**: Keep F05's `cosign verify` path. Extend `SignatureTrust` with `identityRegexp`, which `buildCosignVerifyCommand` emits as `--certificate-identity-regexp`. Install cosign v3.1.6 in the server image from GitHub releases and check it against the sha256 values from `cosign_checksums.txt`, which this session verified offline against its Sigstore bundle:
  - `318a99ade4156a0c4113aa983b46c0a0830fa7896a096c63121ee47b610a94c6` — linux-amd64
  - `bbb2ebc765f483cf9fac42da8763dddc2b55b350ee12ea0c44a520a6d6d52334` — linux-arm64
- Check ORAS 1.3.6 tarballs the same way (values from the release's `oras_1.3.6_checksums.txt`; the amd64 tarball was re-hashed and matched). Moved from 1.2.3, whose binary was built with Go 1.24.2 and failed the image-scan gate on CVE-2025-68121 (crypto/tls); 1.3.6 is built with Go 1.26.9. `oras pull --include-subject`, `--registry-config` and `oras resolve` behave the same (resolve returned the same digest for a real catalog ref under both versions):
  - `66fb0ad7206f3f6fa77ed5b552049d364ccf4b50b1684554f731f76302b52ca0` — amd64
  - `b84269e78dfc2d5329a4aab373da3200de95e6c138338cf6c66c10c0a3f248c1` — arm64
- **Rationale**: Reuse, not recreate (brief). Same cosign version for signing and verification.
- **Offline**: keyless `cosign verify` fetches the TUF trusted root. When it cannot, the output matches `REGISTRY_TROUBLE` or is unclassified, so the verdict is `unverifiable` (refused under `required`, reported under `optional`). This is the existing honest behaviour, and it is documented.

## R5 — CLI verifier: in-process Sigstore against a committed trusted root

- **Decision**: Add `@sigstore/verify`, `@sigstore/bundle` and `@sigstore/protobuf-specs` to `packages/cli`. Commit a snapshot of the Sigstore public-good `trusted_root.json` (from `sigstore/root-signing` `targets/trusted_root.json`) as `packages/cli/src/lib/trust/sigstore-trusted-root.json` and import it as JSON, so `bun build --compile` embeds it. Override it with `HOLA_SIGSTORE_TRUSTED_ROOT=<path>`, for air-gapped hosts or a rotation that predates the next CLI. The verification policy is `{ subjectAlternativeName: <exact identity>, extensions: { issuer } }`.
- **Spike evidence (2026-12-15)**, from the scratch directory, not committed. `cosign v3.1.6` `cosign_checksums.txt` + `.sigstore.json` (bundle v0.3), with the committed-style trusted root and no network:
  - correct identity (`keyless@projectsigstore.iam.gserviceaccount.com`, issuer `https://accounts.google.com`) → VERIFIED;
  - one appended byte → `SIGNATURE_ERROR`;
  - wrong SAN → `UNTRUSTED_SIGNER_ERROR`;
  - wrong issuer → `UNTRUSTED_SIGNER_ERROR`.

  The same results held in a `bun build --compile` binary (95 MB, spike only). The high-level `sigstore.verify` failed only because `tuf-repo-cdn.sigstore.dev` is blocked here, which is why the TUF client is not used.
- **Rationale**: Users have no cosign. These three packages have no network dependency (unlike `sigstore`, which pulls `make-fetch-happen`/`tuf-js`). Verification is offline because the bundle carries the Rekor inclusion proof and the trusted root carries the Rekor and Fulcio keys.
- **Rotation**: When the snapshot does not cover a new Fulcio CA, verification fails with a certificate-chain error, which maps to `unverifiable`, never `failed`. Recovery is to install a newer CLI with `cli-install.sh` (which verifies), or to point `HOLA_SIGSTORE_TRUSTED_ROOT` at a current root. The snapshot is refreshed in the release checklist (`docs/release/ARTIFACT_TRUST.md`).
- **Error mapping**:
  - `SIGNATURE_ERROR`, `UNTRUSTED_SIGNER_ERROR`, and a checksum mismatch → `failed`;
  - a certificate-chain or tlog error caused by trust material (`CERTIFICATE_ERROR`, `TLOG_*`, `TIMESTAMP_ERROR`), or a missing or unparsable bundle with the checksum list present → `unverifiable`;
  - a checksum list absent from the release → `unsigned`.

  Rationale: a malformed or absent signature over a list that exists cannot prove anything, but it is not proof of tampering either.
- **Rejected**: shelling out to cosign (not installed on user machines); `gh attestation verify` (needs gh and auth); the full `sigstore` package with TUF (network on every verification, blocked in restricted networks).

## R6 — What is signed for a release

- **Decision**: `dist/SHA256SUMS` lists every release file: 4 binaries, the Compose archive, `hola-<v>.spdx.json`, and the image scan reports. `cosign sign-blob --yes --bundle SHA256SUMS.sigstore.json SHA256SUMS` signs it, keyless. `actions/attest-build-provenance` attests every file listed in `SHA256SUMS`. Images are signed by digest (`cosign sign --yes ghcr.io/try-hola/server@sha256:…`) and carry `sbom: true` and `provenance: mode=max`.
- **Rationale**: One signature binds every asset. The format is `sha256sum`-compatible, so `cli-install.sh` verifies with stock tools.

## R7 — Compose archive binds images by digest

- **Decision**: The release writes `packages/compose/IMAGES` into the archive (`HOLA_SERVER_IMAGE=ghcr.io/try-hola/server:<v>@sha256:…`, `HOLA_WEB_IMAGE=…`).
  - `_common.sh` exports these when the file exists and `HOLA_BUILD` is not set.
  - `docker-compose.yml` uses `image: ${HOLA_SERVER_IMAGE:-ghcr.io/try-hola/server:${HOLA_VERSION:-latest}}` (Compose v2 supports nested defaults).

  A source checkout has no `IMAGES` file and behaves exactly as today.
- **Rationale**: The archive is covered by the signed `SHA256SUMS`, and a digest is a content address, so the host pulls exactly the signed images with no verifier installed.

## R8 — Release pipeline order and immutability

1. **`images`**: For each image, run build-push-action with `outputs: type=image,name=ghcr.io/try-hola/<img>,push-by-digest=true,name-canonical=true,push=true`, `sbom: true` and `provenance: mode=max`. This captures the digest.
2. **`scan`**: Run Trivy on `<img>@<digest>` with severity CRITICAL, `ignore-unfixed: true` and `exit-code: 1`. Exceptions come only from `.github/trivy-exceptions.yaml` (a reviewed file; `trivyignores`). A second pass records every severity as a JSON report for the release.
3. **`publish-images`**:
   - Refuse when `ghcr.io/try-hola/<img>:<version>` already resolves (`docker buildx imagetools inspect`). Re-pushing is never allowed, because builds are not bit-reproducible.
   - Run `imagetools create -t :<version>`, plus `:latest` when the version has no `-`.
   - Run `cosign sign --yes <img>@<digest>`.
4. **`assets`** (read-only token, no `id-token`): compile the binaries, build the archive with the `IMAGES` file and the SBOMs (`anchore/sbom-action`, SPDX JSON), and hand them on as a run artifact. This job runs `bun install` and third-party build steps, so it must not be able to mint the release identity (review finding, spec 013).
5. **`release`** (the only job holding the release's OIDC identity and `contents: write`; it installs and runs no project code):
   - Refuse when the GitHub release already exists with any asset (fail closed when the API cannot say).
   - Download the `assets` artifact.
   - Write `SHA256SUMS`, then `sign-blob`, then attest.
   - Create the release (`--prerelease` for `-` versions) and upload once, without `--clobber`.
   - The release notes name the commit SHA and the image digests.

- **Permissions**:
  - workflow: `contents: read`;
  - `images`: `packages: write`, `id-token: write`, `attestations: write`;
  - `scan`: `packages: read`;
  - `publish-images`: `packages: write`, `id-token: write`;
  - `assets`: `contents: read`;
  - `release`: `contents: write`, `id-token: write`, `attestations: write`.
- A `concurrency: cli-release-${{ github.ref }}` group with `cancel-in-progress: false` prevents two runs of the same tag from racing.
- A stable tag must point at a commit contained in `origin/main` (`git merge-base --is-ancestor`); otherwise the workflow fails. A pre-release tag may be on a `release/*` branch.

## R9 — try-hola/apps publishing

- **Permissions**: workflow `permissions: {}`. Grants per job:
  - `detect-changes`: `contents: read`;
  - `build-and-publish`: `contents: read`, `packages: write`, `id-token: write`, `attestations: write`;
  - `build-catalog`: `contents: write`, `packages: read`;
  - validation jobs: `contents: read`.
- **Publish guard**: `github.event_name != 'pull_request' || (github.event.pull_request.head.repo.full_name == github.repository && github.event.pull_request.head.repo.fork == false)`.
- **`workflow_dispatch` input**: passed via `env:`, validated with `^[a-z0-9][a-z0-9-]{0,62}$`, and required to be an existing `src/<name>` directory.
- **`push-oci-package.sh`**:
  1. Push the layers into a local OCI layout: `oras push --oci-layout "$LAYOUT:$VERSION" …`, with `created` pinned as today.
  2. Read the local digest: `oras resolve --oci-layout "$LAYOUT:$VERSION"`.
  3. Read the remote digest: `oras resolve "$REF:$VERSION"`. A failure is treated as not existing only when stderr says not found. Any other failure is fatal, so a registry outage is never treated as "absent".
  4. Act on the comparison:
     - different digest → exit 3, `IMMUTABLE_VERSION`, naming both digests;
     - same digest → skip the push;
     - absent → `oras cp --from-oci-layout "$LAYOUT:$VERSION" "$REF:$VERSION"`.
  5. `:latest` handling is unchanged: never moved for a pre-release.
  6. Print `DIGEST=<digest>` (and write it to `$GITHUB_OUTPUT` when set).
- **Signing step** (runs only after a successful publish or no-op): `cosign sign --yes ghcr.io/try-hola/<pkg>@<digest>`, then `actions/attest-build-provenance` with `subject-name`/`subject-digest` and `push-to-registry: true`.
- **Script selftest**: `bin/push-oci-package.selftest.sh`, with a stub `oras` on `PATH`, covers absent, same, different, pre-release and registry-error cases. Run it from a new `scripts-selftest` job on PRs touching `bin/**`.
- **Catalog regeneration**: `build-catalog` keeps its automatic regeneration and validation. Under branch protection, the bot's direct push needs a ruleset bypass for `github-actions[bot]`. That is a maintainer settings action, documented and recorded as a blocker, never changed here.
- **Renovate**: `"dependencyDashboardApproval": true` (notify-only: dashboard entries, PRs only on approval), plus `helpers:pinGitHubActionDigests`.

## R10 — Action SHAs (resolved with `git ls-remote`, peeled to commits, 2026-12-15)

| Action | Version | Commit |
|---|---|---|
| actions/checkout | v7.0.1 | `3d3c42e5aac5ba805825da76410c181273ba90b1` |
| actions/setup-node | v7.2.0 | `8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce` |
| actions/upload-artifact | v7.0.2 | `cf430e030ddbb5b0abf93d22962f4752f3646cd9` |
| actions/attest-build-provenance | v4.2.2 | `4d101475d8b20a2381f78447822ac1eab6504dd8` |
| docker/login-action | v4.8.0 | `8aa5831fb8d48d8f76594c7ddde61ae58019f550` |
| docker/setup-buildx-action | v4.4.1 | `f87e5991a6d7451dcb8d9637bfbc97413f497069` |
| docker/build-push-action | v7.4.0 | `c3c9e263c25d99ce0380d002d59b67737d91b0dc` |
| docker/setup-qemu-action | v4 (already pinned in hola) | `99012661954931238ded8c8b007157a8430204e1` |
| oras-project/setup-oras | v2.0.4 | `ac735097e22fe643015b0d19645f7c9a69942128` |
| peter-evans/create-pull-request | v8.1.4 | `197560e40247a4a511e4a792e6dbcfbcabd37b03` |
| sigstore/cosign-installer | v4.1.4 | `881c63bd87e38389154debd8331404ce7ca8a3ab` |
| anchore/sbom-action | v0.24.4 | `dfcb83b97731532d72be422cbc51ee64adb6fd56` |
| aquasecurity/trivy-action | v0.36.0 | `ed142fd0673e97e23eac54620cfb913e5ce36c25` |

## R11 — Reduced server image

- **Decision**: Multi-stage build.
  - `deps` stage: `oven/bun:1.3.14` (pinned, matching `.bun-version`). Copy only the root `package.json` and `bun.lock` plus every workspace `package.json` (bun needs the whole workspace graph for a frozen lockfile), then run `bun install --frozen-lockfile --production --filter @hola/server`. That command must be validated locally. If `--filter` does not scope the production install, fall back to `--production` for the whole workspace, which still drops devDependencies.
  - `runtime` stage: `oven/bun:1.3.14-slim` plus the apt layer, the cosign and oras layers, the `node_modules` from `deps`, and only `packages/server`, `packages/shared` and `packages/sdk` (if the server imports it). Tests and `__tests__` are excluded.
  - `.dockerignore` excludes `packages/web`, `packages/cli`, `packages/compose`, `**/__tests__`, `**/*.test.ts`, `**/*.it.ts`, `specs`, `docs`, `bin`, `logs`, `node_modules` and `.git`.
- **Validation here (no daemon)**: Reproduce the runtime tree in a temp dir (copy the same paths, run the same install command), then run `bun run start` with a temp `HOLA_DATA_DIR` and poll `/healthz`. Also check that no devDependency name appears under `node_modules`. The real `docker build` + `HEALTHCHECK` + VM pass is a blocker.
- **Rejected**: compiling the server into a single binary (a runtime behaviour change with its own risk, and out of scope).

## R12 — Release order (first signed catalog and compatible server)

1. Merge the apps PR. New publishes from then on are signed.
2. A maintainer runs `workflow_dispatch` once per package currently in `catalog.json` (or once with an empty package to select all). Each run is an identical-bytes no-op that signs the existing digest with the `main` identity. This backfill covers the current stable entries and rc entries alike (R2 accepts `main` for pre-releases).
3. Cut the first hola release containing this change. It carries cosign, the official trust root and the verdict surface, and it is itself signed.
4. From the first signed CLI on, every forward path verifies. The upgrade from `cli-v0.10.0` runs the old, unverifying self-update once. The documented safe path is to reinstall with `cli-install.sh`.

A server shipped before step 2 shows official bundles as `unsigned`. That is honest, not a failure under the default `optional`. *Clarified 2026-12-20:* step 2 is observed (32 of 36 references signed), and the official source's default is now `required` when `HOLA_SIGNATURE_POLICY` is unset, so an unsigned official version is refused unless the operator sets `optional`.

## R13 — Governance and evidence extensions (task 38 contribution)

- **New controls** in `packages/release/src/governance/controls.ts`:
  - `actions-pinned`: list `.github/workflows` via the contents API, fetch each file, and parse `uses:` lines. Local `./` refs and `docker://…@sha256` are allowed. Anything else must end in `@<40 hex>`. Outcome: `present` when all are pinned, `absent` with the unpinned list, `unverifiable` on an HTTP error.
  - `default-token-read-only`: `GET repos/{r}/actions/permissions/workflow`, with `default_workflow_permissions == "read"`. A 403/404 is `unverifiable`.
- **New read-only tool** `packages/release/src/artifacts/` (`bun run --cwd packages/release artifacts check`): for each `catalog.json` ref plus `ghcr.io/try-hola/{server,web}:latest`, it requests an anonymous token, sends `HEAD` to the manifest (recording status and digest), then sends `HEAD` to the `sha256-<hex>.sig` tag and queries the referrers API for signatures. It writes `docs/release/artifact-trust.json`. The network is injected, and unit tests use stubs.
- **Rationale**: The brief says to extend spec 011's tool, not duplicate it. GHCR access is an explicit prompt item.

## R14 — Verdict surface

- `BundleInfo.signature?: BundleSignatureRecord`.
- `GetCatalogAppVersionDetailResponse.bundleSignature?`, then `Draft.bundleSignature?`, then the finalized manifest `bundleSignature` (beside `channel`), then `Release.signature?` (built in `buildReleaseFromDraft`).
- On read, `getDeployment` and `listDeployments` attach `signature: DeploymentSignature` from the active release (`currentReleaseId`), together with `trustChanged`, computed by `signature-surface.ts` against the current trust fingerprint for the deployment's source.
- A record with no signature reads as `{ status: 'not-recorded' }`.
- Policy `none` records `{ status: 'unverifiable', reason: 'not attempted: HOLA_SIGNATURE_POLICY=none', policy: 'none' }`. That is honest ("we do not know"), not a fourth verdict.
- **Rejected**: stamping the verdict onto the deployment record in `promoteRelease`. That is a more invasive edit in a shared hot file, and reading from the release keeps rollback correct for free.

## R15 — Spec 012 interaction

The verdict carries no secret (digest, identity strings, reasons from cosign output truncated to 300 characters, as today). It is readable by anyone who can read the deployment detail. If 012 changes non-admin redaction, the verdict needs none. That is recorded as an interface assumption in the spec's Dependencies.
