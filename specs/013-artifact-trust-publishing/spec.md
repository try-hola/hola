# Feature Specification: Signed Artifacts, Reproducible Releases and Trusted Catalog Publishing

**Feature Branch**: `013-artifact-trust-publishing`

**Created**: 2026-12-15

**Status**: Draft

**Input**: Spec prompt "Hola — Before We Announce 03 — Signed artifacts, reproducible releases and trusted catalog publishing" (Notion, https://app.notion.com/p/434acfdc54e8817cad4fdc35b8d5c9c9), grounded in the plan of record (`specs/011-launch-baseline-qualification/plan-of-record.md`). Readiness tasks: **05** and **29** (owned, gate G05), **38** (contributor; spec 011 owns the governance check, gate G12). Issue anchors: hola#527, hola#528, hola#552, hola#551, hola#375. Repositories: `try-hola/hola` and `try-hola/apps`.

## Scope statement *(read first)*

Today nothing Hola ships is signed, checksummed, inventoried or scanned, and nothing that downloads a Hola artifact checks what it received. This feature makes the official artifacts **verifiable** and makes every consumer **verify before it installs or extracts**:

1. **Release artifacts** (`try-hola/hola`): the server and web images, the four CLI binaries and the Compose archive are signed without long-lived keys, carry checksums, an SBOM and build provenance, and are bound to the exact commit and image digests they came from.
2. **Consumers**: the CLI installer script, CLI self-update, and `hola bootstrap` / `hola update` verify what they download, and refuse what fails, according to a documented policy with no silent unsigned fallback.
3. **Official catalog bundles** (`try-hola/apps`): every published bundle is signed by the catalog's publishing workflow. The server trusts that identity for the official catalog **only**, never for custom sources, and records and shows the verdict for every installed app.
4. **Publishing hygiene** (both repos): versions cannot be overwritten with different bytes, pre-releases never move `latest`, third-party actions are pinned to commits, tokens carry least privilege, fork pull requests cannot publish, and catalog changes are reviewed while index regeneration stays automated.
5. **A smaller, scanned runtime image** and an explicit exception policy for image findings.
6. **Documentation and evidence**: trust roots, identities, rotation, offline behaviour, custom-catalog policy, legacy upgrade path and release order; ledger entries for tasks 05, 29 and 38.

**What this feature cannot do in this environment** (recorded as blockers, never as passes): produce a real keyless signature (only a real release or publish run can), run a container build or a disposable VM (no Docker daemon, no Proxmox here), publish an rc or stable to a non-production target, or change any repository, package or registry setting. It does not tag, release, publish or announce.

## Background

Measured 2026-12-15 (read-only):

- `cli-release.yml` builds and pushes images by tag, compiles binaries, packs the Compose archive and uploads everything with `--clobber`, so re-running a tag silently replaces published bytes. There are no signatures, checksums, SBOMs, provenance records or scans. Pre-release versions already do not move `:latest`.
- `cli-install.sh` installs the binary with no integrity check and, when the binary is missing, **silently builds from `main` instead**. `hola bootstrap` and `hola update` download and extract the Compose archive on the host with no integrity check. CLI self-update checks only that the download is larger than 1 MB.
- The server's bundle verification (F05) is honest — a three-state verdict, pinned to the manifest digest, evaluated on cache hits — but there is no trust root for the official catalog, the server image has no verifier installed, and the verdict reaches **only the server log** (hola#528).
- The server runtime image ships every workspace's development toolchain (hola#551) and is never scanned (hola#552).
- In `try-hola/apps`, actions are tag-pinned, a manual-dispatch input is interpolated straight into a shell step, every publish overwrites `:<version>` with whatever bytes it has, and nothing is signed.
- Anonymous pulls work: all 24 `catalog.json` references (22 apps) and `ghcr.io/try-hola/{server,web}` answer an anonymous manifest request with 200. `server:latest` and `web:latest` equal `:0.10.0`, the latest stable; no rc moved them. None of the 24 bundle digests has a signature.

## Clarifications

### Session 2026-12-15

Unattended run: each question was answered with its recommended option.

- Q: Can the opt-in for unsigned or unverifiable releases be made persistent (an environment variable or config file), or only per invocation? → A: Per invocation only, as a command-line flag (`--allow-unverified`). There is no environment or config equivalent, because a persistent opt-in silently turns the default policy into verify-if-present. The installer script's `HOLA_ALLOW_UNSIGNED=1` is the one exception: it is the only input channel `curl | sh` has, and it applies to that single run.
- Q: Which verdict does a deployment show after a promote or a rollback? → A: The verdict belongs to the release record. A promote records a fresh verdict on the new release. A rollback shows the verdict already recorded on the release it returns to. The deployment surface always shows the **active** release's verdict.
- Q: Should this feature add a host-wide summary of how many installed apps are verified? → A: No. This feature ships the per-deployment surface (detail and list) only. The host summary suggested in hola#528 becomes a follow-up issue.
- Q: Does a critical image finding with no fix available block a release? → A: No. Only a **fixable** critical finding that is not listed as an exception blocks. Unfixable critical findings and all high findings are recorded in the scan report attached to the release, and the release continues.

### Session 2026-12-20 (owner decision)

- Q: Now that the official catalog is signed (32 of 36 references on 2026-12-20, `docs/release/artifact-trust.json`), should the server still default to `optional` for official bundles? → A: No. The effective policy is resolved **per source**. With `HOLA_SIGNATURE_POLICY` unset or blank, bundles judged by the built-in official trust root are `required` and every other source, and install-by-ref, stays `optional`. An explicit `none|optional|required` applies to every source (the operator override, e.g. `optional` on a host that cannot reach Sigstore). A malformed value stays `required` for every source with a configuration error. Every verdict records the effective policy and `policySource: default | operator`; a refusal names the override. A generated `.env` never writes the explicit default, or the per-source default would stop applying. This supersedes A4's "Default policy stays `optional`" for the official source only.

## User Scenarios & Testing *(mandatory)*

### User Story 1 — Release artifacts are verified before they are installed or extracted (Priority: P1)

An operator installs the CLI, bootstraps a host, updates a host, or lets the CLI update itself. Every artifact downloaded for that purpose is checked against a signed list of checksums produced by Hola's own release workflow for that exact version, before it is executed, moved into place or extracted. A tampered artifact or a signature from any other identity stops the operation with a message that says what failed.

**Why this priority**: The server image and the CLI hold every credential on the host. A compromised release artifact is total compromise; hola#527 ranks it above bundle signing.

**Independent Test**: With a fixture release (checksum list, signature bundle, artifact) and a committed copy of the public trust material, run each consumer against: the genuine artifact (proceeds), a one-byte-modified artifact (refused), a signature from another identity (refused), a signature from another issuer (refused), a release with no checksum list (refused unless explicitly allowed), and no network for trust material (refused unless explicitly allowed).

**Acceptance Scenarios**:

1. **Given** a release whose checksum list is signed by `try-hola/hola`'s release workflow for that version, **When** the CLI self-updates to it, **Then** the downloaded binary's checksum matches the signed list and the binary replaces the old one.
2. **Given** the same release with one byte of the binary changed, **When** the CLI self-updates, **Then** nothing is replaced, the old binary still runs, and the error names the asset and says the checksum did not match.
3. **Given** a checksum list signed by any identity other than the release workflow at that version's tag (for example the same workflow at another tag, another repository, or another issuer), **When** any consumer verifies it, **Then** it is refused and the error names the expected and the observed identity. No flag overrides this.
4. **Given** `hola bootstrap` or `hola update`, **When** the Compose archive is fetched onto the host, **Then** its checksum is compared with the verified list **before** it is extracted, and a mismatch leaves the existing installation untouched and reports a distinct, named failure.
5. **Given** a legacy release that publishes no checksum list (for example `cli-v0.10.0`), **When** an operator bootstraps it, **Then** the CLI refuses and names the explicit opt-in. **When** the operator passes that opt-in, **Then** it proceeds and prints exactly what was not verified.
6. **Given** the CLI installer script run through `curl | sh`, **When** the release publishes a checksum list, **Then** the checksum is always verified. The signature is verified whenever a verifier is available, and failure is fatal. Without a verifier, the script says plainly that integrity, not origin, was checked. Strict mode makes the signature mandatory.
7. **Given** the installer script and a release whose binary for this platform is missing, **When** the script runs without the explicit from-source flag, **Then** it stops. It never builds from `main` by itself.

---

### User Story 2 — Official catalog trust is explicit and the verdict is visible everywhere (Priority: P1)

An operator installs apps from the official catalog and from a custom source. For each installed app the dashboard, the API and the CLI say whether the bundle behind it was **verified**, **unsigned** or **unverifiable**, under which trust root (official, operator-configured, or none), and whether that answer came from a re-check or a remembered verification. If the trust configuration changes after install, the app says so instead of continuing to claim the old answer.

**Why this priority**: hola#528. Under the default policy, which never blocks, a log line is currently the only trace that a bundle was not verified. An operator cannot answer "is anything on this host verified?".

**Independent Test**: With stubbed verifier outcomes, install from the official source and from a custom source, then read the deployment through the API, the CLI and the dashboard. Each must show the recorded verdict, the trust root that produced it, whether it was served from the cache, and a trust-changed flag after the trust configuration changes.

**Acceptance Scenarios**:

1. **Given** an official-catalog stable bundle signed by the catalog's publishing workflow on `main`, **When** it is installed, **Then** its verdict is `verified` with trust root "official", and the deployment shows it.
2. **Given** an official-catalog **pre-release** bundle signed from a same-repository pull request, **When** it is installed, **Then** it is `verified` with trust root "official". **Given** a **stable** version carrying that pull-request signature, **Then** it is not `verified`.
3. **Given** a custom catalog source and no operator-configured trust root, **When** a bundle is installed from it, **Then** its verdict is `unverifiable` with trust root "none". The official identity is never applied to it, even if the bundle carries a signature from that identity.
4. **Given** an operator-configured trust root, **When** a custom-source bundle is installed, **Then** it is judged against that root only, and the verdict says "operator".
5. **Given** a bundle served from the local cache, **When** it is installed again, **Then** the policy is still evaluated, and the recorded verdict shows that it came from a persisted verification rather than a fresh check.
6. **Given** an installed app whose verdict was recorded under one trust configuration, **When** the trust configuration changes, **Then** the app's detail shows "trust changed since install", and it never continues to claim `verified` without qualification.
7. **Given** any app whose verdict is not `verified`, **When** it is shown anywhere, **Then** no surface uses the word "verified" for it, and `unverifiable` is not rendered as an error.
8. **Given** policy `required`, **When** an official-catalog bundle is unsigned, **Then** the install is refused exactly as today (no regression in F05 enforcement).

---

### User Story 3 — Published versions are immutable and pre-releases never become the default (Priority: P2)

A maintainer re-runs a release or a catalog publish, or two publishes race. A version that already exists is never replaced with different bytes; re-publishing identical bytes is a no-op; `latest` moves only for stable versions.

**Why this priority**: A signature over a digest means little if the version name can be re-pointed at other bytes. Immutability is what makes "pin a version" meaningful.

**Independent Test**: Run the catalog publish script against a stubbed registry where the version exists with the same content (no-op, success), with different content (refused, nothing pushed), and does not exist (pushed). For a pre-release, confirm `latest` is untouched in every mode. For the release workflow, confirm statically that it refuses an existing image version or release assets and never uses an overwrite flag.

**Acceptance Scenarios**:

1. **Given** `gitea:3.0.0` already published, **When** a publish runs with different bundle content under the same version, **Then** it fails, names both digests, and pushes nothing.
2. **Given** the same content, **When** the publish re-runs, **Then** it succeeds without pushing, and reports the existing digest for signing.
3. **Given** a pre-release version, **When** it publishes from any context, **Then** `latest` is not moved.
4. **Given** a release tag that has already been released, **When** the release workflow is re-run, **Then** it fails before publishing anything rather than replacing images or assets.

---

### User Story 4 — Publishing workflows are hardened (Priority: P2)

A maintainer reviews the workflows. Every third-party action is pinned to a full commit; every token has the least privilege its job needs; signing credentials exist only in publish jobs; fork pull requests cannot publish; manual inputs cannot inject shell; catalog changes are validated before the regeneration bot commits them.

**Why this priority**: Task 29. A tag-pinned action, or a workflow-wide write token, lets one compromised dependency publish signed artifacts under Hola's identity.

**Independent Test**: A static check of every workflow file in both repositories finds no unpinned `uses:`, no workflow-wide write permission, no signing permission outside publish jobs, and no `${{ … }}` user input interpolated into a `run:` script.

**Acceptance Scenarios**:

1. **Given** all workflows in both repositories, **When** they are scanned, **Then** every `uses:` reference to another repository is pinned to a 40-character commit with the version noted in a comment.
2. **Given** a pull request from a fork, **When** the catalog publish workflow runs, **Then** no publish or signing step runs.
3. **Given** a manual dispatch with a malicious package name, **When** the workflow runs, **Then** it is rejected by name validation before any shell uses it.
4. **Given** a merge to `main`, **When** the catalog index is regenerated, **Then** it is validated against the schema before the bot commits it, and regeneration stays automatic.

---

### User Story 5 — Smaller runtime image, scanned, with an explicit exception policy (Priority: P2)

The server image contains what the server needs at runtime and not the development toolchain. Images are scanned on a schedule, on Dockerfile changes and in every release. A release is blocked by an unreviewed fixable critical finding. Exceptions live in a reviewed file with a reason, an owner and a review date.

**Why this priority**: hola#551 and hola#552. A smaller image is less surface and a quieter scan.

**Independent Test**: Reproduce the runtime image's file and dependency closure outside Docker and boot the server from it to a healthy state. Check statically that the release and scan workflows fail on unexcepted critical findings, and that exceptions are read only from the reviewed location.

**Acceptance Scenarios**:

1. **Given** the new runtime image definition, **When** its contents are listed, **Then** no development-only dependency and no web, CLI or Compose source tree is present.
2. **Given** a fixable critical finding not in the exception list, **When** the release workflow scans the candidate image, **Then** the release stops before tags, signatures or assets are published.
3. **Given** a scheduled scan, **When** it finds issues, **Then** the result is recorded where a human reads it, and open pull requests are not reddened.

---

### User Story 6 — Trust is documented, release order is coordinated, governance evidence is recorded (Priority: P3)

A maintainer, an operator or an auditor can read in one place: what is signed, by which identity and issuer, where the trust material comes from and how it rotates, what happens offline, how custom catalogs are treated, how to upgrade safely from an unsigned release, and in which order the first signed catalog and the first compatible server must ship. The readiness ledger records the evidence and the blockers for tasks 05, 29 and 38.

**Why this priority**: Required by the prompt and by gate G05, but it describes the work above rather than adding behaviour.

**Independent Test**: The documentation names every identity the code pins, verbatim. The ledger check passes. The governance check reports the new supply-chain controls for both repositories.

**Acceptance Scenarios**:

1. **Given** the trust documentation, **When** compared with the code, **Then** every pinned identity, issuer and pattern appears verbatim, and every opt-in flag is named.
2. **Given** the governance check, **When** run read-only against both repositories, **Then** it reports action pinning and default token permissions per repository. A control it cannot read is `unverifiable`, never `present`.
3. **Given** the ledger, **When** rendered, **Then** tasks 05 and 29 list evidence for what was proved here and blockers for the real signing run, the container build, VM tests, non-production publication and every settings-only item.

### Edge Cases

- **Offline or Sigstore unreachable**: release verification uses committed trust material and the transparency-log proof carried in the signature bundle, so it works offline. Bundle verification on the server that cannot reach what it needs is `unverifiable`: refused under `required`, reported under `optional`.
- **Sigstore CA rotation**: an older CLI whose trust material predates the signing CA reports `unverifiable` and names the supported recovery (update via the installer, or point it at fresh trust material). It never reports `failed` for this and never passes.
- **Legacy unsigned releases** (≤ `cli-v0.10.0` and the 0.11 rc line before the first signed release): consumable only with the explicit opt-in. Upgrading from an old CLI to the first signed CLI runs the old, unverifying code path once; the documented safe path is to install the first signed CLI with the installer script, which verifies.
- **Cache hit after a trust change**: a persisted verification is reused only when the digest and the trust fingerprint both match; otherwise it is re-evaluated, and the deployment shows that trust changed.
- **rc versus stable identity**: the pull-request identity pattern verifies only semver pre-release versions; a stable version signed from a pull request is not `verified`.
- **Fork pull request**: never publishes, never obtains signing credentials.
- **Re-run of a release tag**: fails before publishing if the image version or release assets already exist. Partial earlier runs are resolved by a maintainer, never by overwriting.
- **Identical re-publish of a bundle**: a no-op that still reports the digest, so a missed signature can be added without new bytes.
- **Archive digests versus image tags**: the Compose archive references images by digest, so a re-pointed image tag cannot change what a verified archive installs.
- **Custom source that copies an official bundle**: judged by the custom source's trust (none or operator), never by the official identity.
- **Host-wide verification summary**: out of scope. It is a follow-up issue (hola#528 sketch item 4).
- **Verdict on apps installed before this feature**: shown as "not recorded", distinct from the three verdicts. Never inferred.

## Requirements *(mandatory)*

### Functional Requirements

**Release signing and evidence (try-hola/hola)**

- **FR-001**: Every release MUST sign the server and web image digests, a checksum list covering every release asset, and record build provenance, using short-lived keyless certificates bound to the release workflow's identity at that release tag. No long-lived signing key may be introduced.
- **FR-002**: Every release MUST publish, per release: a SHA-256 checksum list covering every binary, the Compose archive and every SBOM; a signature bundle for that list; an SPDX SBOM for the CLI/source dependency set; SBOM and provenance attestations for each image; and provenance attestations for every release file.
- **FR-003**: The Compose archive MUST reference the server and web images by the exact digests the release built and signed. The release record MUST name the source commit.
- **FR-004**: Images MUST be built and pushed by digest, scanned, and only then tagged and signed. A version tag that already exists MUST stop the release. `:latest` MUST move only for stable versions.
- **FR-005**: The release MUST NOT overwrite release assets. A release that already has assets MUST stop the workflow.

**Consumer verification**

- **FR-006**: The CLI MUST verify, before replacing itself, that the downloaded binary's SHA-256 appears in the checksum list, and that the list's signature verifies against the release workflow identity for that exact version and the GitHub Actions issuer, using trust material shipped with the CLI. An override location for that trust material MUST be supported.
- **FR-007**: `hola bootstrap` and `hola update` MUST verify the checksum list the same way, and the host-side fetch MUST compare the archive's SHA-256 with the verified value before extraction, failing with its own exit code and message.
- **FR-008**: Release verification outcomes MUST be one of `verified`, `unsigned`, `unverifiable` or `failed`. `failed` (checksum mismatch, invalid signature, wrong identity or issuer) MUST always stop the operation, with no override. `unsigned` and `unverifiable` MUST stop it unless the operator passes the explicit per-invocation opt-in flag `--allow-unverified`, which has no environment or config equivalent. When the flag is used, the CLI MUST print what was not verified.
- **FR-009**: The installer script MUST always verify the checksum when the release publishes a list. It MUST verify the signature when a verifier is available, and treat a failure as fatal. It MUST state precisely what was and was not verified. It MUST support a strict mode that requires the signature. It MUST refuse a release with no checksum list unless explicitly allowed. It MUST build from source only when explicitly asked.
- **FR-010**: The from-source server installer MUST document that it consumes no release artifact and what it trusts instead.

**Catalog bundle trust (server)**

- **FR-011**: The official catalog source MUST carry a built-in trust root: the catalog publishing workflow on `main` (exact identity) for stable versions, and the anchored pull-request identity pattern for semver pre-release versions only, both with the GitHub Actions issuer.
- **FR-012**: Custom catalog sources and install-by-reference MUST NOT receive the built-in trust root. They are judged only against an operator-configured trust root, otherwise `unverifiable`.
- **FR-013**: Every verdict MUST record the trust source (`official`, `operator` or `none`) and the trust fingerprint that produced it. The existing rules MUST be preserved: digest pinning, policy semantics, unknown policy resolving to `required`, cache-hit evaluation, persistence of `verified` only.
- **FR-014**: The server image MUST include the bundle verifier at a pinned version, downloaded with checksum verification, matching the version used for signing.

**Verdict surface**

- **FR-015**: The bundle pull result MUST carry its verdict, including whether it was served from a persisted verification.
- **FR-016**: The verdict MUST be snapshotted onto the deployment's release record when the release is created by an install or a promote. It holds: status, reason, digest, trust source, trust fingerprint, policy, from-cache and time. A rollback MUST NOT re-verify: it shows the verdict already recorded on the target release. Deployment surfaces MUST show the active release's verdict.
- **FR-017**: The deployment detail and list API MUST expose the recorded verdict read-only, plus a `trustChanged` indicator computed against the current trust configuration. Shared and SDK types MUST describe it.
- **FR-018**: The dashboard MUST show the verdict on the deployment detail with three visually distinct states plus "not recorded" and "trust changed". `unverifiable` MUST NOT be rendered as an error. The word "verified" MUST NOT be used unless the status is `verified`.
- **FR-019**: The CLI deployment list (`hola deployments`) and a new single-deployment view (`hola show <deploymentId>`) MUST show the verdict using the same vocabulary. The CLI has no `show` command today, and its list command is `hola deployments`.
- **FR-020**: The catalog-source surface MUST state which trust root applies to each source (official built-in, or operator/none).

**Immutability and publishing hygiene (try-hola/apps)**

- **FR-021**: The bundle publish MUST compute the digest it would publish before pushing, refuse if the version exists at a different digest, no-op if it exists at the same digest, and output the digest.
- **FR-022**: Every published bundle digest MUST be signed keylessly by the publish job and carry a provenance attestation. Only publish jobs may obtain signing credentials.
- **FR-023**: Pre-release versions MUST NOT move `latest` in any context.
- **FR-024**: Fork pull requests MUST NOT run publish or signing steps.
- **FR-025**: User-controlled workflow inputs MUST NOT be interpolated into shell scripts. A package name MUST be validated against the package-name grammar.
- **FR-026**: The catalog index MUST be validated before the regeneration bot commits it, and regeneration MUST stay automatic.
- **FR-027**: Dependency update automation MUST be notify-only, with updates proposed only on maintainer approval.

**Workflow hardening (both repositories)**

- **FR-028**: Every third-party action MUST be pinned to a full commit SHA with its version in a comment.
- **FR-029**: Every workflow MUST declare permissions. The workflow default MUST be read-only or none. Write, signing and attestation permissions MUST be granted per job, only where used.

**Runtime image and scanning**

- **FR-030**: The server runtime image MUST exclude development dependencies and the web, CLI and Compose sources and tests. It MUST boot and pass its own health check.
- **FR-031**: Images MUST be scanned on a schedule, on pull requests that change an image definition, and in every release. The release MUST stop on any fixable critical finding not listed as an exception. Exceptions MUST live only in a reviewed workflow file and be documented with reason, owner and review date. Unfixable critical findings and all high findings MUST be recorded in the scan report attached to the release, and they MUST NOT block it.
- **FR-032**: Third-party binaries downloaded into images MUST be checksum-verified.

**Documentation, evidence and governance**

- **FR-033**: A trust document MUST state: every signed artifact; its identity, pattern and issuer; where trust material comes from; how it rotates; offline behaviour; custom-catalog policy; the safe legacy-upgrade path; and the release order for the first signed catalog and the first compatible server.
- **FR-034**: The existing governance check MUST gain read-only supply-chain controls for both repositories: actions pinned, and default token permission read-only. Unreadable controls MUST be `unverifiable`.
- **FR-035**: A read-only evidence check MUST record anonymous pull access, signature presence and digests for every catalog reference and for the server and web images.
- **FR-036**: The ledger entries for tasks 05, 29 and 38 MUST record evidence produced here and blockers for: real signing runs, container builds, VM tests, non-production rc and stable publication, and every settings-only control.

### Key Entities

- **Release verification outcome**: version, asset, expected and observed identity, issuer, status (`verified` / `unsigned` / `unverifiable` / `failed`), reason, whether an opt-in was used.
- **Bundle signature verdict** (extends the F05 verdict): status, reason, digest, trust source (`official` / `operator` / `none`), trust fingerprint, policy, from-cache, verified-at.
- **Trust root**: either an exact identity plus issuer, an anchored identity pattern plus issuer restricted to pre-release versions, or an operator key. Each has a fingerprint.
- **Checksum list and signature bundle**: one per release, covering every asset.
- **Scan exception**: finding id, image, reason, owner, review date. Lives in the scan workflow.
- **Supply-chain control**: governance control id, repository, outcome, observation.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: 100% of tampered-artifact, wrong-identity and wrong-issuer fixtures are refused by every release consumer (self-update, bootstrap/update archive, installer script). 0 overrides exist for those cases.
- **SC-002**: A genuine Sigstore bundle fixture verifies successfully through the same code path the CLI uses, offline, including inside a compiled CLI binary.
- **SC-003**: For 100% of installs in tests, the deployment detail returned by the API, the CLI and the dashboard shows the verdict, its trust source and its cache provenance. After a trust change, 100% show the trust-changed state.
- **SC-004**: 0 surfaces label a non-`verified` bundle as verified.
- **SC-005**: Both repositories have 0 unpinned third-party actions, 0 workflows without a permissions declaration, and 0 user inputs interpolated into shell.
- **SC-006**: The publish script refuses 100% of different-bytes overwrites and pushes nothing in those runs. Identical re-publishes push 0 bytes.
- **SC-007**: The server runtime closure contains 0 development-only packages and boots to a healthy state in the reproduction.
- **SC-008**: Every release asset is covered by the signed checksum list (by workflow construction, checked statically). Real signed-run evidence is recorded as a blocker until the first release.
- **SC-009**: The default test gate stays hermetic, and `bun audit` reports 0 advisories.

## Assumptions

- **A1 — Mechanism** (#527 rec. 1): keyless Sigstore via GitHub Actions OIDC, issuer `https://token.actions.githubusercontent.com`. Long-lived keys are rejected because nobody rotates them and their compromise is silent.
- **A2 — Release identity**: `https://github.com/try-hola/hola/.github/workflows/cli-release.yml@refs/tags/cli-v<version>`, exact per version. A signature made at another tag does not verify a different version.
- **A3 — Official catalog identities** (#527 owner comment, option 3): stable → exact `https://github.com/try-hola/apps/.github/workflows/build-and-publish.yml@refs/heads/main`. Pre-release → the same exact `main` identity, OR the anchored `^https://github\.com/try-hola/apps/\.github/workflows/build-and-publish\.yml@refs/pull/[1-9][0-9]*/merge$`. The pattern is applied only to semver pre-release versions. Rejected alternatives: signing only on `main` (would make every rc incompatible with `required`), and one unanchored or combined pattern (widens stable trust to pull-request builds).
- **A4 — Per-source trust**: the built-in root supersedes F05's "no default trust root" **for the official source only**. F05's objection was to an invented key that proves nothing. This identity is the real publishing workflow. Custom sources keep F05's rule unchanged. Default policy stays `optional` (#527 rec. 3: offline installs and third-party catalogs). *Clarified 2026-12-20:* with `HOLA_SIGNATURE_POLICY` unset the official source is `required`; custom sources and install-by-ref keep `optional`; an explicit value applies to every source (see Clarifications).
- **A5 — Server verifier**: the existing cosign-based path is reused. cosign joins the image now because verification is real (#527 rec. 4 is satisfied).
- **A6 — CLI verifier**: in-process, using the Sigstore project's own verification libraries (no network dependencies) with a committed snapshot of the public-good trusted root. A spike on 2026-12-15 verified a real bundle offline (positive, tamper, wrong identity and wrong issuer cases) in source and in a compiled binary.
- **A7 — Signed object**: one checksum list per release, signed once. Assets are bound by their checksum line. The host needs no verifier, because the archive pins image digests.
- **A8 — CLI policy default `required`**: every forward path from the first signed CLI uses signed releases (bootstrap defaults to the CLI's own version). Only deliberately older targets need the opt-in.
- **A9 — Installer script**: checksum is mandatory and signature is opportunistic-but-fatal. Requiring a verifier binary for `curl | sh` would break the public quickstart (task 32). The script states plainly what it checked, and strict mode exists.
- **A10**: Real signing, container builds, VM runs and non-production publication cannot run here. Each is a recorded blocker with the command that removes it.
- **A11**: Settings-only controls (immutable-releases setting, branch-protection bypass for the catalog bot, required reviews, secret scanning on apps, package visibility) need maintainer verification. They are recorded as blockers and never changed or guessed.

## Dependencies

- **Spec 011** (base branch): the ledger, `ledger render`, and the governance check. This feature adds controls to the governance check and does not fork it.
- **Spec 012** (app isolation, grants, non-admin authorization, redaction): the verdict surface is read-only, carries no secret, and sits on the deployment detail and list. **Needed from 012**: confirmation that the verdict fields need no redaction for non-admin readers. **Provided to 012**: the `BundleSignatureVerdict` shape, so any trust or consent UI it adds can show the verdict next to grants with the same vocabulary.
- **Spec 014** (drafts, locks, restore): this feature carries the verdict through the existing draft → release path without changing activation or version refusal. **Needed from 014**: that the release-record field `signature` survives any immutable-release-id change it makes.
- **Spec 015** (minHolaVersion): **Provided to 015**: the documented release order (first signed catalog only after a server that understands signed bundles), so a compatibility floor can reference it.
- **try-hola/apps**: a separate pull request against `main`. **Release order**:
  1. Merge the apps signing change. New publishes are signed from then on.
  2. Backfill-sign the versions already in `catalog.json`: re-running the publish for each package is an identical-bytes no-op that still signs the existing digest with the `main` identity.
  3. Ship the first hola release that carries the official trust root and the verifier.

  A server released before step 2 honestly reports official bundles as `unsigned`, and `required` refuses them. Older servers ignore signatures, so signing first breaks nothing.
