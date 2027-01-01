# Operator handbook

This handbook covers the tasks you do after the first install: install, update, back up,
restore, move to a new host, rotate credentials, uninstall and troubleshoot. Each section
gives the short procedure and links to the reference section that explains it fully. The
reference sections are mostly in [OPERATIONS.md](OPERATIONS.md) and
[DISASTER_RECOVERY.md](DISASTER_RECOVERY.md).

It covers the code on `main` as of 2026-12-15. That code is merged but not tagged; the latest
tagged stable release is `cli-v0.10.0`. Several procedures have **not been run end to end on
a real host against this candidate**, and each one says so. Do not rely on an unverified
procedure for data you cannot afford to lose without trying it on a spare host first.

Commands with `--host user@host` run from your laptop over SSH. The other `hola` commands
talk to the server's API with the key saved by `hola bootstrap` or `hola credentials`.

## Install

Follow [Getting started](GETTING_STARTED.md), or the one-page [quickstart](quickstart.md).
In short:

```bash
curl -fsSL https://raw.githubusercontent.com/try-hola/hola/main/cli-install.sh | sh
hola bootstrap --host user@host
```

`hola bootstrap` installs a version-pinned release and verifies its signature. No published
release is signed yet ([#652](https://github.com/try-hola/hola/issues/652)); until one is, see
the note in [Getting started](GETTING_STARTED.md#2-install-the-cli-and-bootstrap-the-host).
The one-line `install.sh` in
OPERATIONS.md is a different path: it builds from source on the host and uses **no** signed
artifact (see the `install.sh` header and [ARTIFACT_TRUST.md](release/ARTIFACT_TRUST.md)).
Which host setups have been tested is in the [host support matrix](host-support.md).

## Update

```bash
hola update --host user@host --check   # report versions, change nothing
hola update --host user@host           # update the CLI, then the host to match
```

`hola update` keeps your `.env` and certificates. Before it changes anything, it takes a
pre-upgrade snapshot of `.env`, the certificate store and the `hola-data` volume. App data
is **not** in that snapshot unless you pass `--backup-app-data`. Details:
[OPERATIONS.md → Upgrade](OPERATIONS.md#upgrade).

When a release moves Authentik to a newer release line, `hola update` shows the steps it will
run and, at a terminal, asks first (`--yes` skips the question). It backs up the Authentik
database and volumes even with `--no-backup`, and single sign-on is down until the last step
finishes ([OPERATIONS.md → Upgrading Authentik](OPERATIONS.md#upgrading-authentik-release-line-stepping)).

To turn an app's optional services on or off after install, use
`hola profiles <deploymentId> --enable <key>` or `--disable <key>` (or the "Optional services"
card on the app's page). Turning one off stops and removes its containers and keeps its data
([ARCHITECTURE.md → Optional Compose profiles](ARCHITECTURE.md#optional-compose-profiles)).
An upgrade or rollback keeps the profiles you chose that the new release still has, turns off
(and removes the containers of) any it no longer has, and leaves profiles it adds **off**, even
ones marked default; the app's deployment log names them and the `hola profiles` command that
turns one on. The one exception: if the release moved a service that was already running behind
a new profile, that profile is turned on so the service keeps running.

To update a single app, use `hola upgrade <deploymentId>`. To go back, use
`hola rollback <deploymentId>`; add `--restore-data` to restore the app's pre-upgrade data
snapshot ([OPERATIONS.md](OPERATIONS.md#pre-upgrade-snapshots-and-data-aware-rollback)).
An upgrade keeps the settings you set. A setting the older release does not have is left out
while you are on it after a rollback, and your value comes back on the next upgrade to a release
that has the setting again (if that release still accepts it), instead of the new release's
default. Restoring an app without carrying its settings forward starts from the defaults.

## Backup

Hola has **three different kinds of backup**. Do not confuse them:

| What | Shipped? | How |
|---|---|---|
| **App data, through a backup provider** | Yes | Install the Backrest app from the catalog. It backs up apps that declare `backup@1`. The **Backups** page shows which apps are covered. See [App backups and coverage](OPERATIONS.md#app-backups-and-coverage). |
| **The Hola platform itself** (control-plane state, `.env`, certificates) | Manual only | Archive the `hola-data` volume, `.env` and `traefik/acme/acme.json` yourself ([OPERATIONS.md → Backup & restore](OPERATIONS.md#backup--restore)). `hola update` also writes a pre-upgrade snapshot, but only when you update. |
| **Scheduled platform backups, and restoring the platform from the dashboard** | **No** | Not implemented. |

Keep the platform copies **off the host**. If they live on the same disk, they go with it
([DISASTER_RECOVERY.md → Protecting the copies](DISASTER_RECOVERY.md#2-protecting-the-copies)).

## Restore

| Situation | Procedure |
|---|---|
| An app upgrade went wrong | `hola rollback <deploymentId> --restore-data` ([OPERATIONS.md](OPERATIONS.md#pre-upgrade-snapshots-and-data-aware-rollback)) |
| Reinstall an app with its data from the backup provider, or from a live copy | Restore-on-install ([OPERATIONS.md → Restore-on-install](OPERATIONS.md#restore-on-install)) |
| Rebuild the whole platform | The manual platform restore in [DISASTER_RECOVERY.md → Restoring the platform](DISASTER_RECOVERY.md#5-restoring-the-platform), then restore the apps ([§7](DISASTER_RECOVERY.md#7-restoring-the-apps)) |

**Not verified:** the full disaster-recovery drill on a VM has not been run
([DISASTER_RECOVERY.md §8](DISASTER_RECOVERY.md#8-verification-and-the-vm-drill-not-run)).

## Migrate to a new host

The CLI has no migrate command. Moving to a new host is the disaster-recovery procedure
run on purpose:

1. On the old host, make a platform backup (above) and confirm your backup provider holds
   recent snapshots of every app.
2. On the new host, install the **same Hola version** the backup came from. Pass
   `--ref cli-v<version>` to `hola bootstrap`.
3. Follow [DISASTER_RECOVERY.md](DISASTER_RECOVERY.md) sections 3 to 7: configuration and
   TLS, control-plane state, SSO, then the apps.
4. Point DNS at the new host, then update to a newer version if you want one.

**Not verified** end to end on a real host (see above).

## Credential rotation

| Credential | How to rotate | Verified? |
|---|---|---|
| Admin API key | Set a new `HOLA_API_KEY` in `.env`, then run `docker compose up -d server` in the install directory (`/opt/hola` by default). A plain `docker restart` does not re-read `.env`. If you never set `HOLA_API_KEY`, delete `/data/config/admin-api-key` in the `hola-data` volume and restart the `server` container: the server generates a new one. Then run `hola credentials --host user@host` to save it on your laptop. Changing the key ends every browser session opened with the old one. | Derived from the code (`packages/server/src/services/auth/api-key-config.ts`, `session-store.ts`). Not documented elsewhere and **not tested on a host**. |
| Browser sessions | In the dashboard, open the **Sessions** page under Settings (`/settings/sessions`). From the API: `GET` and `DELETE /api/auth/sessions` (all sessions) or `/api/auth/sessions/<id>` (one). Changing the admin key also ends them. | Unit tests: `packages/server/src/__tests__/auth/credential-boundaries.test.ts`, `packages/server/src/__tests__/auth/session-store.test.ts` and `packages/web/src/__tests__/pages/Sessions.test.tsx`. Not tested on a host. |
| SSO admin password | `hola credentials --host user@host` prints a new password-setup link ([OPERATIONS.md → Recovering access](OPERATIONS.md#recovering-access)). | Documented. |
| Traefik dashboard password | Edit `TRAEFIK_DASHBOARD_PASSWORD` in `.env`, then run `docker compose up -d server` in the install directory; a plain restart does not re-read `.env` ([OPERATIONS.md](OPERATIONS.md#the-traefik-dashboard-requires-a-credential)). | Documented. |
| Private registry credentials | `hola registry-cred rm <id>`, then `hola registry-cred add`. | Documented in `hola registry-cred --help`. |
| Tailscale credential (**experimental**) | `hola tailscale login <deploymentId>` ([TAILSCALE_INGRESS.md](TAILSCALE_INGRESS.md#supplying-a-new-credential)). | Never verified on a real tailnet. |
| DNS-01 provider credentials | — | **No documented procedure.** Gap. The keys live in `.env` and are used by Traefik. |
| Authentik bootstrap token and database password | — | **No documented procedure.** Gap. Do not change them by hand on a running install. |
| Release signing | Keyless Sigstore. There is no key to rotate ([ARTIFACT_TRUST.md → Rotation](release/ARTIFACT_TRUST.md#rotation)). | Documented. |

## Uninstall

Remove one app:

```bash
hola uninstall <deploymentId>
```

If the app cannot be stopped, uninstall refuses and keeps everything. `--force` removes it
anyway; read [OPERATIONS.md](OPERATIONS.md#uninstall-can-now-refuse--and-how-to-force-it)
before you use it.

Remove Hola from a host (**destructive**):

```bash
hola teardown --host user@host --dry-run      # see what would be removed
hola teardown --host user@host --keep-data    # remove containers, keep volumes and data
hola teardown --host user@host                # remove containers, volumes and data
```

`--images` also removes the Hola images. `--include-certs` also deletes the Let's Encrypt
certificates; they are kept by default so a reinstall does not hit Let's Encrypt's issuance
rate limits. Take a platform backup first.

## MCP (not shipped)

MCP aggregation is **not shipped**: it is off by default and no release supports it. This section
is for a maintainer or early tester who switches it on deliberately. Client forms are in
[mcp-clients.md](mcp-clients.md); settings are in
[OPERATIONS.md](OPERATIONS.md#mcp-gateway-settings-not-shipped).

- **Host gate and operator switch.** The host sets `HOLA_MCP_ENABLED=true` and the `mcp` Compose
  profile. With the host gate on and no operator switch recorded, MCP is on. `hola mcp disable`
  turns it off at once (the next request is refused) without editing `.env`; `hola mcp enable`
  turns it back on, or records the choice when it is already on. The switch can never turn MCP on
  while the host gate is off.
- **Private or public.** Exposure is private by default. `hola mcp exposure public
  --accept-public-exposure` is an explicit opt-in, refused when the auth mode is `none`.
- **Targets.** `hola mcp target list` shows each app endpoint, its state and the app's own state
  separately. An app takes part only after `hola mcp target enable <deploymentId> <endpointId>`,
  which is a consent and is separate from a profile grant. `hola mcp reconcile` asks for a gateway
  pass.
- **Profiles and exact tools.** A connection profile lists the tools each target allows. The default
  is an exact list: `hola mcp profile grant <id> <deploymentId>/<endpointId> --tools a,b`.
  `--all-tools --accept-all-tools-risk` is an explicit choice; it includes tools an app adds later
  and a review lists them. `hola mcp profile` is a connection profile, not a Compose profile
  (`hola profiles`).
- **Tokens.** `hola mcp token create <name> --profile <id>` shows the token once. `--token-file`
  writes it to a new owner-only file instead. `hola mcp token rotate <id>` stops the old token at
  once. Tokens expire (90 days by default, 365 at most) and `hola mcp token revoke <id>` stops the
  next request. "Last used" is updated about every two minutes, so it can lag.
- **OAuth bindings.** Under `authentik` auth, `hola mcp binding add <userUuid> --profile <id>`
  lets that user sign in with OAuth. Bindings are per user; there are no group bindings.
- **Listing.** `hola mcp tools list --token-file <path>` lists what a credential can see through
  the real gateway; it warns about tool names over 64 characters. `hola mcp tools show` shows the
  stored observations and any all-tools review.
- **Audit.** `hola mcp audit` shows the last 2,000 control events; `--source decisions` shows the
  adapter's recent allow and refuse decisions. There is no tool-call view.
- **Doctor.** `hola doctor` has an `mcp` area with an action for each failing check, and the
  support bundle (`hola doctor --export`) has an `mcp` section of states and counts.
- **Upgrade and rollback.** One that changes what an endpoint declares withdraws it until it is
  consented again.
- **Restore.** A restore leaves MCP off, even if the host gate is on, and keeps the audit log. Enable
  it again deliberately and review profiles and tokens first.
- **Limits.** Concurrency, token deletion, network reach and unsupported features are listed in
  [OPERATIONS.md](OPERATIONS.md#mcp-gateway-settings-not-shipped).

## Troubleshoot

```bash
hola doctor                          # this machine and the server
hola doctor --host user@host         # also the host: memory, disk, ports, Docker
hola logs <deploymentId>             # one app's logs
hola doctor --export support.json    # a redacted support bundle, shown to you first
```

More: [Getting started → When something fails](GETTING_STARTED.md#when-something-fails),
[OPERATIONS.md → Troubleshooting](OPERATIONS.md#troubleshooting),
[restart recovery](OPERATIONS.md#restart-recovery). For help, see [SUPPORT.md](../SUPPORT.md).
