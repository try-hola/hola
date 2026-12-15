# Evidence: anonymous GHCR access and signature presence (T055)

- **Date**: 2026-12-15 (`checkedAt` 2026-12-15T01:46:20Z)
- **Command**: `bun run --cwd packages/release artifacts check --catalog <apps worktree>/catalog.json`
  (apps `main` at `8e8a129`)
- **Method**: anonymous only. For each reference: `GET https://ghcr.io/token?scope=repository:<repo>:pull`
  with no credentials, `HEAD` the manifest, then look for a cosign signature on the digest via
  the `sha256-<hex>.sig` tag (`HEAD`), the OCI referrers API (`GET`) and the referrers
  fallback tag `sha256-<hex>` (`HEAD`). No other verb, no token of ours.
- **Output**: `docs/release/artifact-trust.json`

| | Count |
|---|---|
| References checked (every `catalog.json` ref + `server:latest` + `web:latest`) | 26 |
| Anonymously pullable (manifest HEAD 200) | 26 |
| Signed (any of the three mechanisms) | **0** |

- `ghcr.io/try-hola/server:latest` → `sha256:2b1c26aef26516cc5abab579ea25eb2e38d4a78ddb781083a7612a6efea2c65a`
  and `web:latest` → `sha256:4ba0d8d8a447cb47a1559ea19e416db473c980b07f08d172fb4b5245b86c93ac`,
  equal to `:0.10.0` (the latest stable; an earlier read-only probe the same day confirmed
  rc.18 did not move `:latest`).
- GHCR answers **404 for the referrers API** on every digest. cosign v3 therefore falls back
  to the referrers tag schema on GHCR, which is why the check also probes `sha256-<hex>`.

**Reading**: anonymous pull works today for every official reference (the package
visibility itself is a maintainer setting and is not asserted here). Nothing is signed yet:
that is expected before the first signed release and the apps backfill
(`docs/release/ARTIFACT_TRUST.md`, release order), and it is a **blocker** for G05, not a pass.
Re-run the same command after the backfill; every reference should read `signed: true`.

Governance (same day, read-only, `governance check --repo try-hola/hola --repo try-hola/apps`):
`actions-pinned` is **present** for try-hola/hola `main` (6 workflows) and **absent** for
try-hola/apps `main` (14 tag-pinned uses across 3 workflows, fixed by the apps PR of this
spec); `default-token-read-only` is **unverifiable** for both (HTTP 403: the setting needs
admin access) and is a maintainer-verification blocker.
