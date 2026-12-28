# Launch claims

<!-- Generated from claims.json by `bun run --cwd packages/release launch claims render`. Do not edit. -->

Every factual statement in launch material (the announcement, the articles, captions)
cites one of these claims as `[HC-NNN]`. Edit [claims.json](claims.json), then re-render.
Current ledger statuses: `bun run --cwd packages/release launch claims check`.

## Placeholders

| Placeholder | Value | Owner | Note |
|---|---|---|---|
| `{{HOLA_LANDING_URL}}` | _not set_ | prompt 09 | The landing page address. Undecided: the site and its host are prompt 09's decision (readiness task 41). Launch material writes {{HOLA_LANDING_URL}} and nothing else for it. |

## Capabilities (true on `main`; see each qualifier)

| ID | Claim | Qualifier | Sources | Ledger |
|---|---|---|---|---|
| HC-002 | Hola runs its supported workflow end to end (catalog, draft, validate, finalize, deploy, manage) through real Docker Compose and Traefik routing, with state that survives restarts. | the real-Docker release gate is still open | `README.md`<br>`docs/ARCHITECTURE.md#deployment-lifecycle` | task:13 |
| HC-003 | Every app is reached through one front door: Traefik terminates TLS and routes each app at `<app>.<base domain>`; apps publish no host ports. |  | `docs/ARCHITECTURE.md#request-topology-production-stack` | task:01 |
| HC-004 | Traefik runs no Docker provider and mounts no Docker socket; only the Hola server holds the socket. |  | `docs/ARCHITECTURE.md#request-topology-production-stack` | task:01 |
| HC-005 | The dashboard and its API share one origin: the web container serves the dashboard and forwards `/api` to the server. |  | `docs/ARCHITECTURE.md#request-topology-production-stack` | task:01 |
| HC-006 | By default each app runs on its own Docker network and no app container joins the platform network (`HOLA_APP_NETWORK_ISOLATION=enforce`). | on `main`, not in any release tag yet; ADR 0008 is accepted (2026-12-17) and its real-host validation is outstanding | `docs/ARCHITECTURE.md#request-topology-production-stack`<br>`docs/adr/0008-app-network-isolation.md` | task:01 |
| HC-007 | Single sign-on through a bundled Authentik is on by default; it covers the dashboard and each app through native OIDC, Traefik forward-auth or LDAP, depending on what the app supports. |  | `README.md#what-hola-does`<br>`docs/ARCHITECTURE.md#authentication` | task:21 |
| HC-008 | The CLI and the HTTP API authenticate with the admin API key, sent as a header. |  | `docs/ARCHITECTURE.md#authentication`<br>`docs/extending.md#drive-hola-from-scripts` | task:21 |
| HC-009 | Hola validates every Compose file against a policy and again at deploy time: it refuses host ports, host namespaces, host devices and added capabilities, requires pinned image tags, and a privileged service needs the operator's consent. |  | `docs/extending.md#apps-are-oci-bundles-described-by-a-manifest` | task:02 |
| HC-010 | Apps integrate with each other only through capability contracts the server defines: `auth@1`, `backup@1`, `restore@1`, `push@1` and `container-logs@1`. An app declares that it provides or accepts one. |  | `docs/extending.md#capability-contracts-how-apps-integrate`<br>`docs/adr/0004-capability-contracts.md` | task:03 |
| HC-011 | A manifest cannot invent a contract: a new contract needs a change to the Hola server. |  | `docs/adr/0004-capability-contracts.md#3-the-server-owns-a-contract-registry-contracts-are-server-defined-not-open` | task:03 |
| HC-012 | The operator consents at install time to any privilege a provider role brings (for example `hola install backrest --grant backup@1`). |  | `docs/extending.md#capability-contracts-how-apps-integrate`<br>`docs/adr/0004-capability-contracts.md#4-privilege-attaches-to-the-provider-role-gated-by-operator-consent-at-install` | task:03 |
| HC-013 | App data is backed up through a backup provider app from the catalog (Backrest, which provides `backup@1`); the Backups page shows which apps are covered, and a new install can restore from it. |  | `docs/operator-handbook.md#backup`<br>`docs/OPERATIONS.md#app-backups-and-coverage`<br>`docs/OPERATIONS.md#restore-on-install` | task:08 |
| HC-014 | A log collector such as Dozzle reads every app's logs through `container-logs@1`, via a read-only, redacting Docker proxy that withholds environment variables, command lines, host paths and port bindings; it never touches the Docker socket. |  | `docs/OPERATIONS.md#container-logs`<br>`docs/adr/0004-capability-contracts.md#12-container-logs1-the-first-app-provided-provisioned-contract` | task:04 |
| HC-016 | `hola update` updates the CLI and then the host, keeps `.env` and certificates, and first takes a pre-upgrade snapshot of `.env`, the certificate store and the platform data volume; app data is included only with `--backup-app-data`. |  | `docs/operator-handbook.md#update`<br>`docs/OPERATIONS.md#upgrade` | task:07 |
| HC-017 | An app upgrade can capture a pre-upgrade snapshot of the app's data, and `hola rollback <deployment> --restore-data` puts the data back as well as the containers. |  | `docs/operator-handbook.md#update`<br>`docs/OPERATIONS.md#pre-upgrade-snapshots-and-data-aware-rollback` | task:07 |
| HC-018 | A rollback across a one-way (data-migrating) upgrade is refused unless the operator chooses how to handle the data. |  | `docs/OPERATIONS.md#pre-upgrade-snapshots-and-data-aware-rollback` | task:07 |
| HC-019 | Each app follows a release channel (stable or pre-release), chosen per app. |  | `README.md#what-hola-does`<br>`docs/adr/0005-release-channels.md` | task:15 |
| HC-020 | A catalog app is an OCI bundle: a Compose file plus a `manifest.json` that declares parameters, routing, sign-on, contracts, elevated grants and the oldest Hola version it runs on (`minHolaVersion`). |  | `docs/extending.md#apps-are-oci-bundles-described-by-a-manifest`<br>`docs/ARCHITECTURE.md#platform-compatibility-minholaversion` | task:36 |
| HC-021 | You can add your own catalog source, limited to an allowlist of registries, or install one bundle directly by its OCI reference. |  | `docs/extending.md#install-from-your-own-catalog-or-by-reference` | task:36 |
| HC-024 | The official catalog lists 22 apps. | at try-hola/apps `2c055b9` | <https://github.com/try-hola/apps/blob/2c055b98f3f03cca6ca62926238e80c37f568d1f/catalog.json> | task:26 |
| HC-026 | Some catalog apps serve their own MCP endpoint (for example Hindsight and Omnigraph), which Hola routes like any other app endpoint, except that a fresh install of Omnigraph 0.2.0 or Hindsight 0.3.2 closes it by default. |  | `docs/extending.md#mcp-what-exists-and-what-does-not` | task:36 |
| HC-029 | With experimental Tailscale ingress, an opted-in app becomes its own Tailscale Service with its own private name, so a tailnet policy grant can name that app alone; it is off by default. | experimental; never verified on a real tailnet | `docs/TAILSCALE_INGRESS.md#what-it-is-and-is-not` | task:14 |
| HC-037 | The CLI installs with one line, `curl -fsSL https://raw.githubusercontent.com/try-hola/hola/main/cli-install.sh \| sh`, and `hola bootstrap --host user@host` sets up a server over SSH. | today it stops on every published release, none of which is signed, unless HOLA_ALLOW_UNSIGNED=1 is set (hola#695; see the signing limit) | `README.md#install-the-cli`<br>`docs/quickstart.md` | task:16 |
| HC-038 | A LAN-only install works without a public IP or port forwarding: DNS-01 (Route 53 or Cloudflare) issues a certificate every browser on the LAN trusts. |  | `docs/GETTING_STARTED.md#lan-only-without-a-public-ip-or-port-forwarding` | task:17 |
| HC-041 | `hola doctor` checks a host and names a fix for each problem; `hola doctor --export` writes a redacted support bundle. | on `main`, not in any release tag yet | `SUPPORT.md#before-you-ask` | task:22 |

## Stated limits (say these; never imply the opposite)

| ID | Claim | Qualifier | Sources | Ledger |
|---|---|---|---|---|
| HC-001 | Hola runs on one host you control, as Docker containers, for one trusted operator; it is not multi-tenant. |  | `docs/security/threat-model.md#scope-and-assumptions` | task:35 |
| HC-015 | Dozzle shows no CPU or memory graphs under Hola: container stats are outside the `container-logs@1` envelope (hola#547). |  | `docs/OPERATIONS.md#container-logs`<br><https://github.com/try-hola/hola/issues/547> | task:28 |
| HC-022 | Hola's own catalog has a built-in signature trust root; a custom source has none until you configure one, and its unverified bundles install with a warning under the default policy. |  | `docs/extending.md#install-from-your-own-catalog-or-by-reference` | task:36 |
| HC-025 | No catalog app is qualified `verified` yet: 21 are assessed `community` and 1 `experimental`. | at try-hola/apps `2c055b9` | <https://github.com/try-hola/apps/blob/2c055b98f3f03cca6ca62926238e80c37f568d1f/catalog.json> | task:27 |
| HC-027 | Hola's platform-wide MCP endpoint, which aggregates apps' tools (spec 002), is experimental and off by default; it is not shipped as a supported feature. |  | `README.md#what-hola-does`<br>`docs/extending.md#mcp-what-exists-and-what-does-not` | — |
| HC-028 | Private Tailscale ingress is experimental: it has never been verified on a real tailnet (hola#593). |  | `docs/TAILSCALE_INGRESS.md`<br><https://github.com/try-hola/hola/issues/593> | task:14 |
| HC-030 | Tailscale ingress is not authentication, and Hola does not manage your tailnet: it never defines Services, approves hosts or edits policy. |  | `docs/TAILSCALE_INGRESS.md#what-it-is-and-is-not` | task:14 |
| HC-031 | Hola has no notifications. |  | `README.md#what-hola-does`<br>`docs/quickstart.md#what-hola-does-not-do-yet` | — |
| HC-032 | Hola has no scheduled platform backups and no platform restore from the dashboard; backing up Hola itself is a manual procedure. |  | `docs/operator-handbook.md#backup` | — |
| HC-033 | The full disaster-recovery drill on a VM has not been run. |  | `docs/operator-handbook.md#restore` | task:11 |
| HC-034 | Hola is a public beta: the latest stable release is `cli-v0.10.0` and the latest pre-release is `cli-v0.11.0-rc.18`; work merged to `main` since then is in no release tag. | as of 2026-12-15 | `README.md`<br>`CHANGELOG.md` | task:15 |
| HC-035 | No release has passed qualification yet. |  | `docs/release/README.md#run-qualification-locally-and-in-ci` | gate:G02 |
| HC-036 | Release signing and verification exist in `hola bootstrap` and the CLI installer, but no published release is signed yet (hola#652), so the installer stops on unsigned releases (hola#695). | on `main`; the CLIs in cli-v0.10.0 and cli-v0.11.0-rc.18 predate it, and their `hola bootstrap` verifies nothing | `README.md#install-the-cli`<br><https://github.com/try-hola/hola/issues/652><br><https://github.com/try-hola/hola/issues/695><br>`docs/quickstart.md` | task:05 |
| HC-039 | The interfaces (CLI, API, manifest) carry no compatibility promise yet; the release and support policy is proposed and not yet approved. |  | `docs/extending.md`<br>`docs/release/POLICY.md` | task:37 |
| HC-040 | Tested server hosts are Ubuntu 24.04 x86_64 VMs; arm64 hosts are expected but untested, and Windows or macOS cannot be the server host. |  | `docs/host-support.md#the-server-host` | task:33 |
| HC-042 | Anyone with root on the host or access to its Docker daemon controls Hola and every app on it; catalog apps are semi-trusted. |  | `docs/security/threat-model.md#scope-and-assumptions` | task:35 |
| HC-043 | There is no community channel yet: it is on hold, the GitHub Discussions categories are not set up, and a channel such as Discord may come later. Feature and app requests go to issues; no chat account is needed. |  | `docs/community/discussions.md`<br>`SUPPORT.md` | task:44 |

## How the project works

| ID | Claim | Qualifier | Sources | Ledger |
|---|---|---|---|---|
| HC-023 | The manifest reference, contributor quickstart and review checklist for packaging an app live in the catalog repository. |  | <https://github.com/try-hola/apps/blob/main/docs/contributing/manifest-reference.md><br><https://github.com/try-hola/apps/blob/main/docs/contributing/quickstart.md><br><https://github.com/try-hola/apps/blob/main/docs/contributing/review-checklist.md> | task:30 |
| HC-044 | Vulnerabilities are never reported in public: they go through GitHub private vulnerability reporting. The maintainer acknowledges every report within 7 days, shares a plan for the fix once a report is confirmed without promising a fix date, and follows a 90-day coordinated-disclosure window. |  | `SECURITY.md#reporting-a-vulnerability`<br>`SECURITY.md#what-to-expect`<br>`docs/release/GOVERNANCE.md` | task:38 |
| HC-045 | Hola is maintained by a small team with no support contract and no guaranteed response times; the latest release and `main` are supported. |  | `SUPPORT.md`<br>`docs/release/POLICY.md#supported-versions` | task:37 |
| HC-046 | Contributions follow CONTRIBUTING.md; community conduct and moderation follow the community guidelines. |  | `CONTRIBUTING.md`<br>`docs/community/guidelines.md` | task:38 |
| HC-047 | Readiness for launch is tracked in a public evidence ledger, where an unresolved verification is a blocker, never a pass. |  | `docs/release/README.md`<br>`docs/release/LEDGER.md` | task:31 |
| HC-048 | Hola is open source under the GNU Affero General Public License v3. |  | `LICENSE`<br>`README.md#license` | task:39 |
| HC-049 | Launch screenshots, the install GIF and the demo are captured by `bin/vm-capture` from an exact qualified release tag on a disposable VM, and pass the sanitization check before use. | no capture has run yet: no release is qualified | `bin/vm-capture`<br>`docs/launch/README.md` | task:42 |

## Cut (never claim these)

| ID | Do not claim | Why | Drafts may not say |
|---|---|---|---|
| HC-090 | Install requires OrbStack (or only works there). | A historical wireframe. The Hola server runs on a Linux Docker host; see docs/host-support.md. | `OrbStack` |
| HC-091 | A `get.hola.sh` one-line installer. | Never existed. The installer is `cli-install.sh` in this repository. | `get.hola.sh` |
| HC-092 | A Hola backups screen where you set backup schedules. | Never shipped. Backups run through the Backrest app; the platform has no scheduled backups. | `backup schedule`, `schedule your backups`, `schedule backups` |
| HC-093 | A notifications centre. | Never shipped (see the no-notifications limit). | `notification centre`, `notification center`, `notifications centre`, `notifications center` |
| HC-094 | One-click install. | Installing takes the CLI, a bootstrap over SSH and an install wizard with checks; it is not one click. | `one-click`, `one click`, `1-click` |
| HC-095 | Single sign-on as a future "next act". | Outdated: single sign-on ships on `main` and is on by default. | `next act` |
| HC-096 | Capability contracts or release channels as "design only" or "proposed". | Outdated: both are implemented on `main`. | `design-only`, `design only` |
| HC-097 | A platform-wide MCP endpoint, gateway or hub, as shipped. | Not implemented (spec 002 is a draft); state the limit instead. | `MCP gateway`, `MCP hub` |
| HC-098 | Tailscale ingress as supported, stable or verified. | Experimental until the real-tailnet validation runs (hola#593). | `Tailscale is supported`, `supported Tailscale` |
