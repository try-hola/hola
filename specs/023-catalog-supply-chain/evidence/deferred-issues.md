# Deferred work to file (T065-T069)

Searched 2026-12-22 (all issue titles, open and closed, both repositories). No issue was created:
the implementing session had read-only GitHub access.

| Task | Repository | Title to file | Existing issue |
|---|---|---|---|
| T065 | try-hola/apps | Backfill SBOM and scan attestations for grandfathered catalog bundles | none |
| T066 | try-hola/hola | Host-wide supply-chain summary on the dashboard | none (#650, closed, is the signature summary) |
| T067 | try-hola/apps | Declare and verify upstream signing identities for publishers that sign their images | none |
| T068 | try-hola/apps | Measure SBOM attestation size limits on the largest bundles | none; file only if CI shows a limit is approached |
| T069 | try-hola/hola | Open blockers: real `verify-attestation` against Sigstore, grandfather list regeneration after the apps merge, branch-protection exception for `qualification/*.json` | related: #652 (G05 blocker), #552 (image scanning in CI) |

The T069 blockers are also recorded in `docs/release/ledger.json` (tasks 05 and 26).
