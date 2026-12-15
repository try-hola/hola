# Quickstart: validating 013

All commands run from the repository root with Bun 1.3.14. Nothing here tags, publishes or changes settings.

## Hermetic (default gate)
```bash
bun run lint && bun run typecheck && bun run test && bun run build
for t in $(find bin -name '*.selftest.sh'); do bash "$t" || echo "FAIL $t"; done
bun audit                     # must report 0 advisories
```
Key suites:
- `packages/cli/src/__tests__/release-verify.test.ts`: uses the real cosign v3.1.6 bundle fixture and the committed trusted root. Covers the positive case, tamper, wrong SAN, wrong issuer, a missing list (`unsigned`), a missing bundle (`unverifiable`), and checksum mismatch.
- `self-update.test.ts` and `bundle-fetch` tests: the old binary is untouched on every non-verified path; the remote command checks the hash before `tar`.
- `packages/server/src/__tests__/bundles/signature-trust-sources.test.ts`: official versus operator versus none; the rc pattern accepted only for pre-releases; `fromCache`; `trustChanged`.
- web `DeploymentDetail.signature.test.tsx` and CLI `show`/`deployments` tests: the vocabulary table in `contracts/api-deployment-signature.md`.
- `packages/release`: the new governance controls and `artifacts check`, against stubs.

## Compiled-binary verification (SC-002)
Run `packages/cli/scripts/verify-compiled.sh`. It compiles a tiny entry that imports `lib/release-verify.ts`, then runs it against the committed fixtures and expects `verified`, `failed`, `failed` and `failed` for the genuine, tampered, wrong-identity and wrong-issuer cases. It is not part of the default gate, because a compile takes about 95 MB and a few seconds. The output is recorded in `evidence/compiled-verify.md`.

## Runtime-closure reproduction (SC-007, no Docker)
`specs/013-artifact-trust-publishing/evidence/runtime-closure.md` records:
- the temp-dir reproduction of the runtime stage;
- `bun run start` reaching a healthy `/healthz`;
- the devDependency scan.

## Read-only evidence
```bash
bun run --cwd packages/release governance check --repo try-hola/hola --repo try-hola/apps
bun run --cwd packages/release artifacts check --catalog <path-to-apps>/catalog.json
bun run --cwd packages/release ledger render
```

## try-hola/apps
```bash
bash bin/push-oci-package.selftest.sh
node bin/validate-manifest.mjs && node bin/validate-catalog.mjs
```

## Blocked here (recorded in the ledger)
- A real release run, which produces the signatures, SBOMs, provenance and scans that "positive verification against actual produced artifacts" needs.
- A real apps publish and the backfill signing.
- `docker build` plus the HEALTHCHECK, and a VM install/verify/uninstall pass.
- Non-production rc and stable publication.
- Every settings-only control.
