# Disaster recovery: rebuilding Hola on a replacement host

This runbook brings a Hola host back on **new hardware** after the old one is
lost: the platform, its single sign-on, and the apps with their data. It is the
procedure behind readiness task 11 (spec 014, #499).

> **Status: written, not yet drilled.** The end-to-end drill on disposable
> Proxmox VMs (section 8) has **not been run**. Until it has, the RPO/RTO table
> in section 9 holds no measured values, and this runbook is a plan, not
> evidence. The open item is recorded in `docs/release/ledger.json`
> (task 11). Never rehearse it against a production host.

## 1. What has to survive the host

Everything Hola needs lives in five places. A backup that is missing any of
them is a partial recovery.

| # | What | Where on the old host | Holds secrets? | How it comes back |
|---|------|-----------------------|----------------|-------------------|
| 1 | **Control-plane state**: deployments, releases, the active-release pointer, routing, drafts, jobs DB, admin API key | `hola_hola-data` Docker volume (mounted at `/data`; layout in [OPERATIONS.md § Data layout](OPERATIONS.md#data-layout)) | yes (`config/admin-api-key`, registry credentials) | volume archive (section 5) |
| 2 | **Stack configuration** | `<stack>/.env` (see "The stack directory" below) | yes (API key if pinned, Authentik secret key, Authentik database password, SMTP, DNS-01 tokens) | copied file |
| 3 | **TLS state** | `<stack>/traefik/acme/acme.json` | yes (ACME account key, certificate private keys) | copied file, mode `0600` |
| 4 | **SSO**: Authentik's database and media | `hola_authentik-postgres`, `hola_authentik-media`, `hola_authentik-templates`, `hola_authentik-certs` volumes | yes (user password hashes, OIDC client secrets, signing keys) | database dump + volume archives, or re-provisioning (section 6) |
| 5 | **App data and app environment records** | `HOLA_APPS_BIND_ROOT` (default `/srv/hola/apps`): each app's data root `<root>/<deploymentId>/` and its environment record `<root>/.hola/<deploymentId>/env.json` | yes (database passwords, app secrets, generated credentials) | the app backup provider (section 4), or a filesystem copy |

**The stack directory (`<stack>`)** is where the Compose files, `.env` and
`scripts/` live. It depends on how the host was set up:

| Set up with | `<stack>` |
|-------------|-----------|
| `hola bootstrap` (the documented install, [GETTING_STARTED.md](GETTING_STARTED.md)) | the install directory itself, `--dir`, default `/opt/hola` |
| `install.sh` (from source) | `$HOLA_HOME/packages/compose`, default `/opt/hola/packages/compose` |

Restore onto the same layout the backup came from, or move the files to the
matching place in the other layout. The commands below write `$STACK` for it.

**Volume names carry the Compose project prefix.** `.env` sets
`COMPOSE_PROJECT_NAME=hola`, so the volume the Compose file calls `hola-data` is
`hola_hola-data` on the host, and likewise for the Authentik volumes. Check with
`docker volume ls` before restoring: `docker run -v hola-data:…` with the bare
name silently creates a new, empty volume and restores into that.

**The env record location is owned by spec 012.** This runbook assumes the
current path `<HOLA_APPS_BIND_ROOT>/.hola/<deploymentId>/env.json` (`0600` file
in a `0700` directory). If spec 012 moves it, section 1 row 5 and section 5
step 4 must follow; nothing else here depends on the exact path.

Pre-upgrade snapshots (`/data/deployments/<id>/snapshots/`) travel inside
row 1. They are local rollback points, not off-host backups: they die with the
host unless row 1 is copied off it.

## 2. Protecting the copies

Every row above holds secrets. The off-host copies are therefore as sensitive
as the host itself.

- **Encrypt at rest, off the host.** The supported path is the backup provider
  (Backrest over restic), whose repository is encrypted with a password Hola
  never holds. For rows 1–4, which the provider does not capture, encrypt the
  archive before it leaves the host, e.g. `age -r <recipient>` or
  `gpg --symmetric`, and store it beside the provider's repository.
- **Keep the keys elsewhere.** The restic repository password and the archive
  decryption key must be stored **off** both the old host and the backup
  target, e.g. in a password manager. Losing them makes the backup unreadable.
  Hola cannot recover them for you.
- **Restore with tight permissions.** `.env` and `acme.json` go back as `0600`
  owned by the operator; app env records as `0600` in `0700` directories.
  Never paste their contents into tickets or chat. Never commit them.
- **Pre-upgrade snapshot archives** are written `0600` in `0700` directories
  (spec 014 FR-022). An archive restored by hand must keep those modes.

## 3. Order of recovery

The order matters. Each step depends on the one before it.

1. **Prepare a fresh host** (Docker, Compose v2, git, DNS for the same domains).
2. **Recover the backup provider first** (section 4), or take the alternate
   path. Without it, no app data comes back.
3. **Restore the platform** (section 5): `.env`, `acme.json`, `hola-data`.
4. **Restore or re-provision SSO** (section 6).
5. **Restore the apps** (section 7).
6. **Verify** (section 8).

## 4. Recovering the backup provider

Hola brokers backups but does not perform them (ADR 0004). App data lives in
the provider's repository, so the provider has to come back before any app can.
Restoring the provider from one of its own captures is circular, which is why
the provider is installed fresh ([OPERATIONS.md § Restoring onto a fresh host](OPERATIONS.md#restoring-onto-a-fresh-host-disaster-recovery)).

**Primary path: a fresh Backrest pointed at the existing repository.**

1. On the new host, after the platform is up (section 5), install Backrest from
   the catalog and grant its `backup@1` / restore consent.
2. In Backrest, add the **existing** repository (same URI, same credentials for
   the storage backend) and enter the **repository password**.
3. Confirm Backrest lists snapshots from before the loss. If it lists none,
   stop: the wrong repository or password was given, and the next step would
   install empty apps.

**Alternate path: the restic CLI, without Backrest.** Use this when the
catalog, the provider bundle, or Backrest itself is unavailable.

```bash
export RESTIC_REPOSITORY=<repository URI>
export RESTIC_PASSWORD_FILE=<file holding the repository password, 0600>
restic snapshots                                   # confirm the history is there
restic restore <snapshot-id> --target /tmp/hola-restore --include /srv/hola/apps/<deploymentId>
```

Then copy the restored tree into the new app's data root by hand (section 7,
alternate path). This path does not go through Hola's restore-on-install, so
the version-skew checks it performs are on you.

## 5. Restoring the platform

```bash
# 1. Install the same Hola version the backup came from (not newer):
#    an upgrade and a restore at the same time cannot tell which one broke.
#    Use the same layout as the old host (section 1, "The stack directory").
hola bootstrap --ref <tag>        # STACK=/opt/hola
#   or, from source: curl -fsSL https://raw.githubusercontent.com/try-hola/hola/main/install.sh | sh
#                                   STACK=/opt/hola/packages/compose
cd "$STACK" && ./scripts/down.sh

# 2. Configuration and TLS state
install -m 600 <backup>/.env .env
install -m 600 <backup>/acme.json traefik/acme/acme.json

# 3. Control-plane state: replace the fresh, empty volume (note the hola_ prefix)
docker run --rm -v hola_hola-data:/data -v <backup-dir>:/backup alpine \
  sh -c 'find /data -mindepth 1 -delete && tar xzf /backup/hola-data.tgz -C /data'

# 4. The fresh host's identity database was initialised with the NEW host's
#    AUTHENTIK_PG_PASS; the .env just restored carries the OLD one. Drop the
#    empty database volume so it is initialised again, with the restored
#    password, on the next start. (It holds nothing yet; section 6 fills it.)
docker volume rm hola_authentik-postgres

# 5. App environment records (path owned by spec 012, see section 1)
sudo install -d -m 700 /srv/hola/apps/.hola
sudo cp -a <backup>/apps-env/. /srv/hola/apps/.hola/   # keeps 0600 / 0700

./scripts/up.sh
```

Start and stop the stack with `./scripts/up.sh` and `./scripts/down.sh`, not a
bare `docker compose`: the scripts add the overlay files `.env` selects (for
example the DNS-01 overlay when `ACME_DNS_PROVIDER` is set), and a bare
`docker compose up` drops them.

At startup the server reconciles anything the old host left mid-operation
(spec 014 US4). A deployment recorded `installing` or `updating` whose
containers do not exist on the new host is marked **error** with an
"interrupted" reason, rather than left spinning. Expect every app to show
`error` or `stopped` until section 7 brings its data and containers back. That
is the truthful state.

## 6. Single sign-on

**Restore (preferred, keeps users and passwords).** The backup is a plain dump
taken on the old host with
`docker exec authentik-postgres pg_dump -U authentik authentik > authentik.sql`.
By now Authentik has started once on the new host and migrated an empty
database, so the dump must go into a **new** database, not on top of that one:
loading a plain dump over existing tables fails on every object that is already
there, or leaves the old and new rows mixed.

```bash
cd "$STACK" && ./scripts/down.sh
./scripts/up.sh authentik-postgres       # only the database, nothing that uses it
until docker exec authentik-postgres pg_isready -U authentik -q; do sleep 1; done
docker exec authentik-postgres psql -U authentik -d postgres -v ON_ERROR_STOP=1 \
  -c 'DROP DATABASE authentik WITH (FORCE)' -c 'CREATE DATABASE authentik OWNER authentik'
docker exec -i authentik-postgres psql -U authentik -d authentik -v ON_ERROR_STOP=1 \
  < <backup>/authentik.sql
for v in authentik-media authentik-templates authentik-certs; do
  docker run --rm -v hola_$v:/v -v <backup-dir>:/b alpine \
    sh -c "find /v -mindepth 1 -delete && tar xzf /b/$v.tgz -C /v"
done
./scripts/up.sh
```

`ON_ERROR_STOP` makes a failed load stop with an error instead of carrying on
past it. If the load fails, the database is incomplete: repeat the drop,
create and load, and do not start Authentik on a partial database.

A **cold archive** of the whole `hola_authentik-postgres` volume, taken with the
old stack stopped, also works: restore it like `hola_hola-data` in section 5,
in place of the volume removal in step 4 there. It carries the old database
password, which matches the restored `.env`. Never archive the volume while
the database is running; that copy may not be consistent.

**Re-provision (when the Authentik backup is missing or unusable):** start with
a fresh Authentik, then let Hola re-create what it owns. Hola provisions each
SSO-enabled app's OIDC provider and application on deploy, so redeploying each
app (section 7) re-creates its client. **What does not come back:** user
accounts, passwords, MFA enrolments and group memberships. Users must be
re-invited, and every app session is invalidated. Record this as data loss in
the drill report.

## 7. Restoring the apps

**Primary path: restore-on-install from the provider.** For each app, in
dependency order (databases' consumers after their databases; Backrest itself
is already installed):

1. Uninstall the stale record if the platform restore brought one back in
   `error`. Its data root on this host is empty anyway.
2. Install the same app **at the version the capture was taken from**, choosing
   the provider's capture in the restore picker. Hola lands the data with a
   staged, verified move: the destination is set aside, the capture lands, and
   the original is removed only after the landing is durable (spec 014 US3).
3. If the app's version has since moved on, install the captured version first,
   then upgrade. Never restore an old capture under a newer version that
   declares a migration waypoint. Hola refuses such an upgrade path rather than
   guessing (spec 014 FR-004).

**Alternate path: a hand copy** (restic CLI, section 4): install the app with
no restore, stop it, copy the restored tree into
`/srv/hola/apps/<newDeploymentId>/` preserving ownership (`cp -a`), start it.

**Unavailable data.** An app with no capture in the repository comes back
empty. Install it fresh and record it in the drill report as data lost, with
the date of the last capture that does exist, if any.

## 8. Verification and the VM drill (NOT RUN)

Run this on disposable Proxmox VMs only, using the same harness as release
qualification (`bin/vm-create`, `bin/vm-ssh`, `bin/vm-web-check`,
`bin/vm-sso-check`, `bin/vm-destroy`; prerequisites in
[vm-e2e-host-setup.md](vm-e2e-host-setup.md)).

1. **Source VM:** `bin/vm-create` an Authentik-mode host, install a
   representative app with a database (Vaultwarden, or Postiz for a multi-service
   stack) and Backrest. Seed sentinels: a known account in the app, a known file
   in its data root, a known Authentik user. Run one provider backup. Take the
   platform copies from section 1 (rows 1–4) off the VM. Note the time
   (RPO anchor).
2. **Destroy** the source VM (`bin/vm-destroy`). Note the time (RTO start).
3. **Replacement VM:** `bin/vm-create` a fresh VM and follow sections 4–7.
4. **Verify:** `bin/vm-web-check` (dashboard login over OIDC), `bin/vm-sso-check`
   (the seeded Authentik user can sign in to the app), the app's seeded account
   and data-root file are present, the platform lists the same deployments.
   Note the time (RTO end).
5. **Record** the sentinels found and lost, the RPO/RTO below, every manual step
   that was not in this runbook, and every limitation hit. Attach the result to
   ledger task 11.

## 9. RPO / RTO

| Measure | Target | Observed |
|---------|--------|----------|
| RPO, app data (provider) | the provider's backup interval | NOT RUN |
| RPO, platform state (rows 1–4) | the interval of the platform copy | NOT RUN |
| RTO, platform up with SSO | — | NOT RUN |
| RTO, all apps restored | — | NOT RUN |

## 10. Known limitations

- **Rows 1–4 are not captured by the provider.** Hola has no built-in,
  scheduled platform backup (the backup API is read-only, F12). The platform
  copy is a manual or cron-driven `tar`, and its freshness is the platform RPO.
- **Provider recovery needs the repository password.** Hola never holds it.
  Without it, app data is unrecoverable.
- **SSO re-provisioning loses users** (section 6).
- **Version pinning.** Restore-on-install enforces version-skew rules. A capture
  from a version the catalog no longer lists cannot be installed by the
  primary path (spec 014 FR-001 refuses unlisted versions). Use the alternate
  path.
- **Env record location** depends on spec 012 (section 1).
- **Not drilled** (section 8). Until it is, treat every step above as unverified.
