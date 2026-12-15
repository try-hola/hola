# Evidence — release verification inside a compiled CLI binary (SC-002)

- **Date**: 2026-12-15
- **Environment**: Linux container, Bun 1.3.14, no Docker. Network was not used: the trusted root is the snapshot embedded at build time.
- **Command**: `packages/cli/scripts/verify-compiled.sh`
- **Subject**: the real keyless Sigstore bundle of cosign v3.1.6's `cosign_checksums.txt`, committed under `packages/cli/src/__tests__/fixtures/sigstore/`. This is the same bundle format (v0.3, Fulcio certificate, Rekor inclusion proof) that `cosign sign-blob --bundle` produces for a hola `SHA256SUMS`.
- **Result**: passed, 4 of 4 cases as expected.

```
compiled: 91M
PASS  genuine: verified (expected verified) — SHA256SUMS signed by keyless@projectsigstore.iam.gserviceaccount.com
PASS  tampered (+1 byte): failed (expected failed) — SHA256SUMS signature is invalid (SIGNATURE_ERROR): signature verification failed
PASS  unexpected identity (hola release): failed (expected failed) — SHA256SUMS is not signed by the expected identity https://github.com/try-hola/hola/.github/workflows/cli-release.yml@refs/tags/cli-v0.12.0 (
PASS  unexpected issuer (GitHub Actions): failed (expected failed) — SHA256SUMS is not signed by the expected identity keyless@projectsigstore.iam.gserviceaccount.com (issuer https://token.actions.githubuserco
```

## What this does NOT prove

The positive case uses the Sigstore project's identity, not hola's. No hola release has been signed yet. Verifying the first real hola release, signed by `https://github.com/try-hola/hola/.github/workflows/cli-release.yml@refs/tags/cli-v<version>`, is a BLOCKER (ledger task 05) until a maintainer runs the first signed release.
