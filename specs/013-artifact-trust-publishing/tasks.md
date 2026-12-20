# Tasks: Signed Artifacts, Reproducible Releases and Trusted Catalog Publishing

**Input**: Design documents from `/specs/013-artifact-trust-publishing/` (`plan.md`, `spec.md`, `research.md`, `data-model.md`, `contracts/`, `quickstart.md`)

**Tests**: Required. Every behaviour change ships with a hermetic test, and no existing assertion may be weakened.

## Format: `[ID] [P?] [Story] Description`

- `[P]` means the task can run in parallel: it touches different files and has no dependency on another open task.
- Paths are relative to `try-hola/hola` (`/home/user/hola-wt/013`) unless they are prefixed `apps:` (`/home/user/apps-wt/013`).

---

## Phase 1: Setup

- [x] T001 Add `@sigstore/verify`, `@sigstore/bundle` and `@sigstore/protobuf-specs` to `packages/cli/package.json` dependencies, at the current latest compatible versions. Run `bun install` and commit the `bun.lock` change. `bun audit` must stay at 0, and the result is recorded in the PR.
- [x] T002 [P] Commit the Sigstore public-good trusted root snapshot as `packages/cli/src/lib/trust/sigstore-trusted-root.json`. Source: `https://raw.githubusercontent.com/sigstore/root-signing/main/targets/trusted_root.json`. Record the fetch date and its sha256 in a header comment in `packages/cli/src/lib/trust/README.md`.
- [x] T003 [P] Commit the test fixtures under `packages/cli/src/__tests__/fixtures/sigstore/`: cosign v3.1.6 `cosign_checksums.txt` and `cosign_checksums.txt.sigstore.json` (real, keyless; SAN `keyless@projectsigstore.iam.gserviceaccount.com`, issuer `https://accounts.google.com`). Add a README that says where they came from.

## Phase 2: Foundational (blocks US1, US2)

- [x] T004 Add the shared types to `packages/shared/src/index.ts` (data-model §2–4):
  - `TrustSource`, `BundleSignatureRecord` and `DeploymentSignature`.
  - Optional fields: `bundleSignature` on `GetCatalogAppVersionDetailResponse` and `Draft`; `signature` on `Release`, `DeploymentListItem` and `DeploymentDetail`.
  - `signatureTrust` on the catalog-source API item.

  All of these are additive.
- [x] T005 Add the release-identity and official-catalog-identity constants, exported from one module each:
  - CLI: `packages/cli/src/lib/trust/identities.ts`
  - Server: `packages/server/src/config/official-trust.ts`

  `docs/release/ARTIFACT_TRUST.md` (T049) quotes these exact strings, as listed in research R2.

---

## Phase 3: User Story 1 — Release artifacts verified before install/extract (P1) 🎯

**Goal**: Every CLI path that downloads a release artifact verifies it against the signed `SHA256SUMS` before it executes, renames or extracts anything.

**Independent test**: `packages/cli/src/__tests__/release-verify.test.ts`, `self-update.test.ts` and `bundle-fetch.test.ts`.

### Tests (write first)

- [x] T006 [P] [US1] Create `packages/cli/src/__tests__/release-verify.test.ts`, which injects the fixture trusted root and the fixture identity. Cases:
  - genuine → `verified`
  - one byte appended to the list → `failed`
  - wrong SAN → `failed`, and the message names the expected and observed identity
  - wrong issuer → `failed`
  - list missing (fetch 404) → `unsigned`
  - list present but bundle missing or garbage → `unverifiable`
  - trusted root with no Fulcio CA covering the cert (CAs stripped) → `unverifiable`, never `failed`
  - asset absent from the list → `failed`
  - asset hash mismatch → `failed`
  - malformed list line → `failed`
- [x] T007 [P] [US1] Extend `packages/cli/src/__tests__/self-update.test.ts`. Keep every existing assertion. With an injected verifier:
  - `failed` → throws `RELEASE_VERIFICATION_FAILED` and the binary file is byte-identical afterwards;
  - `unsigned` without the opt-in → throws `RELEASE_UNVERIFIED` naming `--allow-unverified`, and nothing is written;
  - `unsigned` with the opt-in → replaced, and a warning is printed;
  - `verified` → replaced.
