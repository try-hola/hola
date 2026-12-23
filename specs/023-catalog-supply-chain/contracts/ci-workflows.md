# Contract: try-hola/apps workflows

All new actions pinned to full commit SHAs with the version in a comment; every new job declares its permissions; the workflow-level default stays `permissions: {}` (`build-and-publish.yml:62`). User-controlled values reach shell only through `env:` (spec 013 FR-025). Checked by Hola's workflow lint (`packages/release/src/workflows/lint.ts`) through the governance check.

## `build-and-publish.yml` changes

| Job | Trigger | Permissions | New behaviour |
|---|---|---|---|
| `supply-chain-check` (NEW) | `pull_request`, changed packages (matrix from `detect-changes`) | `contents: read` | install Trivy (checksummed), resolve DB digest, enumerate, SBOM + scan, `validate-waivers`, gate; job summary table (severity × total × fixable per image/platform). Runs for fork PRs too (read-only, no secrets). |
| `supply-chain-perturbation` (NEW) | `pull_request` touching `bin/**`, `security/**`, `schemas/**` or the workflow | `contents: read` | scans `bin/fixtures/supply-chain/perturbation/compose.yaml` (an end-of-life base image pinned by digest, `docker.io/library/alpine:3.10.0@sha256:ca1c944a…`, measured 2026-12-22 with 3 fixable CRITICAL findings — research.md) and **asserts the gate exits non-zero** naming a fixable CRITICAL; also asserts an expired-waiver fixture fails `validate-waivers`. |
| `validate-catalog` (existing) | `pull_request` | `contents: read` | + `node bin/validate-waivers.mjs`, `node --test bin/*.test.mjs` for the new modules, `bash bin/supply-chain.selftest.sh` (rendered vs line-parsed image lists agree for every bundle; every image digest-pinned). |
| `build-and-publish` (existing) | push `main`, PR pre-release, dispatch on `main` | unchanged (`contents: read`, `packages: write`, `id-token: write`, `attestations: write`) | before publish: enumerate → SBOM+scan → gate; after sign: attest + verify-attestation self-check ([attestations.md](./attestations.md)); upload `scan-summary-<app>` artifact. Upstream signatures verified when declared. |
| `build-catalog` (existing) | push `main`, dispatch on `main` | unchanged (`contents: write`, `packages: read`) + `actions: read` only if needed to download artifacts | download `scan-summary-*` artifacts → write `qualification/<app>.json#security` → `validate-qualification` + `validate-catalog` → existing commit loop (now also adds `qualification/*.json`; OPEN-3). |

## `supply-chain-rescan.yml` (NEW)

- `on: schedule: '37 3 * * 1'` and `workflow_dispatch` (runs only on `main`). `permissions: {}`.
- `rescan` (`contents: read`, `packages: read`): for each reference in `catalog.json` (`versions[]` and `gatedVersions[]`), `oras pull` the bundle anonymously (ORAS 1.2.3), enumerate, scan (DB resolved once per run), `validate-waivers` (expired → job fails visibly), upload reports.
- `report` (`issues: write` only; needs `rescan`, runs `if: always()` when reports exist): `node bin/rescan-report.mjs --reports <dir> --waivers security/waivers.json --issues <json from gh api>` prints a plan of `create | update | close | reopen` actions; a thin shell loop applies them with `gh api`. Never touches packages, tags, attestations or files.
- Issue contract: label `supply-chain-rescan`; title `Supply-chain rescan: <app>`; body = per reference (version, digest), per image/platform the unwaived fixable CRITICAL and HIGH advisory ids and counts, the DB snapshot and scan time, and a fixed sentence: "This is an automated report of known advisories in pinned third-party images. Published bundles are not changed by this report." No exploit narrative, no severity editorialising.
