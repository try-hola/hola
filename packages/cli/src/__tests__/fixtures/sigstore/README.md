# Sigstore fixture

A REAL keyless Sigstore bundle, not a synthetic one: cosign v3.1.6's own release asset
`cosign_checksums.txt` and its bundle `cosign_checksums.txt.sigstore.json` (bundle v0.3),
downloaded from `github.com/sigstore/cosign/releases/tag/v3.1.6`.

- Signer identity: `keyless@projectsigstore.iam.gserviceaccount.com`
- Issuer: `https://accounts.google.com`

Tests verify it offline against `src/lib/trust/sigstore-trusted-root.json` and then tamper
with it (one appended byte, a wrong identity, a wrong issuer) to prove each failure path.
Hola's own release identity cannot be exercised with a fixture until the first signed hola
release exists (a recorded blocker).