- [x] T008 [P] [US1] Create or extend `packages/cli/src/__tests__/bundle-fetch.test.ts`:
  - with an expected sha256, the command computes the hash with `sha256sum`, falling back to `shasum -a 256` (exit 45 when neither exists), and compares it before the `tar` invocation (assert on string order);
  - a mismatch exits 44;
  - `classifyFetch(44) === 'checksum'` and `classifyFetch(45) === 'nohash'`, with messages from `fetchFailureMessage`;
  - without an expected hash the command is byte-identical to today's (regression guard).
- [x] T009 [P] [US1] Extend `packages/cli/src/__tests__/bootstrap.test.ts` and `update.test.ts`:
  - bootstrap and update call the verifier for `hola-compose-<v>.tar.gz` and pass the verified hash into the remote command;
  - `failed` aborts before any SSH fetch;
  - `unsigned` without `--allow-unverified` aborts with the named opt-in;
  - `--allow-unverified` proceeds with the warning and no hash check.

  Preserve the existing tests.

### Implementation

- [x] T010 [US1] Implement `packages/cli/src/lib/release-verify.ts` per contracts/cli-release-verification.md:
  - `loadTrustMaterial()` reads `HOLA_SIGSTORE_TRUSTED_ROOT` or falls back to the embedded JSON;
  - `verifyReleaseChecksums({ version, repoBase, fetchImpl, trust? })` returns `{ status, reason, list?: Map<string,string>, observedIdentity? }`;
  - `verifyAsset(result, name, bytes)`;
  - `expectedSha256(result, name)`;
  - error mapping per research R5.

  The module must import nothing that performs network I/O.
- [x] T011 [US1] Wire release verification into `packages/cli/src/commands/update/self-update.ts`: download → `verifyReleaseChecksums` → `verifyAsset` → write and rename. Add `allowUnverified` to `SelfUpdateArgs` and keep the existing size floor. Inject the verifier through `SelfUpdateEnv` (Real/Mock style) so the tests stay hermetic.
- [x] T012 [US1] Extend `packages/cli/src/lib/bundle-fetch.ts` so `buildFetchBundleCommand(url, dir, expectedSha256?)` emits the hash check (exits 44/45) and `FETCH_EXIT` gains `checksum` and `nohash`. Update `classifyFetch`, `FetchFailure` and `fetchFailureMessage`.
- [x] T013 [US1] Wire verification into `packages/cli/src/commands/bootstrap/bootstrap.ts` and `packages/cli/src/commands/update/update.ts`:
  - verify locally before the SSH fetch, and pass the expected hash;
  - add the `--allow-unverified` option in `packages/cli/src/index.ts` for `bootstrap` and `update`;
  - honour `--dry-run` by printing what would be verified;
  - a custom `opts.tarballUrl` (test seam) is verified against the same release list by asset name.
- [x] T014 [US1] Rewrite the verification in `cli-install.sh` per FR-009 and research A9:
  - download `SHA256SUMS`. Missing → refuse unless `HOLA_ALLOW_UNSIGNED=1`, with a loud warning;
  - verify the asset with `sha256sum` or `shasum -a 256`. Mismatch → die;
  - when `cosign` is present, run `cosign verify-blob --bundle SHA256SUMS.sigstore.json --certificate-identity <exact for tag> --certificate-oidc-issuer https://token.actions.githubusercontent.com SHA256SUMS`. A failure is fatal;
  - `HOLA_VERIFY=signature` without cosign → die;
  - print exactly what was verified;
  - the from-source build runs only with `--from-source`. A missing asset without the flag → die with instructions;
  - stay POSIX sh.
- [x] T015 [P] [US1] Add a selftest `bin/cli-install.selftest.sh`, run offline by `harness-selftest.yml` (it already runs `bin/**/*.selftest.sh`). It stubs `curl`, `uname`, `cosign` and `sha256sum` on `PATH` and covers:
  - good checksum without cosign → installs and states "integrity only";
  - bad checksum → refuses;
  - cosign verify fails → refuses;
  - `HOLA_VERIFY=signature` without cosign → refuses;
  - no `SHA256SUMS` → refuses, but proceeds with `HOLA_ALLOW_UNSIGNED=1`;
  - missing asset without `--from-source` → refuses and never calls git.
