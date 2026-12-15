# Evidence: anchor reconciliation, 2026-12-15

The twelve anchors of readiness tasks 26/27/28/30, each read with its comments via
`gh api` on 2026-12-15. **Nothing was closed, labelled or commented on**: every
disposition below is a proposal for the maintainer. `propose-close` means the issue's
own acceptance is met by the evidence cited; `keep-open` means it is not (yet);
`blocked:<what>` means it cannot move until `<what>` happens.

Format per entry (data-model.md ReconciliationEntry): state as read, the issue's own
acceptance, evidence per bullet, disposition, notes.

## try-hola/apps#25 — Add app: Immich

- **State**: open, 0 comments.
- **Acceptance** (issue body): installs from the catalog; comes up healthy; reachable at
  `https://immich.<base>`; SSO login via Authentik works on web (ideally mobile); uploads
  persist across a restart.
- **Evidence**: shipped in apps PR #35 (merged 2026-06-22) — bundle, native-OIDC wiring
  incl. the mobile redirect. apps PR #221 (merged 2026-11-18): upgrade test on **local
  Docker, no VM** — admin login after upgrade, server/postgres/valkey healthy; ML
  container unhealthy in that sandbox, **ML not verified**; the PR itself asks for a VM
  upgrade test. No record of an Authentik SSO login, a mobile login, or upload
  persistence across a restart on a Hola host. Registry check 2026-12-15: images pinned
  and pullable; bundle 2.1.4 not yet published.
- **Disposition**: `keep-open`.
- **Notes**: closing needs the flagship scenarios in `apps:qualification/immich.json`
  (`upload-persists`, `sso-login`, `ml-search`) run on a VM.

## try-hola/apps#27 — Add app: Paperless-ngx

- **State**: open, 0 comments.
- **Acceptance**: installs; healthy at `https://paperless.<base>`; SSO login works; a
  document dropped in `consume/` is OCR'd and searchable; data persists across a restart.
- **Evidence**: shipped in apps PR #35 (forward-auth via trusted header). apps PR #190
  (merged 2026-10-29) mentions a `3.0.0-rc.1` "for a VM upgrade test from 2.0.6" with no
  recorded result. No recorded consume/OCR or restart-persistence check on a host.
- **Disposition**: `keep-open`.
- **Notes**: scenarios `consume-ocr`, `document-persists`, `sso-login` in
  `apps:qualification/paperless-ngx.json`.

## try-hola/apps#28 — Add app: Mealie

- **State**: open, 0 comments.
- **Acceptance**: installs; healthy at `https://mealie.<base>`; SSO login via Authentik
  works; recipes persist across a restart.
- **Evidence**: shipped in apps PR #35. apps PR #188 (merged 2026-10-29) was opened as
  "Draft — pending an SSO login check" for the 3.21 `email_verified` change, "being
  verified on a VM"; no result recorded in the PR. No recorded restart-persistence check.
- **Disposition**: `keep-open`.
- **Notes**: scenarios `sso-login`, `recipe-persists` in `apps:qualification/mealie.json`.

## try-hola/apps#33 — Add app: Apache Guacamole

- **State**: open, 0 comments.
- **Acceptance**: installs; healthy at `https://guacamole.<base>` (served at root); SSO
  login via Authentik works; a test RDP/VNC/SSH connection renders over websockets;
  connections/history persist across a restart.
- **Evidence**: shipped in apps PR #35. No recorded connection test or persistence check
  on a host. Registry check 2026-12-15: pass.
- **Disposition**: `keep-open`.

## try-hola/apps#34 — Add app: Ubuntu Desktop (webtop)

- **State**: open, 0 comments.
- **Acceptance**: installs; healthy; reachable only through the forward-auth gate;
  streamed desktop + clipboard work over websockets; `/config` persists across a restart;
  once hola#246 lands, two installs give two independent desktops.
- **Evidence**: shipped in apps PR #35; `multiInstance: true` set on webtop in apps commit
  28d5a36 (on `integration/specs-012-015`, not `main`). No recorded desktop/clipboard,
  persistence or two-install check on a host. Registry check 2026-12-15: `lscr.io`
  unreachable from this environment (blocked); bundle 1.1.5 not yet published.
- **Disposition**: `keep-open`.

## try-hola/apps#45 — Audit & annotate catalog bundles with upgrade-safety metadata

