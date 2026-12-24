# Release, support and security maintenance policy

> **Status: proposed. It awaits the owner's approval.** This page states the defaults the
> project proposes to commit to at the public beta. Until the owner approves it, the only
> commitments in force are those in [SECURITY.md](../../SECURITY.md). Each section says what
> is **current practice** (observable in the repository today) and what is **proposed**.

## Releases and tags

- **Current practice:** a release is a git tag `cli-vX.Y.Z` on `main`. Pushing the tag runs
  `.github/workflows/cli-release.yml`. That builds the CLI binaries (`linux-x64`, `linux-arm64`,
  `darwin-x64`, `darwin-arm64`), the server and web images (`linux/amd64`, `linux/arm64`),
  and the compose bundle, then signs `SHA256SUMS` with keyless Sigstore
  ([ARTIFACT_TRUST.md](ARTIFACT_TRUST.md)). That signing step is on `main` but no tag has
  run it yet, so no published release is signed
  ([#652](https://github.com/try-hola/hola/issues/652)). A tag with a suffix (`cli-vX.Y.Z-rc.N`) is a
  **pre-release**. `cli-install.sh` and `hola update` take the latest stable release unless
  told otherwise (`--prerelease`, `--ref`).
- **Bump, then tag.** A `chore(release): X.Y.Z` pull request first moves the version in
  `packages/cli/src/version.ts` and the `cli`, `compose`, `sdk`, `server` and `shared`
  `package.json` files. The tag goes on that PR's merge commit. The CLI compiles its version in
  and `hola bootstrap` installs `cli-v<that version>` by default, so a tag on unbumped code
  would publish a CLI that installs the previous release. `cli-release.yml` refuses such a tag
  before building anything (`bin/check-release-version`).
- **Current state (2026-12-15):** the latest stable release is `cli-v0.10.0` (2026-08-16).
  The latest pre-release is `cli-v0.11.0-rc.18` (2026-11-30). Specs 011–017 are merged to
  `main` but are **not in any tag**.
- **Proposed:** no fixed cadence. A stable release is cut when the release ledger
  ([LEDGER.md](LEDGER.md)) has no open blocker on a launch gate. Pre-releases are cut as
  needed to test candidates.

## What a pre-release means

A pre-release is a candidate for testing. It may change or break without notice, it gets no
security support once a newer pre-release or a stable release exists, and you should not
run it for data you cannot afford to lose. App release channels (stable and pre-release for
each catalog app) are a separate thing, described in
[ADR 0005](../adr/0005-release-channels.md).

## Supported versions

- **Current practice** ([SECURITY.md](../../SECURITY.md)): security fixes go to the latest
  release and to `main`. There are no long-term support branches.
- **Proposed:** the **latest stable** and the **latest pre-release** are supported. Security
  fixes ship as a new patch release on the latest stable line. Older versions are not
  patched: the fix is to update (`hola update`).

## Security maintenance

- **Current practice:** `bun audit` must report zero on `main`, enforced by
  `.github/workflows/audit.yml` ([DEPENDENCY_AUDIT.md](../DEPENDENCY_AUDIT.md)). Container
  images are scanned by `.github/workflows/image-scan.yml`.
- **Current practice, reporting** ([SECURITY.md](../../SECURITY.md#what-to-expect)): the
  maintainer acknowledges every private report within **7 days**. Once a report is
  confirmed, we share a plan for the fix; we do not promise a fix date. We follow a
  **90-day** coordinated-disclosure window: an advisory is published once a fix is
  available, and at the latest 90 days after the report unless the reporter and the
  maintainers agree otherwise.
- **Private reporting:** GitHub private vulnerability reporting is enabled on this
  repository (checked 2026-12-24, [GOVERNANCE.md](GOVERNANCE.md)).

## Breaking changes

- **Current practice:** none is promised. Breaking changes have been documented as "upgrade
  notes" in [OPERATIONS.md](../OPERATIONS.md#upgrade).
- **Proposed:** while Hola is `0.x`, a breaking change can come in any minor release
  (`0.Y.0`). It must be listed under **Breaking** in [CHANGELOG.md](../../CHANGELOG.md),
  with an upgrade note and the action to take. `hola update` must keep working from the
  previous stable release to the next one. Removing an API route, CLI command or manifest
  field takes a deprecation notice in at least one earlier release where possible.
- **Interfaces this covers:** the CLI, the HTTP API (`/api/openapi.json`), the app manifest
  and catalog format, and the capability contracts (`auth@1`, `backup@1`, `restore@1`,
  `push@1`, `container-logs@1`). A contract changes incompatibly only through a new version
  (`@2`). Packages marked `"private": true` (for example `@hola/sdk`) are not covered.

## Changelog

Every release gets an entry in [CHANGELOG.md](../../CHANGELOG.md). The GitHub release notes
for each tag are generated from pull request titles.