- [x] T016 [P] [US1] Add a trust statement to `install.sh` (FR-010): header text and a printed `info` line saying it builds from the git checkout of the branch and consumes no release artifact, and that `hola bootstrap` is the verified path. No behaviour change.
- [x] T017 [US1] Add `packages/cli/scripts/verify-compiled.sh` plus a tiny entry `packages/cli/scripts/verify-fixture.ts`. The script compiles the entry with `bun build --compile` into a temp dir and runs the four fixture cases. Run it once and record the output in `specs/013-artifact-trust-publishing/evidence/compiled-verify.md` (SC-002).
- [x] T018 [US1] Update `bin/vm-qualify`: the update phase's legacy baseline (`cli-v0.10.0`) bootstrap passes `--allow-unverified`, and the candidate path never does. Extend `bin/vm-qualify.selftest.sh` to assert both, then run every selftest.

---

## Phase 4: User Story 2 — Official vs custom trust; verdict visible everywhere (P1)

**Goal**: The server applies the official root only to the official source and namespace. The verdict is recorded on the release and shown in the API, the web UI and the CLI, with its trust source, cache provenance and `trustChanged`.

**Independent test**: the server `signature-trust-sources.test.ts` and `signature-surface.test.ts`, web `DeploymentDetail.signature.test.tsx`, and CLI `show.test.ts` / `deployments-list.test.ts`.

### Tests (write first)

- [x] T019 [P] [US2] Create `packages/server/src/__tests__/bundles/signature-trust-sources.test.ts`, using the existing stubRunner pattern. Cases:
  - official stable (`source: 'hola'`, `ghcr.io/try-hola/x:1.0.0`): the cosign command carries the exact main identity and the issuer, with no regexp; result `verified`, `trustSource: 'official'`.
  - official pre-release (`1.1.0-rc.1`): the command carries `--certificate-identity-regexp` with the anchored pattern.
  - stable never gets the regexp.
  - custom source with no env trust → `unverifiable`, `trustSource: 'none'`, and cosign is never invoked.
  - custom source with env trust → `trustSource: 'operator'`, and the command carries the env identity, not the official one.
  - by-ref `(ref)` → never official.
  - `hola` source with a non-try-hola namespace → not official.
  - undefined source → never official (preserves the F05 tests).
  - cache hit → `fromCache: true` on `BundleInfo.signature`.
  - policy `none` → `{status: 'unverifiable', policy: 'none'}`, and cosign is never invoked.
  - an unanchored `identityRegexp` in env config → `configError`.

  All existing tests in `signature-verification.test.ts` stay unmodified and green.
- [x] T020 [P] [US2] Create `packages/server/src/__tests__/deployments/signature-surface.test.ts`, testing pure `signature-surface.ts`:
  - no record → `{status:'not-recorded'}`;
  - recorded official plus an unchanged fingerprint → `trustChanged: false`;
  - changed fingerprint → `true`;
  - recorded `none` while operator trust is now configured → `true`;
  - `trustFingerprint` is never in the output.
- [x] T021 [P] [US2] Add a server deployment test covering:
  - a release built from a finalized manifest that carries `bundleSignature` → `Release.signature` set;
  - `getDeployment` and `listDeployments` → `signature` describes the current release;
  - after a rollback to an older release → that release's recorded verdict;
  - a pre-013 release → `not-recorded`.

  Put it in `packages/server/src/__tests__/deployments/deployment-signature.test.ts`, following existing deployment test seams.
- [x] T022 [P] [US2] Add a draft and catalog propagation test: `getVersionDetail` → `detail.bundleSignature` from the stub bundle service; draft creation stores it; finalize writes it beside `channel`. Place it in an existing catalog or draft test folder, following its pattern.
- [x] T023 [P] [US2] Create `packages/web/src/__tests__/pages/DeploymentDetail.signature.test.tsx`. It checks every vocabulary row in contracts/api-deployment-signature.md, that `unverifiable` has no error role or red class, that "verified" text appears only for `verified`, and the trust-changed banner. Extend `Settings.catalogSources.test.tsx` with the trust-root line (keep the first-party assertions).
- [x] T024 [P] [US2] Add CLI tests: `packages/cli/src/__tests__/show.test.ts` (new `hola show`) and `deployments-list.test.ts` (new TRUST column, `--json` passthrough), using the vocabulary.

### Implementation

