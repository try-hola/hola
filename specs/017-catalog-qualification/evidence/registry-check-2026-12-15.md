# Evidence: registry check, 2026-12-15

**Command** (try-hola/apps, branch `017-catalog-qualification`):
`node bin/check-registry.mjs --record 2026-12-15`

**Environment**: devcontainer (Linux), anonymous Docker Registry v2 API over HTTPS through
the session's egress proxy. No Docker daemon, no VM, no Proxmox, no tailnet.

**What it measures**: three of the fifteen qualification cases — `anonymous-pull` (the
published bundle and every image resolve without credentials), `image-pins` (every image is
`tag@sha256`), `architecture` (every image publishes `linux/amd64`; `linux/arm64` noted). It
appended one `registry-api` run to each of the 22 records in `apps:qualification/`; every
other case in that run is `not-run` (or `not-applicable` where the manifest makes it so),
with the reason. **No case was run on a Hola host, so no app is Verified.**

**Result**: 22 apps. `image-pins` pass 22/22. `anonymous-pull` pass 16, blocked 6 (below; webtop is blocked for both reasons).
`architecture` pass 20, blocked 2; two apps' images lack `linux/arm64` (omnigraph,
running-man — recorded as informational limitations). Levels after the run:
0 Verified, 21 Community, 1 Experimental (postiz, blocking limitation apps#134).
`node bin/validate-qualification.mjs` → `OK 22 qualification record(s): 0 verified, 21 community, 1 experimental`.

**Blocked, and why** (none is a failure of the app):

- `calibre-web`, `webtop`: `lscr.io` does not resolve from this environment (`ENOTFOUND`);
  their architecture case is blocked for the same reason. Re-run from a machine that can
  reach lscr.io.
- `gitea` (3.0.1), `immich` (2.1.4), `paperless-ngx` (3.0.4), `running-man` (0.1.5),
  `webtop` (1.1.5): the bundle version on apps `integration/specs-012-015` is not
  published yet — `catalog.json` there still lists 3.0.0, 2.1.3, 3.0.3, 0.1.4 and 1.1.4. CI
  publishes a bundle when it merges to `main`; re-run after that merge. Their images were
  all resolved and pinned, except webtop's, which are on lscr.io (above).

| App | Bundle | Bundle digest | anonymous-pull | image-pins | architecture | Level |
| --- | --- | --- | --- | --- | --- | --- |
| actual-budget | 1.3.3 | sha256:614a97904e97… | pass | pass | pass | community |
| backrest | 2.2.3 | sha256:659f4c17e3d2… | pass | pass | pass | community |
| calibre-web | 1.4.0 | sha256:baf318ec8afa… | blocked — lscr.io unreachable from this machine: ENOTFOUND | pass | blocked | community |
| craft-apps | 0.1.2 | sha256:79287bd7a337… | pass | pass | pass | community |
| dozzle | 0.1.2 | sha256:a91b4625e2a4… | pass | pass | pass | community |
| gitea | 3.0.1 | — | blocked — bundle 3.0.1 is not published yet (catalog.json publishes 3.0.0); CI publishes it on merge | pass | pass | community |
| guacamole | 2.0.4 | sha256:603b9967d972… | pass | pass | pass | community |
| hangar | 1.4.10 | sha256:1f87c56279e7… | pass | pass | pass | community |
| hindsight | 0.2.0 | sha256:181a1349d958… | pass | pass | pass | community |
| homepage | 1.4.3 | sha256:495a983799c4… | pass | pass | pass | community |
| immich | 2.1.4 | — | blocked — bundle 2.1.4 is not published yet (catalog.json publishes 2.1.3); CI publishes it on merge | pass | pass | community |
| mealie | 2.0.5 | sha256:ffd59aff3d45… | pass | pass | pass | community |
| n8n | 1.4.5 | sha256:b185813e6d03… | pass | pass | pass | community |
| omnigraph | 0.1.0 | sha256:9ff967f93184… | pass | pass | pass — all images publish linux/amd64; without linux/arm64: docker.io/modernrelay/omnigraph-server:v0.16.0 | community |
| paperless-ngx | 3.0.4 | — | blocked — bundle 3.0.4 is not published yet (catalog.json publishes 3.0.3); CI publishes it on merge | pass | pass | community |
| postiz | 2.2.2 | sha256:1763635936e9… | pass | pass | pass | experimental |
| remo | 0.10.2 | sha256:73be45c013a5… | pass | pass | pass | community |
| running-man | 0.1.5 | — | blocked — bundle 0.1.5 is not published yet (catalog.json publishes 0.1.4); CI publishes it on merge | pass | pass — all images publish linux/amd64; without linux/arm64: ghcr.io/get2knowio/running-man:0.1.6 | community |
| tuxee | 0.1.2 | sha256:9a7f3d11784b… | pass | pass | pass | community |
| uptime-kuma | 2.0.3 | sha256:ac2801c3029e… | pass | pass | pass | community |
| vaultwarden | 1.4.5 | sha256:2fa5293cf430… | pass | pass | pass | community |
| webtop | 1.1.5 | — | blocked — bundle 1.1.5 is not published yet (catalog.json publishes 1.1.4); CI publishes it on merge; lscr.io unreachable from this machine: ENOTFOUND | pass | blocked | community |
