# Artifact trust: what is signed, by whom, and how it is checked

Spec 013 (readiness tasks 05 and 29). This page is the reference for every signature Hola
produces or checks: release artifacts (CLI binaries, the Compose archive, the server and
web images) and official catalog app bundles. Settings that only a maintainer can see or
change are listed at the end as a checklist; nothing here claims them.

**Status observed on 2026-12-20:** signing is live. The apps backfill (release order step
2) has run: an anonymous, read-only check of GHCR finds 32 of 36 references carrying a
cosign signature. The four without one are `remo` `0.11.0-beta.1` and `0.11.0-beta.2`, and
`server:latest` / `web:latest`, which move only on a stable release and still name a digest
from before signing. The first signed hola release is the pre-release `cli-v0.11.0-rc.19`:
its `SHA256SUMS` verifies against the `cli-release.yml@refs/tags/cli-v0.11.0-rc.19`
identity with the CLI's own verifier, and both image digests in its release notes carry a
signature. Not yet verified for real: `cosign verify` of the images and bundles and
`gh attestation verify` (the record is ledger task 05). `docs/release/artifact-trust.json`
is the current observation (`bun run --cwd packages/release artifacts check`).

## Mechanism

Keyless Sigstore. A GitHub Actions job requests an OIDC token, Fulcio issues a
short-lived certificate for the workflow's identity, and the signature is logged in the
Rekor transparency log. There are **no long-lived signing keys** to store, leak or rotate.

| What | Signed object | Identity (certificate SAN) | Issuer |
|---|---|---|---|
| CLI binaries, Compose archive, SBOMs (one release) | `SHA256SUMS` (bundle `SHA256SUMS.sigstore.json`) | `https://github.com/try-hola/hola/.github/workflows/cli-release.yml@refs/tags/cli-v<version>` (exact, per version) | `https://token.actions.githubusercontent.com` |
| Server and web images | the image index digest (`cosign sign`) | same as above | same |
| Official app bundle, **stable** version | the bundle manifest digest | `https://github.com/try-hola/apps/.github/workflows/build-and-publish.yml@refs/heads/main` (exact) | same |
| Official app bundle, **pre-release** version | the bundle manifest digest | `^https://github\.com/try-hola/apps/\.github/workflows/build-and-publish\.yml@refs/(heads/main\|pull/[1-9][0-9]*/merge)$` (anchored; only ever used for a semver pre-release) | same |

The strings are defined once in code: `packages/cli/src/lib/trust/identities.ts` (release)
and `packages/server/src/config/official-trust.ts` (catalog). The pre-release pattern
never verifies a stable version: a stable version is checked against the exact `main`
identity only.

Every release asset is bound by its line in `SHA256SUMS`, so one signature covers the
binaries, the Compose archive and the SBOMs. The Compose archive carries an `IMAGES` file
naming the server and web images **by digest**, so a host that verified the archive pulls
exactly the images that release signed, with no cosign on the host. Each release also
carries GitHub build-provenance attestations (`actions/attest-build-provenance`) for every
asset and both images, buildx SBOM and max-mode provenance attestations on each image, and
the release notes name the commit and both image digests.

## Trust material

- **CLI (`hola`)**: verifies in-process (`@sigstore/verify`) against a snapshot of the
  Sigstore public-good `trusted_root.json` embedded in the binary
  (`packages/cli/src/lib/trust/sigstore-trusted-root.json`). No network is needed to
  verify: the bundle carries the Rekor inclusion proof and the root carries the Fulcio and
  Rekor keys. Override with `HOLA_SIGSTORE_TRUSTED_ROOT=<path to trusted_root.json>`.
- **`cli-install.sh`**: uses `cosign verify-blob` when cosign is on `PATH` (cosign fetches
  its own root through TUF).
- **Server**: `cosign verify` (v3.1.6, shipped in the server image, checksum-verified at
  build time; the same version signs in CI) fetches the Sigstore root through TUF.

**Refreshing the embedded snapshot** (release checklist, before tagging):

```bash
curl -fsSL https://raw.githubusercontent.com/sigstore/root-signing/main/targets/trusted_root.json \
  -o packages/cli/src/lib/trust/sigstore-trusted-root.json
cd packages/cli && npx vitest run src/__tests__/release-verify.test.ts   # fixtures still verify
```

