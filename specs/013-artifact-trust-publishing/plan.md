# Implementation Plan: Signed Artifacts, Reproducible Releases and Trusted Catalog Publishing

**Branch**: `013-artifact-trust-publishing` | **Date**: 2026-12-15 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `/specs/013-artifact-trust-publishing/spec.md`. It is stacked on `011-launch-baseline-qualification` (`8cdfa7e`). A companion change lands in `try-hola/apps` (branch `013-artifact-trust-publishing`, off apps `main` `8e8a129`).

## Summary

1. **Sign and inventory the release.** `cli-release.yml` is rebuilt as a sequence of stages:
   1. Build the images and push them by digest only.
   2. Scan them with Trivy, honouring an exception file.
   3. Refuse to overwrite an existing version.
   4. Tag the images (an rc never moves `:latest`) and sign them keylessly, with SBOM and provenance attestations.
   5. Build the binaries, the Compose archive (pinned to the image digests) and an SPDX SBOM.
   6. Write `SHA256SUMS`, sign it with `cosign sign-blob --bundle`, and attest every file.
   7. Upload once, without `--clobber`.

   Every job gets least-privilege permissions.
2. **Verify before installing or extracting.**
   - The CLI gets `lib/release-verify.ts`, which uses `@sigstore/verify` against an embedded trusted-root snapshot.
   - It gates self-update, and the `bootstrap`/`update` archive. For the archive, the host-side fetch checks the sha256 before running `tar`.
   - Policy is `required`. A `failed` verdict can never be overridden. `--allow-unverified` applies per invocation only.
   - `cli-install.sh` always verifies the checksum and verifies the signature when cosign is present. It builds from source only when given an explicit flag.
3. **Make official bundle trust explicit and visible.**
   - The server resolves a trust root per source:
     - `official`: the built-in `try-hola/apps` workflow identity. Stable versions match the `main` identity exactly; rc versions match an anchored pull-request pattern.
     - `operator`: the trust root configured in the environment.
     - `none`.
   - cosign is added to a reduced, multi-stage server image.
   - The verdict travels with its provenance (trust source, fingerprint, policy, `fromCache`): bundle pull → version detail → draft → finalized manifest → release record.
   - The deployment list and detail API, a dashboard badge, and `hola deployments` / `hola show` render it, with `trustChanged`.
4. **Harden publishing in try-hola/apps.**
   - SHA-pinned actions and a workflow default of `permissions: {}`.
   - The dispatch-input injection is fixed, and fork pull requests can never publish.
   - `push-oci-package.sh` is immutable: a different digest is refused, an identical digest is a no-op, and the digest is printed.
   - Bundles are signed keylessly and carry provenance attestations.
   - Renovate becomes notify-only.
5. **Scanning, documentation and evidence.**
   - New `image-scan.yml`, run on a schedule and on Dockerfile pull requests.
   - New image section in `docs/DEPENDENCY_AUDIT.md`.
   - New `docs/release/ARTIFACT_TRUST.md`; small updates to `OPERATIONS.md` and `CLAUDE.md`.
   - Two governance controls: `actions-pinned` and `default-token-read-only`.
   - A read-only `artifacts check` that writes `docs/release/artifact-trust.json` (anonymous GHCR access and signature presence).
   - Ledger entries 05, 29 and 38 get evidence and blockers.

## Technical Context

**Language/Version**: TypeScript on Bun 1.3.14; POSIX sh (`cli-install.sh`) and Bash (`bin/`, apps scripts); GitHub Actions YAML

**Primary Dependencies**:
- New in `packages/cli`: `@sigstore/verify`, `@sigstore/bundle`, `@sigstore/protobuf-specs`. None makes network calls, and `bun audit` must stay at 0.
- CI: `sigstore/cosign-installer` (cosign v3.1.6), `actions/attest-build-provenance`, `anchore/sbom-action`, `aquasecurity/trivy-action`. All are SHA-pinned (research R10).
- Server image: cosign v3.1.6 and oras 1.3.6 (was 1.2.3; see research R4), both checksum-verified.

**Storage**: Existing files only.
- Server: the release `metadata.json` gains `signature`; `.signature-verdict.json` is unchanged.
- Committed: `packages/cli/src/lib/trust/sigstore-trusted-root.json`, test fixtures, `docs/release/artifact-trust.json`.

**Testing**:
- `bun:test` for server, cli and release; vitest for web; bash selftests for `bin/` and the new apps `bin/push-oci-package.selftest.sh`.
- All hermetic and fixture-based. The positive fixture is the real cosign v3.1.6 bundle.

**Target Platform**: Linux server image (amd64/arm64); CLI binaries for linux and darwin on x64 and arm64; GitHub-hosted runners.

**Project Type**: Monorepo (server, web, cli, shared, sdk, compose, release) plus CI, and a second repository for the catalog.

**Performance Goals**:
- CLI verification adds under 1 s (offline, in-process).
- The server runs one `cosign verify` per non-cached pull — the same cost as F05 with trust configured.

**Constraints**:
- No tag, publish, release or settings change.
- The default gate stays hermetic.
- Edits to shared hot files stay minimal:
  - `deployment.ts`: about four small call sites.
  - `CLAUDE.md`: one F05 sentence, one new bullet, and the plan pointer.
  - Ledger: tasks 05, 29 and 38 only.
- `ci-bun.yml` changes by its `permissions:` block only.

**Scale/Scope**: 4 binaries, 2 images and 1 archive per release; 22 apps (24 refs) in the catalog; 9 hola workflows and 3 apps workflows.

## Constitution Check

