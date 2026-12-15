# Quickstart: validating spec 017

## try-hola/apps (`/home/user/apps-wt/017`)

```bash
node bin/validate-manifest.mjs                 # unchanged, all 22 OK
node bin/validate-qualification.mjs            # 22 records, 0 errors, 0 verified
bash bin/validate-qualification.selftest.sh    # every broken copy rejected
node --test bin/check-registry.test.mjs        # stubbed registry flow
node bin/check-registry.mjs --json > /tmp/reg.json   # live: ghcr.io + Docker Hub; lscr.io blocked
CATALOG_PRERELEASES=skip bash bin/build-catalog.sh try-hola /tmp/catalog.json && node bin/validate-catalog.mjs /tmp/catalog.json
bash bin/build-catalog.selftest.sh && bash bin/validators.selftest.sh
node bin/check-docs.mjs                        # README table + schema reference in sync
# Contributor path (exactly what docs/contributing/quickstart.md prints):
node bin/validate-manifest.mjs examples/hello-hola/src/manifest.json
node bin/validate-qualification.mjs --record examples/hello-hola/qualification.json --bundle examples/hello-hola
```

Expected: all exit 0; `catalog.json` has `qualification` on 22 apps; levels: Experimental for postiz, all others Community (see records); 0 Verified.

## try-hola/hola (`/home/user/hola-wt/017`)

```bash
export PATH=/tmp/claude-0/s/319889414945/scratchpad/bun1314/node_modules/.bin:$PATH
bun --cwd packages/server test src/__tests__/catalog/catalog-qualification.test.ts
cd packages/web && npx vitest run src/__tests__/components/QualificationBadge.test.tsx; cd -
cd packages/cli && npx vitest run src/__tests__/catalog.test.ts; cd -
bash bin/lib/qualification-row.selftest.sh
bin/vm-catalog-test --dry-run --apps gitea --qualification-out /tmp/rows && jq . /tmp/rows/gitea.json   # every case not-run, kind dry-run
bun run --cwd packages/release ledger check
bun run lint && bun run typecheck && bun run test && bun run build
```

## Not runnable here (recorded as blockers)

`bin/vm-catalog-test --lifecycle --qualification-out …` on Proxmox; per-flagship scenarios (SSO logins, backup/restore, Immich upload/ML, Paperless OCR, Backrest restore, Omnigraph over a tailnet).
