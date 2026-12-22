# Quickstart walk, hola side (2026-12-22)

Branch `023-catalog-supply-chain` on `e623696`, before commit. Authoring container: Bun 1.3.14,
Docker available, no cosign, Sigstore hosts blocked.

| Step | Result | Notes |
|---|---|---|
| A (apps, hermetic) | NOT RUN here | try-hola/apps side; recorded by that change |
| B (apps, live scan) | NOT RUN here | try-hola/apps side; recorded by that change |
| C (apps, attestation) | NOT RUN | needs a CI publish with Sigstore |
| D1 server supply-chain suites | passed | part of `bun run test` |
| D2 shared coercer and grandfather freeze | passed | part of `bun run test` |
| D3 artifacts check v2 | passed | release package, 462 pass |
| D4 web and CLI | passed | web 598, CLI 849 pass and 6 skipped |
| D5 full gate | passed | lint, typecheck, format check, test (server 4553), build, `bun audit`, 15 `bin` selftests |
| E1 real `verify-attestation` | NOT RUN | needs Sigstore and an attested pre-release; `supply-chain.it.ts` skips visibly |
| E2 live artifacts check | passed (presence only) | 37 refs, 35 signed, 0 attested, 35 grandfathered; rerun after the apps merge |
| F screenshots | NOT RUN | not requested for this change |

## Other records

- Workflow lint over the try-hola/apps worktree's `.github/workflows` (`--id-token build-and-publish.yml`):
  4 workflows, 0 findings. That tree was still being edited, so rerun it on the final apps diff.
- The scan-summary coercer accepts the output of the apps builder (`summaryImage` and `finalize` in
  `bin/supply-chain-scan.mjs`), checked with a synthetic Trivy report.
- Launch claims: no launch claim added (`docs/launch/claims.json` unchanged).