- [x] T025 [US2] In `packages/server/src/config/catalog.ts`, add `identityRegexp` to `SignatureTrust` and read it from `HOLA_SIGNATURE_TRUST_IDENTITY_REGEXP`. In `bundle-signature.ts`:
  - `isTrustConfigured` accepts regexp plus issuer;
  - `describeTrust` and `trustFingerprint` include the regexp;
  - `evaluateSignatureConfig` rejects an unanchored regexp and rejects identity plus regexp together;
  - `buildCosignVerifyCommand` emits `--certificate-identity-regexp`;
  - add `resolveBundleTrust({ source, ociRef, version, envTrust })` returning `{ trustSource, trust }` per research R3, using `official-trust.ts`. Pre-release detection uses the existing semver helper in `@hola/shared` if one exists; otherwise a version contains `-` after the core.
- [x] T026 [US2] In `packages/server/src/services/core/bundles.ts`:
  - `VerifySignatureRequest` gains optional `source` and `version`;
  - `verifySignature` uses `resolveBundleTrust`, and its configError check applies only to operator trust;
  - `enforceSignaturePolicy` returns a `BundleSignatureRecord` (with `policy`, `fromCache`, `trustSource`, `checkedAt`) in every policy, `none` included (research R14);
  - `BundleInfo.signature` is set on the fresh-pull and cache-hit paths;
  - the verdict marker is persisted only when `verified`, unchanged; it is read only when the trust fingerprint matches the resolved root, so official and operator markers never alias.

  Update `MockBundleService` to return an injectable `signature`.
- [x] T027 [US2] In `packages/server/src/services/core/catalog.ts`:
  - `pullValidateBuild` returns `bundleSignature: info.signature`;
  - `getVersionDetail` always passes the resolved source id (`hola` for the built-in source) into `ensurePulled`, and by-ref keeps `(ref)`;
  - catalog-source items gain `signatureTrust` (the official description for `hola`, otherwise operator or none).
- [x] T028 [US2] In `packages/server/src/services/core/draft.ts`, store `versionDetail.bundleSignature` on the draft in both create paths (catalog and by-ref), and add `bundleSignature: draft.bundleSignature` to the finalized manifest object beside `channel`. These are the minimal lines.
- [x] T029 [US2] Create `packages/server/src/services/core/signature-surface.ts` with `toDeploymentSignature(record | undefined, currentTrustFor: (trustSource) => fingerprint | undefined, currentSourceTrust)`.
- [x] T030 [US2] Make three minimal edits in `packages/server/src/services/core/deployment.ts`:
  - `buildReleaseFromDraft` (both base and Real) sets `release.signature = manifest?.bundleSignature`;
  - `getDeployment` sets `detail.signature`;
  - `listDeployments` (both return paths) attaches `signature` per item, via a small private helper reading `this.releases.get(currentReleaseId)`.

  Change no other code.
- [x] T031 [US2] Create `packages/web/src/components/ui/SignatureBadge.tsx` and render it on `packages/web/src/pages/DeploymentDetail.tsx`, next to the version and channel. In `packages/web/src/pages/Settings.tsx`, add a catalog-source trust-root line. The UI uses the vocabulary from contracts/api-deployment-signature.md.
- [x] T032 [US2] CLI changes:
  - create `packages/cli/src/commands/deployments/show.ts` (`hola show <deploymentId> [--json]`), printing the name, app, version, channel, status, url and signature lines;
  - register it in `packages/cli/src/index.ts`;
  - add a TRUST column to `runDeploymentsList` in `deployments.ts`, using short words: `verified` / `unsigned` / `unchecked` / `—`, with `*` for trustChanged.
- [x] T033 [US2] Check the SDK: confirm `packages/sdk` types flow from shared without change, and add any typed accessor the CLI needs.

---

## Phase 5: User Story 3 — Immutable versions; rc never moves latest (P2)

- [x] T034 [P] [US3] Create `apps:bin/push-oci-package.selftest.sh`. It puts a stub `oras` on `PATH` that records calls and simulates absent, same, different, not-found and error, and covers every row in contracts/publish-script.md. It also checks that a pre-release never pushes `:latest`, and that `DIGEST=` appears on stdout and in `$GITHUB_OUTPUT`.
- [x] T035 [US3] Rewrite `apps:bin/push-oci-package.sh` per research R9 and contracts/publish-script.md: build in a local OCI layout, compare digests, refuse with exit 3 or 4, no-op on identical, `oras cp` otherwise, keep the `:latest` rules, and print the digest. Keep the existing annotation and `created` logic byte-for-byte.
- [x] T036 [US3] In `.github/workflows/cli-release.yml` (implemented in T040), add the immutability guards: the image `:<version>` must not already exist, the release must not already have assets, and there is no `--clobber`. Make it a stable-tag ancestry check against `main`, and make the existing pre-release guard for `:latest` explicit.

