# Quickstart: verifying spec 024

## Hermetic (both repos, no network)

```bash
# try-hola/hola (shared-module tests live with the server's, as for spec 023)
cd packages/server && bun test src/__tests__/shared/supersession.test.ts \
  src/__tests__/shared/supply-chain-coerce.test.ts src/__tests__/supersession
cd ../cli && npx vitest run src/__tests__/supersession.test.ts
cd ../web && npx vitest run src/__tests__/components/SupersessionNotice.test.tsx

# try-hola/apps
node --test bin/*.test.mjs bin/lib/*.test.mjs
node bin/kev-snapshot.mjs refresh --feed bin/fixtures/supply-chain/kev-feed.json --out "$TMPDIR/kev.json"
node bin/kev-snapshot.mjs check --file "$TMPDIR/kev.json"
```

## Scenarios to read in the tests

1. Candidate 1.0.0 with waived X, stable 1.1.0 without X → draft `supersession.status = superseded`; install without `allowSuperseded` → 409 `SUPERSEDED_VERSION`; with → 201 and `release.supersession.kind = confirmed`.
2. Same with `kev.exploited = [X]` in either summary → 409 `SUPERSEDED_EXPLOITED`; `allowExploited` by a non-operator → 403; by an operator → installed, warn log, `exploited-override` recorded.
3. Rollback onto 1.0.0 → 202 with `supersession` warning, job payload carries it.
4. Update check on 1.0.0 with target 1.1.0 → `fixesWaivedFindings`; list shows the notice afterwards; changing the installed version hides it.
5. Fixed version unverifiable (pull fails, or scan verdict not verified) → `unverified`, confirmation required, never refusal.
6. Tampering: a catalog index listing an extra version, a summary with a malformed `kev`, a waiver with an unknown `notAffected` → never turns refusal into warning/silence or warning into refusal.
7. apps: `finalize` with the switch off is byte-identical; with it on carries `notAffected` and `kev`; on with a missing/invalid snapshot fails.

## NOT RUN here

- Live publish with `--supersession-data on` (needs an owner-approved merge and Sigstore).
- `bin/kev-snapshot.mjs refresh` against the live CISA feed, if the host is unreachable from the authoring environment.
- Docker-gated integration suites (`*.it.ts`) — another session holds Docker.