| Principle | Applies? | Assessment |
|---|---|---|
| I. Traefik default ingress | No | No routing change. The Compose archive's images become digest-pinned, which strengthens "pinned images". ✅ |
| II. Remote catalog as single source of truth | Yes | Official trust is scoped to the remote catalog's namespace. Nothing is vendored. An unreachable registry gives `unverifiable`, never a fake verdict. ✅ |
| III. Async deploy lifecycle | Yes | Verification stays in the bundle pull at draft creation, exactly as in F05. Nothing new runs at create time; the verdict is only *recorded* when the release is built. ✅ |
| IV. Real/Mock pairs | Yes | No new service. `MockBundleService.ensurePulled` returns `signature` from an injectable stub. The CLI verifier takes `fetch` and its trust material as injected inputs. ✅ |
| V. Generic primitives | Yes | Trust is decided per source and namespace, never per app. ✅ |
| VI. Auth | No | — |
| VII. Quality gates | Yes | Full gate, selftests and `bun audit` all run. The PR targets the stacked base `011-launch-baseline-qualification`, per the parallel-run brief. ✅ |

Post-design re-check: no violations. One complexity note: the CLI gains three dependencies. Research R5 justifies them — every rejected alternative needs cosign or gh on the user's machine, or a network call on each verification.

## Project Structure

### Documentation (this feature)

```text
specs/013-artifact-trust-publishing/
├── spec.md  plan.md  research.md  data-model.md  quickstart.md
├── contracts/ (cli-release-verification.md, api-deployment-signature.md, publish-script.md)
├── checklists/requirements.md
├── evidence/ (runtime-closure.md, compiled-verify.md, ghcr-anonymous.md)
└── tasks.md
```

### Source Code

```text
try-hola/hola
├── .github/workflows/cli-release.yml          # rebuilt (R8)
├── .github/workflows/image-scan.yml           # new (#552)
├── .github/workflows/{ci-bun,audit,ci-local}.yml  # add permissions blocks only
├── .github/trivy-exceptions.yaml              # new, reviewed exception file (empty)
├── .dockerignore                              # new/updated (R11)
├── cli-install.sh                             # checksum/signature verification, no auto from-source
├── install.sh                                 # trust statement only (FR-010)
├── packages/server/Dockerfile                 # multi-stage, cosign + oras checksum-verified
├── packages/server/src/config/catalog.ts      # identityRegexp; official trust constants
├── packages/server/src/services/core/bundle-signature.ts   # resolveBundleTrust, regexp flag, record shape
├── packages/server/src/services/core/bundles.ts            # per-source trust, BundleInfo.signature, fromCache
├── packages/server/src/services/core/signature-surface.ts  # new: projection + trustChanged
├── packages/server/src/services/core/catalog.ts            # bundleSignature on version detail; source signatureTrust
├── packages/server/src/services/core/draft.ts              # carry bundleSignature (2 lines)
├── packages/server/src/services/core/deployment.ts         # release.signature; attach on read (small)
├── packages/shared/src/index.ts                            # types
├── packages/web/src/components/ui/SignatureBadge.tsx       # new
├── packages/web/src/pages/{DeploymentDetail,Settings}.tsx  # render
├── packages/cli/src/lib/release-verify.ts                  # new
├── packages/cli/src/lib/trust/sigstore-trusted-root.json   # new snapshot
├── packages/cli/src/lib/bundle-fetch.ts                    # expected sha256, exit 44/45
├── packages/cli/src/commands/update/{self-update,update}.ts, bootstrap/bootstrap.ts
├── packages/cli/src/commands/deployments/{deployments,show}.ts  # column + new show
├── packages/cli/scripts/verify-compiled.sh                 # evidence script
├── packages/compose/{docker-compose.yml,scripts/_common.sh}  # IMAGES digest pinning
├── packages/release/src/governance/controls.ts             # 2 controls
├── packages/release/src/artifacts/{check,cli}.ts           # new read-only probe
├── bin/vm-qualify (+selftest)                              # pass --allow-unverified for the legacy 0.10.0 baseline only
└── docs/release/ARTIFACT_TRUST.md, docs/DEPENDENCY_AUDIT.md, docs/OPERATIONS.md, CLAUDE.md, docs/release/{ledger.json,LEDGER.md,artifact-trust.json}

try-hola/apps
├── .github/workflows/{build-and-publish,version-bump,craft-apps-image}.yml
├── bin/push-oci-package.sh (+ push-oci-package.selftest.sh)
├── renovate.json
└── docs/publishing-trust.md, README.md (pointer)
```

**Structure Decision**: Changes go into the existing packages. New code is limited to two small modules (`signature-surface.ts`, `release-verify.ts`) and one tool directory (`packages/release/src/artifacts`). Shared hot files are touched only at narrow call sites.

## Interfaces with siblings

**Provided:**
- `BundleSignatureRecord` and `DeploymentSignature` in `@hola/shared`, for spec 012's UI next to grants.
- The release order in research R12, for spec 015's `minHolaVersion` notes.

**Needed:**
- Spec 012: confirm the verdict needs no redaction for non-admin users.
- Spec 014: keep `Release.signature` when it changes release ids or drafts.
- Spec 014: keep the `bundleSignature` passthrough when changing `draft.ts` (two lines, beside `channel`).

## Complexity Tracking

| Violation | Why Needed | Simpler Alternative Rejected Because |
|---|---|---|
| 3 new CLI dependencies (`@sigstore/*`) | Offline, in-process keyless verification on user machines | The alternatives need cosign or gh installed, or a TUF fetch on every verification, which restricted networks block |
| Built-in trust root for the official source (reverses F05's "no default") | Without it, official and custom catalogs are indistinguishable, and `required` cannot work out of the box | An operator-configured identity lets a typo or an omission silently mean "no verification" |
