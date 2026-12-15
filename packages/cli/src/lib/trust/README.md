# CLI trust material (spec 013)

- `identities.ts` — the release signing identity and issuer. Quoted verbatim in
  `docs/release/ARTIFACT_TRUST.md`; change both together.
- `sigstore-trusted-root.json` — a snapshot of the Sigstore public-good
  `trusted_root.json` (`sigstore/root-signing`, `targets/trusted_root.json`), imported as
  JSON so `bun build --compile` embeds it. It lets `hola` verify a release's
  `SHA256SUMS.sigstore.json` offline. Override at run time with
  `HOLA_SIGSTORE_TRUSTED_ROOT=<path>`.

Refresh it before a release (procedure: `docs/release/ARTIFACT_TRUST.md`, "Trust
material") in its own reviewed pull request. A weekly report-only workflow
(`sigstore-trusted-root.yml`) opens a tracking issue when the snapshot drifts from
upstream; check by hand with `bun run --cwd packages/release trusted-root`. A stale snapshot never yields a false
`verified`: a certificate from a CA it does not know reports `unverifiable`.
