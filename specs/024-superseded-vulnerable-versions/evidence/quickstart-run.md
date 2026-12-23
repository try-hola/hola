# Quickstart run — spec 024 (2026-12-23)

| Step | Result |
|---|---|
| hola: `bun test` shared supersession + A2 coercer + `src/__tests__/supersession` (server) | passed — 81 tests, 5 files |
| hola: CLI `npx vitest run src/__tests__/supersession.test.ts` | passed — 13 tests |
| hola: web `npx vitest run src/__tests__/components/SupersessionNotice.test.tsx` | passed — 5 tests |
| apps: `node --test bin/*.test.mjs bin/lib/*.test.mjs` | passed — 110 tests |
| apps: `kev-snapshot.mjs refresh --feed <fixture>` then `check` | passed (synthetic fixture feed, 3 ids) |
| Scenarios 1–5 (install refused/confirmed, exploited refused/override, non-operator 403, rollback warning in response + job payload + log, update notice and its projection, unverified fixed version) | covered by `supersession-service.test.ts` and `override-route.test.ts`, passing |
| Scenario 6 (tampering) | malformed `kev`/`notAffected` drop the summary (coercer tests); an index listing a newer version without a verified summary yields `unverified` → confirmation, never a refusal (service test); an unknown `notAffected` is rejected by the apps validator and schema |
| Scenario 7 (apps finalize off byte-identical; on carries fields; on without valid snapshot fails) | passed (`scan-summary.test.mjs`) |

## Gates (hola)

`bun run lint` (0 errors; 1 pre-existing warning in `ChannelPill.tsx`), `bun run typecheck`,
`format` + `format:check`, full `bun run test` (server 4638 pass; web 606 pass; CLI 865 pass,
6 skipped; release 463 pass), `docs check` (0 issues), `launch claims check` (0 issues),
`ledger check` (ok) — all passed.

## Gates (apps)

`npm run format:check`; `node --test bin/*.test.mjs bin/lib/*.test.mjs` (110 pass); selftests
`validators`, `validate-qualification`, `build-catalog`, `supply-chain`, `push-oci-package`,
`lib/trivy` (all OK); validators `validate-waivers`, `check-docs`, `check-declarations`,
`validate-qualification` (31 records), `validate-catalog` (31 apps) — all passed.

## NOT RUN

- `bin/pilot-bundles.selftest.sh` (needs Docker; another session holds it).
- Docker-gated integration suites (`*.it.ts`), same reason.
- `kev-snapshot.mjs refresh` against the live CISA feed: the host was refused by this
  environment's network policy, so no real snapshot is committed (try-hola/apps#317).
- A live publish with `--supersession-data on` (needs the owner's switch and Sigstore; try-hola/apps#318).