## Phase 6: User Story 4 — Hardened publishing workflows (P2)

- [x] T037 [P] [US4] Edit `apps:.github/workflows/build-and-publish.yml`:
  - pin every action to its SHA from research R10, with a version comment;
  - set workflow-level `permissions: {}` and add per-job grants per R9;
  - pass `inputs.package` through `env`, validate it against a regex and check that it exists;
  - add the explicit fork guard `head.repo.fork == false`;
  - add the cosign-installer and keyless `cosign sign` steps on the published digest (from the script's `$GITHUB_OUTPUT`), plus `actions/attest-build-provenance` with `push-to-registry: true`, in the publish job only;
  - add a `selftest` job that runs `bin/push-oci-package.selftest.sh` on PRs touching `bin/**`;
  - move other `${{ github.* }}` interpolations inside `run:` into `env:` where they carry untrusted text; keep `bin/validate-catalog.mjs` running before the regeneration bot commits (FR-026).
- [x] T038 [P] [US4] In `apps:.github/workflows/version-bump.yml` and `apps:.github/workflows/craft-apps-image.yml`: pin every action to its SHA, declare least-privilege permissions per job (keep what each job demonstrably uses), and move dispatch inputs into `env` with validation.
- [x] T039 [P] [US4] In `apps:renovate.json`, add `"dependencyDashboardApproval": true` and `"helpers:pinGitHubActionDigests"` in `extends`. Update the description text. The JSON must stay valid.
- [x] T040 [US4] Rebuild `.github/workflows/cli-release.yml` per research R8, with jobs `images` → `scan` → `publish-images` → `release`:
  - per-job permissions and concurrency;
  - every action SHA-pinned;
  - write the `IMAGES` file;
  - `SHA256SUMS`, `sign-blob`, attest, and SBOM;
  - release notes name the commit and the digests.

  Keep the existing changelog logic intact.
- [x] T041 [P] [US4] Add `permissions: contents: read` to `.github/workflows/ci-bun.yml`, `audit.yml` and `ci-local.yml`. Use `ci-local` only if it runs on GitHub. Keep each job's needs, for example upload-artifact. Change nothing else.
- [x] T042 [P] [US4] Add a hermetic workflow lint test, `packages/release/src/__tests__/workflow-hardening.test.ts`. For every `.github/workflows/*.yml` in this repository it asserts:
  - every `uses:` is pinned to 40 hex characters (or is local);
  - a top-level `permissions:` exists;
  - no workflow-level `write`;
  - `id-token: write` appears only in `cli-release.yml` jobs;
  - no `${{ github.event.inputs.* }}`, `inputs.*` or `head_ref` inside `run:`;
  - `cli-release.yml` contains no `--clobber`, and `:latest` is gated on the absence of `-`.

  It reads files only. Export the checker as `lintWorkflows(dir)`, run it once against `/home/user/apps-wt/013/.github/workflows` (SC-005 for apps), and record the result in the PR.
- [x] T043 [US4] In `packages/compose/docker-compose.yml`, change the `image:` for server and web to the nested default `${HOLA_SERVER_IMAGE:-ghcr.io/try-hola/server:${HOLA_VERSION:-latest}}` (same for web). In `packages/compose/scripts/_common.sh`, read the `IMAGES` file when present and `HOLA_BUILD` is unset, and export the variables. Add a test or selftest that sources `_common.sh` with and without `IMAGES` and asserts the exported values (use an existing compose test location, or a `bin/`-style selftest under `packages/compose/scripts/`, wired into the selftest loop).

## Phase 7: User Story 5 — Reduced runtime image, scanning, exception policy (P2)

- [x] T044 [US5] Rewrite `packages/server/Dockerfile` as a multi-stage build per research R11:
  - pinned `oven/bun:1.3.14` stages;
  - apt CLIs as today;
  - checksum-verified oras and cosign (the values in R4) via `sha256sum -c`;
  - production-only install;
  - copy only the server, shared and sdk sources, with tests excluded;
  - the same `ENV`, `VOLUME`, `EXPOSE`, `WORKDIR`, `HEALTHCHECK` and `CMD`.

  Rewrite the F05 cosign comment so it describes the new state.
- [x] T045 [US5] Create or update `.dockerignore` per R11. Make sure `packages/web/Dockerfile`'s build stage still has what it needs: if it does not, have the web build use its own ignore through a BuildKit `Dockerfile.dockerignore` (`packages/web/Dockerfile.dockerignore`), so the web context is unchanged.
- [x] T046 [US5] Reproduce the runtime closure without Docker:
  - copy exactly the runtime COPY set into a temp dir and run the same install command;
  - assert that no devDependency of any workspace exists under `node_modules`;
  - start the server (`PORT`, `HOLA_DATA_DIR` = temp, `NODE_ENV=production`, plus whatever minimal env the server needs to boot), wait for `/healthz` to return 200, and stop it.

  Record the commands, sizes and output in `specs/013-artifact-trust-publishing/evidence/runtime-closure.md`. Wrap this in a script, `packages/server/scripts/runtime-closure-check.sh`, so a maintainer can re-run it.
- [x] T047 [P] [US5] Create `.github/workflows/image-scan.yml`:
  - runs on a schedule (weekly), on `workflow_dispatch`, and on PRs touching `packages/*/Dockerfile`, `.dockerignore` or `.github/trivy-exceptions.yaml`;
  - builds the server and web images locally (amd64, `load: true`) and runs Trivy;
  - fails on fixable CRITICAL findings that are not excepted, and uploads the full report as an artifact and a job summary;
  - is not a required check;
  - all actions are SHA-pinned, and `permissions: contents: read`.

  Create `.github/trivy-exceptions.yaml` with a header that explains the policy, and no entries.
- [x] T048 [P] [US5] Add a "Container images" section to `docs/DEPENDENCY_AUDIT.md`: where the scans run, the fail and warn rule (fixable CRITICAL blocks; unfixable or HIGH are recorded), the exception procedure (reason, owner and review date in a reviewed diff), and the before/after image-content summary from T046.

## Phase 8: User Story 6 — Docs, release order, governance evidence (P3)

- [x] T049 [P] [US6] Create `docs/release/ARTIFACT_TRUST.md`. It covers:
  - the artifacts and their identities and issuer, verbatim from T005;
  - the trust material and where it comes from (embedded snapshot and its refresh procedure; TUF on the server through cosign);
  - rotation;
  - offline behaviour;
  - the policies (CLI `required` with `--allow-unverified`, the `failed` cases that cannot be overridden, and the server's none/optional/required);
  - official versus custom catalog policy;
  - the safe legacy upgrade path (0.10.0 → first signed: reinstall with `cli-install.sh`);
  - the release order (R12);
  - the manual verification commands (`cosign verify-blob`, `cosign verify`, `gh attestation verify`);
  - the maintainer settings checklist (immutable releases, a ruleset bypass for the catalog bot, required reviews, apps secret scanning, package visibility).

  Link it from `docs/release/README.md`.
- [x] T050 [P] [US6] In `docs/OPERATIONS.md`, update the bundle-signature section: the official trust root is built in, `HOLA_SIGNATURE_TRUST_IDENTITY_REGEXP` is new, env trust applies to custom sources, the verdict is visible, and cosign now ships in the image.
- [x] T051 [US6] Make the `CLAUDE.md` edits (hot file, minimal): append one sentence to the F05 bullet saying spec 013 gives the official source a built-in root and ships cosign, and add one new bullet, "Release and catalog artifacts are signed and verified (spec 013)", covering the identities, the CLI `required` policy, the immutability rules and the verdict surface. The SPECKIT pointer is already updated.
- [x] T052 [P] [US6] Create `apps:docs/publishing-trust.md`: the identities, the immutability rule, the release order, the backfill procedure and the settings needed. Add one link line to `apps:README.md` and `apps:docs/release-channels.md`.
- [x] T053 [US6] In `packages/release/src/governance/controls.ts`, add the `actions-pinned` and `default-token-read-only` controls (research R13) to `CONTROL_IDS` and `probeRepo`. Add tests in `packages/release/src/__tests__/governance.test.ts` with a stub runner: pinned, unpinned, an HTTP error → unverifiable, and permissions read, write and 403. Update the `contracts/governance.schema.json` control enum in spec 011 only if a test validates against it (otherwise leave spec 011's files alone).
- [x] T054 [US6] Create `packages/release/src/artifacts/check.ts` and `cli.ts`, and add the `artifacts` script to `packages/release/package.json`. The tool:
  - makes anonymous token and manifest HEAD calls;
  - detects signatures through the `.sig` tag and the referrers API;
  - writes `docs/release/artifact-trust.json`.

  Add tests in `packages/release/src/__tests__/artifacts.test.ts` with an injected fetch.
- [x] T055 [US6] Run, read-only, `governance check` and `artifacts check` against the apps worktree's `catalog.json`. Commit `docs/release/governance.json` and `docs/release/artifact-trust.json`, and record `specs/013-artifact-trust-publishing/evidence/ghcr-anonymous.md`.

---

## Phase 9: Polish, issues, ledger

- [x] T056 Run the full gate: `bun run lint && bun run typecheck && bun run test && bun run build`, plus every `bin/**/*.selftest.sh`, plus `bun audit` (must be 0). In apps, run the new selftest, `node bin/validate-manifest.mjs` and `node bin/validate-catalog.mjs`, then `python3 -c 'import json;json.load(open("renovate.json"))'`. Record the counts.
- [x] T057 File the deferred-work issues after a duplicate search (`gh api -X GET search/issues -f q='repo:try-hola/hola …'`). Each body ends with the Claude Code footer.
  - (a) A host-wide verification summary in Settings (#528 sketch item 4; deferred by clarification).
  - (b) Automate the refresh of the embedded Sigstore trusted root (a scheduled check against upstream).
  - (c) The first signed release, the apps backfill and real verification against the produced artifacts. This is the blocker issue for G05: it records the exact commands and the release order.
  - (d) Settings-only maintainer verification for task 29: immutable releases, a catalog-bot ruleset bypass, required reviews and apps secret scanning. Comment on #375 rather than duplicate it, if it covers these.
  - (e) Anything else a reviewer finds and does not fix.
- [x] T058 Update `docs/release/ledger.json`, tasks **05, 29 and 38 only**:
  - add evidence entries (ref = the final commit SHA, command, environment, result `passed`/`blocked`, summary, links);
  - add blockers: the real signing run, docker build plus VM pass, rc and stable nonproduction publication, apps backfill, settings items, and Hangar unchanged;
  - set status: 05 and 29 → `In progress`, never `Verified`; 38 stays `In progress`, with a contributor evidence entry for the new controls.

  Then run `bun run --cwd packages/release ledger render` and the ledger tests.
- [x] T059 Run the review pass: an adversarial review of the working-tree diff in both repositories against the invariants in this spec. Fix the confirmed findings, re-run the affected tests and file issues for the rest (T057e).

## Implementation notes (deviations, recorded at implementation time)

- **T020**: the pure `signature-surface.ts` cases live in `packages/server/src/__tests__/deployments/deployment-signature.test.ts` (second `describe`), next to the T021 deployment cases, instead of a separate file.
- **T022**: propagation (catalog version detail → draft → finalized manifest → release) is exercised end to end by the T021 deployment test through its stub catalog, rather than by a separate catalog/draft test.
- **T023**: the vocabulary, neutral `unverifiable` styling, verified-only wording and trust-changed pill are tested on the component (`packages/web/src/__tests__/components/SignatureBadge.test.tsx`); the page renders it unchanged. The wording lives in `components/ui/signature-labels.ts` (react-refresh lint).
- **T045**: the server context is narrowed with a Dockerfile-specific `packages/server/Dockerfile.dockerignore` rather than the root `.dockerignore`, so the web image's context is untouched.
- **Review (T059)**: the official pre-release identity is accepted only when the ref's tag (if any) is a pre-release too, not on the version label alone (`refTag`, `resolveBundleTrust`).
- **Issues filed (T057)**: #650 (host-wide summary), #651 (trusted-root refresh), #652 (G05 blocker: first signed release, backfill, real verification, Docker/VM), #653 (draft PATCH mass-assignment); settings checklist added to #375.
- **Clarification 2026-12-20 (owner decision, Refs #652)**: the server's signature policy is resolved per source. `HOLA_SIGNATURE_POLICY` unset → `required` for bundles the official trust root judges, `optional` elsewhere; set → that value for every source; malformed → `required` for every source. `policySource` is recorded on every verdict and served by the deployment, catalog-source, web and CLI surfaces; the Compose stack now passes `HOLA_SIGNATURE_POLICY` and `HOLA_SIGNATURE_TRUST_*` to the server (it did not before). Tests: `packages/server/src/__tests__/bundles/signature-policy-default.test.ts`.
