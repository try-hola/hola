# Quickstart: validating the catalog supply chain

**Feature**: `023-catalog-supply-chain` | Contracts: [attestations](./contracts/attestations.md), [scan-summary](./contracts/scan-summary.md), [waivers](./contracts/waivers.md), [hola-surfaces](./contracts/hola-surfaces.md), [artifact-trust-v2](./contracts/artifact-trust-v2.md), [ci-workflows](./contracts/ci-workflows.md)

Each scenario names where it can run. **Here** = the authoring container (Docker, `ghcr.io`, `mirror.gcr.io` reachable; Sigstore, `lscr.io` blocked). **CI** = GitHub Actions. Anything marked CI-only is recorded NOT RUN until a CI run proves it.

## Prerequisites

- try-hola/apps checkout on `023-catalog-supply-chain`; Node 26, `jq`, Docker with Compose.
- try-hola/hola checkout on `023-catalog-supply-chain`; Bun 1.3.14.
- Trivy 0.70.0: `bash bin/lib/trivy.sh install` (verifies the tarball SHA-256 from research R1) — or, here, the `mirror.gcr.io/aquasec/trivy:0.70.0` image with the proxy CA mounted.

## A. apps — hermetic (here and CI)

1. `node bin/validate-waivers.mjs` → exit 0 on the committed (empty) file; `node --test bin/validate-waivers.test.mjs` → every rule in [waivers.md](./contracts/waivers.md) has a failing fixture, including an expired waiver.
2. `node --test bin/lib/bundle-images.test.mjs` and `bash bin/supply-chain.selftest.sh` → all 32 bundles enumerate (73 services), every image digest-pinned; an unpinned-image fixture and a `build:` fixture fail naming app, service and image; rendered and line-parsed image lists agree.
3. `node --test bin/scan-gate.test.mjs` → fixture reports: fixable CRITICAL without waiver = fail; with a valid waiver = pass and the waiver listed; expired waiver = fail; HIGH-only = pass with warning; unfixed CRITICAL = pass.
4. `node --test bin/scan-summary.test.mjs` → a summary built from fixture reports validates against `schemas/scan-summary.schema.json`.
5. `node --test bin/rescan-report.test.mjs` → new finding ⇒ `create`; existing open issue ⇒ `update`; clean ⇒ `close`; closed + finding returns ⇒ `reopen`; waived-only ⇒ no action.
6. `node bin/validate-qualification.mjs` and `bash bin/validate-qualification.selftest.sh` → records without a `security` block still pass; a block with a wrong image set fails; a stale version warns.

## B. apps — live scan and perturbation (here, CI)

1. `node bin/supply-chain-scan.mjs --app dozzle --out /tmp/sc` → one SPDX file and one Trivy report per image-platform, `scan-summary.json` naming Trivy 0.70.0 and the DB digest; the gate passes (fixable HIGH only, measured 2026-12-22).
2. `node bin/supply-chain-scan.mjs --compose bin/fixtures/supply-chain/perturbation/compose.yaml --out /tmp/sc-p` → **exit non-zero**, naming the fixable CRITICAL advisories of the pinned end-of-life image.

## C. apps — attestation (CI only; NOT RUN here)

On a same-repository pre-release PR (publishes without moving `latest`) or a merge to `main` (owner approval):

1. The `build-and-publish` job log shows: gate pass → publish → sign → N× `cosign attest --type spdxjson` → `cosign attest --type vuln` → `verify-attestation` self-check passes with the exact identity.
2. By hand: the two commands in [attestations.md § Hand verification](./contracts/attestations.md#hand-verification-documented-in-both-repos) return the SBOM `name`s and the scan summary.
3. `build-catalog` commits `qualification/<app>.json#security` matching the job artifact.

## D. hola — hermetic (here and CI)

1. `bun --cwd packages/server test src/__tests__/bundles/supply-chain-*.test.ts` → for each of `sbom` and `scan`: `verified`, `unsigned` (missing; foreign identity; coverage gap), `unverifiable` (cosign missing; registry unreachable; unparseable) × policy `required` / `optional` / `none` × official / grandfathered / custom source / install-by-ref. `required` + official + not grandfathered + not verified ⇒ `SUPPLY_CHAIN_VERIFICATION_FAILED`; `optional` ⇒ installs, record non-verified; grandfathered ⇒ installs, `grandfathered: true`; custom ⇒ never refused. Cache-hit reuse only with matching digest + trust fingerprint.
2. `bun --cwd packages/server test src/__tests__/shared/supply-chain-*.test.ts` → `coerceScanSummary` drops malformed input; grandfather list freeze test passes.
3. `bun run test:release` → artifacts check v2 against stubbed referrers (each predicate-type combination, grandfathered refs listed, coverage math).
4. `bun run test:web` and `bun run test:cli` → `SupplyChainPanel` states (verified, not verified, could not be checked, grandfathered, not recorded, trust changed, uncovered image); `hola show` / `hola app inspect` text and `--json`; `hola app sbom` writes the served bytes.
5. Full gate: `bun run typecheck && bun run lint && bun run test && bun run build && bun audit`.

## E. hola — live (CI; NOT RUN here)

1. Docker-gated `packages/server/src/__tests__/integration/supply-chain.it.ts` against a real attested pre-release bundle: real cosign 3.1.6 verifies both types; tampering the trust identity yields `unsigned`.
2. `bun run --cwd packages/release artifacts check --catalog <apps>/catalog.json` (anonymous; runnable here for presence) → `attestations` counts per ref, grandfathered refs listed, `coverage` 100% for post-cutoff refs once (C) has run.

## F. Screenshots for the PR (here, with stubs)

Dev server with a stubbed bundle service returning a verified record, a non-verified record and a grandfathered record; capture the install-wizard Summary panel and the deployment detail panel in each state.