Commit the change in its own pull request; the diff is the review.

**Staleness check (hola#651).** `.github/workflows/sigstore-trusted-root.yml` compares the
snapshot with upstream every week (and on any pull request that touches it). It is
report-only: on drift it opens, or updates in place, one tracking issue titled "Refresh the
CLI embedded Sigstore trusted root" that names each added, removed or changed CA, log and
timestamp authority; it never writes the file or commits. Run the same check locally:

```bash
bun run --cwd packages/release trusted-root                       # exit 0 current, 1 drift, 2 could not compare
bun run --cwd packages/release trusted-root --upstream <file|https-url> --report <out.md>
```

A failed fetch, or a document that is not a trusted root, exits 2 and fails the scheduled
run; it is never reported as current. Formatting-only differences are not drift.

## Rotation

- **Signing identity**: nothing to rotate; every certificate is minted per run. A change
  of workflow file name or repository changes the identity and is a code change to the
  constants above (plus the docs), shipped in a release before the new identity signs.
- **Sigstore CA / Rekor key rotation**: when the embedded snapshot does not cover the CA
  that issued a certificate, the CLI reports **`unverifiable`** ("could not be evaluated
  with the available trust material"), never `failed`. Recover by installing a newer CLI
  with `cli-install.sh` (which verifies with cosign/TUF) or by pointing
  `HOLA_SIGSTORE_TRUSTED_ROOT` at a current `trusted_root.json`. The server follows TUF
  and needs nothing.

## Offline and availability behaviour

| Situation | CLI | Server |
|---|---|---|
| No network to Sigstore | verifies (embedded root) | `unverifiable` (TUF/Rekor unreachable) |
| GitHub release unreachable | the download itself fails | n/a |
| Registry unreachable | n/a | `unverifiable` |

`unverifiable` is never treated as success and never as proof of tampering.

## Policies

**CLI** (`hola bootstrap`, `hola update`, self-update): `required` by default, so only
`verified` proceeds.

- **`failed` is always fatal, with no override**: a checksum mismatch, a bad signature,
  the wrong identity or issuer.
- `unsigned` (a legacy release without `SHA256SUMS`, e.g. `cli-v0.10.0`) and
  `unverifiable` refuse unless the operator passes `--allow-unverified` on that one
  invocation. The flag prints exactly what was not verified. It is a flag only: there is
  no environment variable or config file that turns it on.
- The Compose archive is checked twice: the CLI verifies `SHA256SUMS` locally, and the
  fetch command on the host checks the archive's SHA-256 **before** `tar x` (exit 44 on
  mismatch, 45 when the host has no SHA-256 tool).

**`cli-install.sh`**: the checksum is required whenever the release publishes
`SHA256SUMS`. The signature is checked when cosign is installed (a failure is fatal);
without cosign it says plainly that only integrity, not origin, was checked.
`HOLA_VERIFY=signature` makes the signature mandatory. A legacy release (`SHA256SUMS`
answers 404) is refused unless `HOLA_ALLOW_UNSIGNED=1`, and always under
`HOLA_VERIFY=signature`; any other failure to fetch `SHA256SUMS` is fatal, never read as
"unsigned". The release tag must be `cli-v<semver>`, and every asset is fetched from that
tag's release URL. Building from source happens only with `--from-source`, never as
a fallback.

**Server** (`HOLA_SIGNATURE_POLICY`): `none` attempts nothing and records `unverifiable`
("not attempted"); `optional` verifies and reports, never blocks; `required` installs only
`verified`. **Unset** (the default), the policy is per source: `required` for the official
catalog, `optional` for custom sources and install-by-ref. **Set**, the value applies to
every source, so an operator whose host cannot reach Sigstore can set `optional`. An
unknown value is treated as `required` for every source. The verdict
(`verified` / `unsigned` / `unverifiable`) is recorded on the release at install time and
shown on the deployment API, the dashboard and `hola show` / `hola deployments`, together
with which trust root produced it, the effective policy and whether it was the default or
the operator's setting (`policySource`), and a "trust changed since recorded" flag. A
refusal (`SIGNATURE_VERIFICATION_FAILED`) names the policy, where it came from, and how to
override it. See
`docs/OPERATIONS.md#bundle-signature-verification`.

## Catalog supply-chain attestations

Spec 023 (readiness tasks 05 and 26). Beside its signature, each official bundle published
by the attesting workflow carries statements about the images it runs.

**Status on 2026-12-22:** no published bundle carries these attestations yet
(`docs/release/artifact-trust.json` reads 0 SBOM and 0 scan attestations across 37
references). The publish workflow change is in try-hola/apps and is not merged; nothing has
been attested or verified against Sigstore.

| Attestation | predicateType (cosign `--type`) | Count | Content |
|---|---|---|---|
| SBOM | `https://spdx.dev/Document` (`spdxjson`) | one per image and platform | the SPDX document Trivy produced, named after the digest-pinned image reference |
| Scan summary | `https://cosign.sigstore.dev/attestation/vuln/v1` (`vuln`) | one per bundle | scanner and database identity, advisory counts per image and platform, waivers in effect, the gate result |

**Subject and identity.** The subject is the bundle manifest digest, the same one the
signature covers. The identity and issuer are exactly the bundle signature's (table above),
including the rule that the pre-release pattern never verifies a stable version.

**Publish gate.** A fixable CRITICAL advisory without a current waiver stops the publish.
Waivers are reviewed entries in try-hola/apps `security/waivers.json`: one advisory in one
image repository, with a reason, an owner and an expiry of at most 90 days.

**Grandfathering.** Official bundles published before attestations cannot be expected to
carry them. They are listed, by reference, version and digest, in
`packages/shared/src/supply-chain-grandfathered.ts`, which is generated by
`bun run --cwd packages/release supply-chain grandfather --catalog <apps>/catalog.json` and
never edited by hand. A reference is grandfathered only while its digest matches. The list
was regenerated after the apps workflow merged (try-hola/apps 611cd06, 2026-12-23) and never
grows after the first Hola release that ships it.

**What the server does** (`HOLA_SIGNATURE_POLICY`, the same setting and default as for
signatures):

| Bundle | `required` | `optional` | `none` |
|---|---|---|---|
| Official, not grandfathered | both attestations must be `verified`, otherwise `SUPPLY_CHAIN_VERIFICATION_FAILED` | installs; the verdicts are recorded and a warning logged | nothing checked |
| Official, grandfathered | installs; attestations are verified and shown when present | same | nothing checked |
| Custom source or install-by-ref | never refused for missing attestations (the signature policy is unchanged); verdicts are recorded when operator trust is configured | same | nothing checked |

Each verdict is `verified`, `unsigned` (nothing the trust root accepts, or an image or
platform is not covered) or `unverifiable` (could not be checked). Counts are shown only
from a verified scan and an SBOM is downloadable only from a verified SBOM attestation, on
the dashboard, `hola show`, `hola app inspect <appId>` and `hola app sbom <deploymentId>`.
Verified documents are kept under `<data dir>/supply-chain/`. Images an operator adds with a
compose override are marked as not covered; they are not refused.

**By hand** (cosign, with access to Sigstore):

```bash
REF=ghcr.io/try-hola/<app>@sha256:<bundle digest>
ID=https://github.com/try-hola/apps/.github/workflows/build-and-publish.yml@refs/heads/main
ISS=https://token.actions.githubusercontent.com
cosign verify-attestation --type spdxjson --certificate-identity "$ID" --certificate-oidc-issuer "$ISS" "$REF" \
  | jq -r '.payload' | base64 -d | jq '{subject, name: .predicate.name}'
cosign verify-attestation --type vuln --certificate-identity "$ID" --certificate-oidc-issuer "$ISS" "$REF" \
  | jq -r '.payload' | base64 -d | jq '.predicate.scanner.result'
```

**Not attested:** the third-party images themselves (nothing is written to their
registries); the absence of vulnerabilities (a scan reports the advisories one database
snapshot knew at one time); grandfathered bundles unless they are backfilled.

## Superseded vulnerable versions

Spec 024. When a newer official catalog version fixes a vulnerability that an older version
ships under a waiver, Hola says so, and for a known-exploited finding refuses new installs.

**Where "fixed by" comes from.** Hola compares two **verified** scan summaries (above): the
candidate version's and that of the newest version eligible on the candidate's channel that
this Hola can run (a stable candidate is compared only with stable versions). A waived
CRITICAL or HIGH finding of the candidate is fixed when the newer summary neither reports it as
fixable nor waives it. Only summaries verified against the official trust root count; the
catalog index only says which versions exist. Custom catalogs, install-by-ref of other
registries and grandfathered or unattested versions are not assessed (an official-namespace
install-by-ref from the app's own catalog repository is assessed like the catalog version its tag
names).

**Where "known exploited" comes from.** The scan summary may carry a `kev` record (contract
amendment A2): which of the ids it considers the reviewed snapshot of CISA's Known Exploited
Vulnerabilities catalog, committed in try-hola/apps, lists. A finding is known exploited when
the candidate's or the fixing version's record lists it. Without a record the text says the
status was **not recorded** — never "not exploited". A snapshot older than 30 days is shown as
dated; nothing changes with age. A waiver marked `notAffected` (a VEX justification) is never
warned about.

| Rule | Install, or upgrade to an explicit older version | Rollback |
|---|---|---|
| 1. Superseded | refused with `409 SUPERSEDED_VERSION` naming the fixed version, unless confirmed (`--allow-superseded`, `allowSuperseded`, the dashboard checkbox) | never refused: a warning in the response, the job record and the log |
| 2. Known exploited | refused with `409 SUPERSEDED_EXPLOITED`, even when confirmed, unless the server's operator (a principal with `manage:system`) overrides (`--allow-exploited`, `allowExploited`); anyone else gets `403` | never refused: a warning, as above |
| Fixed version cannot be verified | `unverified`: confirmation required, never a refusal | warning |

Every confirmation and override is recorded on the release (`supersession`: kind, who, when,
the assessment) and logged at warning level with the advisory ids. The check adds no network
dependency: it reuses the catalog version-detail pull, its cache and its timeouts, and runs
only when the candidate has applicable waived findings and a newer eligible version exists.

**Rule 3 — the update notice.** The update check (`GET /api/deployments/:id/update-check`,
`hola show`, the dashboard detail) reports `fixesWaivedFindings` when the offered update fixes a
waived finding of the installed release, or `unverified` when it cannot tell. The result is
stored with both versions; the deployment list (API and `hola deployments`) and detail show it while they
still match. Nothing is updated automatically.

**Rollout.** The apps builder emits `notAffected` and `kev` only with its switch on
(`SUPERSESSION_DATA`, off by default); turn it on only after a Hola release that accepts
amendment A2 is the oldest one the official catalog supports. Until then rules 1 and 3 work from
verified summaries and rule 2 has no data: findings read "not recorded".

**Not covered:** a finding listed as exploited after the newer version was attested; versions
that are not in the official catalog; an install-by-ref pinned by digest alone (no tag names its
version); vulnerabilities no summary reports.

## Official versus custom catalogs

- The **official** source (`hola`, refs under `ghcr.io/try-hola/`) carries the built-in
  trust root above. Operator settings cannot replace that root. With
  `HOLA_SIGNATURE_POLICY` unset its bundles must verify (`required`); an explicit
  `HOLA_SIGNATURE_POLICY` is the one way to lower that, and it lowers it for every source.
- **Custom** sources and install-by-ref get **no built-in trust**. Only an
  operator-configured `HOLA_SIGNATURE_TRUST_*` applies (key, exact identity + issuer, or
  an anchored `HOLA_SIGNATURE_TRUST_IDENTITY_REGEXP` + issuer); without one the verdict is
  `unverifiable`, which `required` refuses.

The Settings page states each source's trust root. The "first-party" badge is a
provenance label, not a signature claim.

## Safe upgrade from a legacy (unsigned) CLI

`cli-v0.10.0` and earlier verify nothing, so `hola update` from them runs the old,
unverifying self-update once. The safe path is to **reinstall with the installer**, which
verifies the new binary before it runs:

```bash
curl -fsSL https://raw.githubusercontent.com/try-hola/hola/main/cli-install.sh | sh
```

From the first signed CLI on, every forward path (bootstrap of its own version,
self-update, update of the Compose archive) verifies. Going back to an unsigned release
(for example a qualification baseline) needs `--allow-unverified` (`bin/vm-qualify
--allow-unverified`).

## Release order (first signed catalog and compatible server)

1. Merge the try-hola/apps hardening change. New publishes from then on are signed.
2. A maintainer runs the apps `build-and-publish` workflow by `workflow_dispatch` (empty
   package = all). Every existing version is an identical-bytes no-op that is signed with
   the `main` identity, which backfills stable and pre-release entries alike.
3. Cut the first hola release containing spec 013. It ships cosign, the official trust
   root and the verdict surface, and it is itself signed.
4. Check: `bun run --cwd packages/release artifacts check --catalog <apps>/catalog.json`
   reports every ref signed and anonymously pullable.

A server older than step 3 does not check official bundles; a step-3 server pointed at a
catalog that skipped step 2 shows those bundles as `unsigned`. From the release that makes
`required` the official default (spec 013 clarification, 2026-12-20), such a bundle is
refused unless the operator sets `HOLA_SIGNATURE_POLICY=optional`. Steps 1 and 2 are
observed (32 of 36 references signed on 2026-12-20); the official versions still unsigned
are listed in the status at the top of this page.

**Testing publication**: RC and stable publication, immutability and catalog regeneration
must be exercised in a **disposable namespace** (a fork with its own GHCR namespace), never
by releasing to production to test. That run is a recorded blocker until a maintainer
authorises it.

## Verify by hand

```bash
V=0.12.0   # the version
gh release download cli-v$V -R try-hola/hola -p 'SHA256SUMS*' -p "hola-linux-x64"
cosign verify-blob SHA256SUMS --bundle SHA256SUMS.sigstore.json \
  --certificate-identity "https://github.com/try-hola/hola/.github/workflows/cli-release.yml@refs/tags/cli-v$V" \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com
sha256sum -c --ignore-missing SHA256SUMS

cosign verify ghcr.io/try-hola/server@sha256:<digest from the release notes> \
  --certificate-identity "https://github.com/try-hola/hola/.github/workflows/cli-release.yml@refs/tags/cli-v$V" \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com

cosign verify ghcr.io/try-hola/<app>:<stable version> \
  --certificate-identity https://github.com/try-hola/apps/.github/workflows/build-and-publish.yml@refs/heads/main \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com

gh attestation verify hola-linux-x64 -R try-hola/hola
gh attestation verify oci://ghcr.io/try-hola/server@sha256:<digest> -R try-hola/hola
```

## Immutable versions

- hola: the release workflow refuses a version whose image tag already exists, re-checks
  just before tagging, and refuses a GitHub release that already has assets. Assets are
  uploaded once, never overwritten. `:latest` moves only for a stable version; a stable tag
  must be on `main`.
- apps: `bin/push-oci-package.sh` builds the bundle into a local OCI layout and compares
  its digest with the remote `:<version>`: identical bytes are a no-op (and are signed),
  different bytes are refused. `:latest` moves only for a release version.

## Maintainer settings checklist (not verifiable from here)

These are repository or organisation settings. They are recorded as blockers in the
ledger (tasks 05 and 29) until a maintainer confirms each one.

- [ ] try-hola/hola: GitHub **immutable releases** enabled.
- [ ] try-hola/hola and try-hola/apps: default workflow token permission set to **read**
      (the governance `default-token-read-only` control reads it with admin access).
- [ ] try-hola/apps: a ruleset requiring a reviewed pull request on `main`, with a
      **bypass for the catalog-regeneration bot** (`github-actions[bot]`) so the
      automated `catalog.json` commit keeps working.
- [ ] try-hola/apps: required approving reviews; secret scanning and push protection.
- [ ] GHCR: `ghcr.io/try-hola/server`, `/web` and every app package **public**
      (anonymous pull is checked by `artifacts check`; visibility itself is a setting).
- [ ] GHCR: no maintainer token with `write:packages` beyond the workflows'.
