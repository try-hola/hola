# Verify and install the public-beta candidate (draft)

> **Draft — awaiting owner approval; not a published release**

How an operator would check and install the candidate once the owner publishes it. Nothing
below can be followed today: no candidate tag exists yet.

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

## 1. Verify what you downloaded

Signatures, checksums and provenance are checked by hand with the commands in
[Artifact trust: verify by hand](../ARTIFACT_TRUST.md#verify-by-hand), using the tag from the
candidate block above and the checksums and digests recorded in
[`candidate.json`](../candidate.json). Do not install an artifact whose verification
fails. A release that has no signed `SHA256SUMS` cannot be verified; that is the current state
of every published release ([hola#652](https://github.com/try-hola/hola/issues/652)).

## 2. Install

1. Install the `hola` command-line tool from the candidate's release assets, the same way the
   [README](../../../README.md#install-the-cli) describes, but for the candidate tag in the
   block above rather than the latest release.
2. Run `hola bootstrap` against the host, then open the dashboard it prints. The
   [quickstart](../../quickstart.md) is the single set of steps for a first install.
3. Run `hola doctor` if anything looks wrong; it checks the host and writes a bundle with
   secrets removed.

## Known gaps in the install path

- The README currently installs from the `main` branch's installer, not from a pinned tag.
  Pinning the documented install to the qualified tag is a step in the
  [release order](RELEASE_ORDER.md), taken only after the owner approves.
- The installer refuses a release that has no signed checksum file and names the opt-in. That
  refusal stays until the first signed release exists
  ([hola#695](https://github.com/try-hola/hola/issues/695)).
