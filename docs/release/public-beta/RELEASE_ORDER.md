# Release order (draft)

> **Draft — awaiting owner approval; not a published release**

The order in which a candidate would be released, across both repositories. **No step below is
performed by the work that produced this draft.** Each step needs the owner's explicit approval
at the moment it is taken; none is automated.

<!-- candidate:begin -->

_Generated from `docs/release/candidate.json` by `decision render`; do not edit._

| Field | Value |
| --- | --- |
| Version | not chosen |
| Tag to be created | none (candidate version not chosen by the owner) |
| Platform commit | `3fddb4eae17da7987ba62e069b62c9d3de0b6e21` |
| Catalog commit | `08949990ea68e16e620d9189185183aff62ad862` |
| Artifacts built | 0 of 7 |
| Catalog bundles | 34 (digests resolved: 34) |
| Last verified | 2026-12-15 |
| Fingerprint | `9e4dc47341e6f23c510e7638916ddeaf2f25a5036553f5892a1208804b0031a0` |
| Frozen | no |

Not frozen because:

- tagToBe is null: candidate version not chosen by the owner
- 7 artifact(s) notBuilt: no release has been built from this commit

<!-- candidate:end -->

Two computed decisions govern this order ([README](../README.md#candidate-preview-and-gono-go)):
the **release decision** ([GO_NO_GO.md](../GO_NO_GO.md)) for steps 1 to 5, and the
**announcement decision** ([ANNOUNCE_GO_NO_GO.md](../ANNOUNCE_GO_NO_GO.md)) for steps 6 and 7.
The announcement decision includes everything the release decision needs, plus the external
preview, the website and announcement consistency, and MCP as a supported feature. A release can
therefore be published while MCP is experimental and off by default, and announced only later.

The signing and publication detail is in
[Artifact trust: release order](../ARTIFACT_TRUST.md#release-order-first-signed-catalog-and-compatible-server).

| Step | Repository | Artifact | Precondition | Owner approval |
|---|---|---|---|---|
| 1. Platform | `try-hola/hola` | tag, CLI binaries, Compose archive, `SHA256SUMS` | The candidate record is frozen on a published pre-release (`buildTag`); a real-host qualification report for that pre-release tag and commit says QUALIFIED; the release decision is GO. The tag goes on the `chore(release)` bump commit whose parent is the frozen commit and whose only change is the version bump | Required to create the tag |
| 2. Images | `try-hola/hola` | server and web images on GHCR | Step 1 built them from the tagged commit; their signatures and the signed `SHA256SUMS` verify against the release tag's identity | Required (publication) |
| 3. Catalog bundles | `try-hola/apps` | signed OCI bundles and `catalog.json` | The apps repository is at the commit named in the record; bundles are signed | Required to run the publish workflow |
| 4. Installer | `try-hola/hola` | `cli-install.sh` and the README pin | Steps 1 to 3 verified from a clean machine | Required to change the documented install |
| 5. Documentation | `try-hola/hola` | release notes, handbook and host matrix | They match the candidate block | Required to publish the notes |
| 6. Site | the website repository | release-specific install call to action | The announcement decision is GO; the site is built (deferred to the get2know.io redesign) | Required |
| 7. Announcement | community channels | announcement, invitation, community post | The announcement decision is GO for the build being announced; steps 1 to 6 are done; the private drafts are reviewed | Required, per channel |

Re-run `bun run --cwd packages/release decision check` between steps. Changing any ref in the
candidate record changes its fingerprint and discards the evidence bound to the old one.

**The stable build is a rebuild, not the qualified bits.** The release workflow builds the
stable tag from scratch: the version is compiled into the CLI and written into the package
files, so the tag cannot go on the pre-release's commit, and the images and archives get new
digests. What step 1 holds the stable build to is the narrowest difference the current workflow
allows: the qualified commit plus the version bump, verified signatures and checksums under the
release tag's identity, and the same image scans. Promoting the pre-release's artifacts by digest
instead of rebuilding them would remove that difference; it needs a release-workflow change, and
is a proposal, not part of this order.

**Proposals, not decisions:** MCP ships as a supported feature in the next minor release, and the
announcement is of that build; the 5 to 10 person external preview runs on that build.