- **State**: open, 0 comments.
- **Acceptance**: per-app audit (datastore, version-skip rules, manual migrations,
  sidecar swaps), then the hola#284 Phase 0 metadata filled per app.
- **Evidence**: this spec records the audit for all 22 apps as `upgradeAudit` in
  `apps:qualification/<app>.json` (datastores, hazards H1–H8, metadata
  `complete|partial|none-needed|missing`, notes). Result: 0 `complete`, 14 `partial`,
  4 `missing` (actual-budget, calibre-web, running-man, vaultwarden), 4 `none-needed`
  (craft-apps, dozzle, tuxee, webtop). The fields
  for waypoints, no-downgrade and sidecar transforms do not exist yet (hola#284 Phase 0).
- **Disposition**: `keep-open`.
- **Notes**: the audit half is now recorded per app; the annotation half waits on
  hola#284 fields. Follow-up issue filed for the four `missing` bundles (see tasks.md T028).

## try-hola/apps#84 — PR-B2: vaultwarden + actual-budget URL defaults → `${HOLA_APP_HOST}`

- **State**: open, 0 comments.
- **Acceptance**: change the two defaults once a *released* Hola resolves
  `${HOLA_APP_HOST}` in `defaultEnv` values.
- **Evidence**: spec 015 implements the resolution (draft `resolvePlatformTokens`), but
  no Hola release contains it.
- **Disposition**: `blocked:a Hola release that resolves ${HOLA_APP_HOST} in defaultEnv`.
- **Notes**: both records carry an informational limitation `url-default-placeholder`.

## try-hola/apps#134 — postiz: backend dies on host boot

- **State**: open, 0 comments.
- **Acceptance** (implied): Postiz recovers after a host reboot without a manual restart.
- **Evidence**: hola spec 014 FR-033 adds a boot-time heal (one restart of an unhealthy
  app after a grace period); no real-host reboot evidence exists.
- **Disposition**: `keep-open`.
- **Notes**: Postiz is the one **Experimental** app — blocking limitation `boot-race` —
  until a reboot scenario passes on a VM.

## try-hola/apps#148 — Manifest schema rejects `multiInstance`

- **State**: open, 0 comments.
- **Acceptance**: `multiInstance` in `schemas/manifest.schema.json`; set on the apps that
  warrant it; `validate-manifest` passes with it on webtop; a second webtop install then
  succeeds without `--allow-multiple`.
- **Evidence**: apps commit 28d5a36 ("… multi-instance opt-ins", body `Closes #148`) adds
  the property and sets it on webtop; calibre-web also declares it. `node
  bin/validate-manifest.mjs` → OK for all 22 (2026-12-15). The commit is on
  `integration/specs-012-015`, not `main`, so GitHub has not closed the issue. The
  second-install half has no recorded host run.
- **Disposition**: `propose-close` when `integration/specs-012-015` merges to `main` (its
  own `Closes #148` will close it). The maintainer may want the second-install check on a
  VM first; the issue's schema half is met.

## try-hola/apps#161 — dozzle: no CPU/memory graphs

- **State**: open, 0 comments.
- **Acceptance**: a decision on whether `/containers/{id}/stats` joins the
  `container-logs@1` envelope (hola#547).
- **Evidence**: none — undecided.
- **Disposition**: `blocked:hola#547 decision`.
- **Notes**: Dozzle's record carries a `degraded` limitation `no-stats-graphs`;
  `docs/OPERATIONS.md` "Container logs" now says so.

## try-hola/hola#466 — auth@1 / push@1: server requires accepts, catalog treats it as implied

- **State**: open, 1 comment (2026-11-29, a data point: the warning fires for every plain
  forward-auth manifest).
- **Acceptance**: a decision (ADR 0004 territory) and one rule both sides implement.
- **Evidence**: none — undecided. This spec does not decide it (research R7).
- **Disposition**: `keep-open`.
- **Notes**: every official app with an SSO `auth` block carries an informational
  limitation `contract-rollup` naming #466; the qualification `auth` case is judged by
  the declared `auth` block whatever #466 decides.

## try-hola/hola#547 — container-logs@1: is `/containers/{id}/stats` in the envelope?

- **State**: open, 0 comments.
- **Acceptance**: a decision, then either widen the proxy allowlist or document the gap.
- **Evidence**: the gap is now documented (`docs/OPERATIONS.md`, Dozzle's record); the
  decision is not made.
- **Disposition**: `keep-open`.
