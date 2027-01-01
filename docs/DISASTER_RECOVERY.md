# Disaster recovery: rebuilding Hola on a replacement host

This runbook brings a Hola host back on **new hardware** after the old one is
lost: the platform, its single sign-on, and the apps with their data. It is the
procedure behind readiness task 11 (spec 014, #499).

> **Status: written, not yet drilled.** The end-to-end drill on disposable
> Proxmox VMs (section 8) has **not been run**. Until it has, the RPO/RTO table
> in section 9 holds no measured values, and this runbook is a plan, not
> evidence. The open item is recorded in `docs/release/ledger.json`
> (task 11). Never rehearse it against a production host. The bench procedure
> for the drill is
> [qualification/RECOVERY_DRILL.md](release/qualification/RECOVERY_DRILL.md).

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
name silently creates a new, empty volume and restores into that. The five
`hola-mcp-*` volumes are the exception: the Compose file gives each a fixed
`name:`, so they carry no prefix. They belong to MCP aggregation, which is
experimental, not shipped and off by default; this runbook does not cover them.

**Where `authentik-media` is mounted depends on the Authentik release.** From
this release (Authentik 2026.11) the server and worker mount it at
`/data/media`; releases before Authentik 2025.12 mounted it at `/media`. The
volume and its contents are the same, and every command here archives or
restores the volume through a helper container, so none of them names either
path. An archive taken on the old release restores onto the new one as is.
The database dump has its own rule about release lines (section 6).

**The env record location is owned by spec 012.** The path is
`<HOLA_APPS_BIND_ROOT>/.hola/<deploymentId>/env.json` (`0600` file in a `0700`
directory), a sibling of the app's data root rather than inside it. Re-checked
on 2026-12-30 against spec 012 as merged
(`packages/server/src/services/core/deployment.ts`, `INSTALL_ENV_ROOT_DIR` and
`ENV_RECORD_FILE`): unchanged. If it moves, section 1 row 5 and section 5
step 5 must follow; nothing else here depends on the exact path. Uninstalling a
deployment removes its env record together with its data root.

Pre-upgrade snapshots (`/data/deployments/<id>/snapshots/`) travel inside
row 1. They are local rollback points, not off-host backups: they die with the
host unless row 1 is copied off it.

**Taking the copies (rows 1–4, and the row 5 env records).** On the old host,
into a `0700` directory `<backup>` (an absolute path), then encrypted and moved
off the host (section 2). The dump needs Authentik's database running; every
other copy is taken with the stack stopped, so it is consistent.

```bash
cd "$STACK"
install -d -m 700 <backup>
# Row 4, preferred: a plain dump while the database runs (section 6 restores it).
docker exec authentik-postgres pg_dump -U authentik authentik > <backup>/authentik.sql
./scripts/down.sh
# Rows 2 and 3.
install -m 600 .env <backup>/.env
sudo install -m 600 traefik/acme/acme.json <backup>/acme.json
# Row 1, and the rest of row 4 (note the hola_ prefix).
docker run --rm -v hola_hola-data:/data:ro -v <backup>:/backup alpine \
  tar czf /backup/hola-data.tgz -C /data .
for v in authentik-media authentik-templates authentik-certs; do
  docker run --rm -v hola_$v:/v:ro -v <backup>:/b alpine tar czf /b/$v.tgz -C /v .
done
# Row 5: the app env records (app data itself comes from the provider, section 4).
sudo cp -a /srv/hola/apps/.hola/. <backup>/apps-env/
./scripts/up.sh
```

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
  (`.env` owned by the operator, `acme.json` keeping the owner the fresh install
  gave it); app env records as `0600` in `0700` directories.
  Never paste their contents into tickets or chat. Never commit them.
- **Pre-upgrade snapshot archives** are written `0600` in `0700` directories
  (spec 014 FR-022). An archive restored by hand must keep those modes.

## 3. Order of recovery

The order matters. Each step depends on the one before it.

1. **Prepare a fresh host** (Docker, Compose v2, git, DNS for the same domains).
2. **Restore the platform** (section 5): `.env`, `acme.json`, `hola-data`.
3. **Restore or re-provision SSO** (section 6).
4. **Recover the backup provider** (section 4), or take the alternate path.
   Without it, no app data comes back. It comes after the platform, not before:
   restoring `hola-data` replaces the whole control-plane state, so a Backrest
   installed before it would lose its deployment record (its containers would
   keep running with no record), and the restored state brings back the OLD
   Backrest's record instead, with nothing running behind it.
5. **Restore the apps** (section 7), in the order the section gives.
6. **Verify** (section 8).

In section numbers the order is 5, 6, 4, 7, 8.

## 4. Recovering the backup provider

Hola brokers backups but does not perform them (ADR 0004). App data lives in
the provider's repository, so the provider has to come back before any app can.
Restoring the provider from one of its own captures is circular, which is why
the provider is installed fresh ([OPERATIONS.md § Restoring onto a fresh host](OPERATIONS.md#restoring-onto-a-fresh-host-disaster-recovery)).

**Primary path: a fresh Backrest pointed at the existing repository.**

1. On the new host, after the platform is up (section 5), uninstall the **stale**
   Backrest record that the restored `hola-data` brought back. It names the old
   host's Backrest, which has no containers here; `hola show <id>` reads it as
   `error` or `stopped` (section 5). Uninstalling removes the record, its empty
   data root on this host and its identity-provider entry. Left in place, any
   record of the app, whatever its status, makes the fresh install of a
   single-instance app refuse with `ALREADY_INSTALLED`.

   ```bash
   hola deployments --json            # find the old Backrest deployment id
   hola show <old-backrest-id>        # must read error or stopped
   hola uninstall <old-backrest-id> --yes
   ```

2. Install Backrest fresh from the catalog with its consent to both contracts:
   `hola install backrest --grant backup@1 --grant restore@1`.
3. In Backrest, add the **existing** repository (same URI, same credentials for
   the storage backend) and enter the **repository password**.
4. Confirm Backrest lists snapshots from before the loss. If it lists none,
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
hola bootstrap --host <user@new-host> --ref <tag>   # STACK=/opt/hola
#   or, from source: curl -fsSL https://raw.githubusercontent.com/try-hola/hola/main/install.sh | sh
#                                   STACK=/opt/hola/packages/compose
cd "$STACK" && ./scripts/down.sh

# 2. Configuration and TLS state
install -m 600 <backup>/.env .env
sudo sh -c 'cat <backup>/acme.json > traefik/acme/acme.json' && sudo chmod 600 traefik/acme/acme.json

# 3. Control-plane state: replace the fresh, empty volume (note the hola_ prefix)
docker run --rm -v hola_hola-data:/data -v <backup>:/backup alpine \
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
"interrupted" reason, rather than left spinning. A deployment recorded
`running` whose containers are missing reads `stopped` once its status is
refreshed from Docker (`hola show <id>` does that, hola#789). Expect every app,
Backrest included, to show `error` or `stopped` until sections 4 and 7 replace
it. That is the truthful state. These records are the old host's deployments:
sections 4 and 7 uninstall each one and install the app again, under a new
deployment id.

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
  docker run --rm -v hola_$v:/v -v <backup>:/b alpine \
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

**A dump comes back onto the Authentik release line it was taken on, or an
older one.** Authentik cannot be downgraded, and it cannot skip a release line
either. Section 5 installs the Hola version the backup came from, so the dump
and the stack normally agree. If the stack pins a newer Authentik line than the
dump (for example, a dump kept from before an update), load it as above and then
walk it forward before the last `./scripts/up.sh`:

```bash
./scripts/authentik-upgrade.sh   # backs up, then steps the database line by line
./scripts/up.sh
```

The script refuses a database on a line newer than the stack pins; install the
matching Hola release instead. [Rolling back a failed Authentik
upgrade](#rolling-back-a-failed-authentik-upgrade) covers the backups that
`hola update` takes before stepping.

**Re-provision (when the Authentik backup is missing or unusable):** start with
a fresh Authentik, then let Hola re-create what it owns. Hola provisions each
SSO-enabled app's OIDC provider and application on deploy, so redeploying each
app (section 7) re-creates its client. **What does not come back:** user
accounts, passwords, MFA enrolments and group memberships. Users must be
re-invited, and every app session is invalidated. Record this as data loss in
the drill report.

### Rolling back a failed Authentik upgrade

When a release moves Authentik to a newer release line, `hola update` (through
`install.sh` and `scripts/authentik-upgrade.sh`) steps the Authentik database
through each line in between. See [OPERATIONS.md § Upgrading
Authentik](OPERATIONS.md#upgrading-authentik-release-line-stepping). Before it
changes anything, it keeps two rollback points on the host:

| File or directory under `<stack>/backups/` | What it holds | Taken |
|--------------------------------------------|---------------|-------|
| `pre-update-<old version>-<timestamp>-compose.tar.gz` | the outgoing bundle: Compose files, `VERSION`, `IMAGES`, `scripts/` | on every `hola update`, `--no-backup` included |
| `pre-authentik-<database version>-<timestamp>/` | `authentik.dump` (`pg_dump -Fc`) and `authentik-{media,templates,certs}.tar.gz` | before the first step, and again before a resumed run, `--no-backup` included |

Both are owner-only (`0700` directory, `0600` files). The dump holds user
password hashes and OIDC client secrets: treat it like the `.env`. Like the
other pre-update snapshots, they are local rollback points, not off-host
backups (section 2).

**Resuming is usually the fix.** A step that fails leaves Authentik, its LDAP
outpost and hola-server **stopped** on purpose. The database reports either the
last step that finished or the failed one: Authentik records a version before it
runs that version's migrations, so a step that failed part-way can already
report its own version. Either way a re-run starts again with the step at the
version the database reports, which completes a half-finished one. The stack's Compose
file already pins the new release, and a plain `docker compose up -d` would
start it on a database that is not ready for it. The error names the step, the
database version and the backup. Fix the cause (disk space, a registry that
could not be reached, duplicate group names), then run `hola update` again, or
`HOLA_BOOTSTRAP=1 ./scripts/install.sh` on the host. The plan is always read
from the database, so the new run resumes where the last one stopped.

**Rolling back** returns the host to the release it ran before the update, with
the Authentik data as it was before the first step. Anything changed in
Authentik since then is lost. Use the earliest `pre-authentik-*` directory of
this update, the one named after the version the database had before it:

```bash
cd "$STACK"
B="$STACK/backups/pre-authentik-<database version>-<timestamp>"
docker stop authentik-ldap authentik-server authentik-worker hola-server 2>/dev/null || true
# 1. The previous release's Compose files, VERSION and IMAGES.
tar xzf "$STACK/backups/pre-update-<old version>-<timestamp>-compose.tar.gz" -C "$STACK"
# 2. The database, into a new, empty one (a dump over existing tables fails).
./scripts/up.sh authentik-postgres
until docker exec authentik-postgres pg_isready -U authentik -q; do sleep 1; done
docker exec authentik-postgres psql -U authentik -d postgres -v ON_ERROR_STOP=1 \
  -c 'DROP DATABASE authentik WITH (FORCE)' -c 'CREATE DATABASE authentik OWNER authentik'
docker exec -i authentik-postgres pg_restore -U authentik -d authentik --exit-on-error \
  < "$B/authentik.dump"
# 3. The Authentik volumes (note the hola_ prefix).
for v in authentik-media authentik-templates authentik-certs; do
  docker run --rm -v hola_$v:/v -v "$B":/b alpine \
    sh -c "find /v -mindepth 1 -delete && tar xzf /b/$v.tar.gz -C /v"
done
# 4. Start the previous release.
./scripts/up.sh
```

If `pg_restore` stops with an error, the database is incomplete: repeat the
drop, create and restore, and do not start Authentik on it. After a rollback,
the next `hola update` steps the database again.

The `Authentik upgrade` workflow (`.github/workflows/authentik-upgrade.yml`)
runs the block above as written, with its placeholders filled in, on a test
stack it has stepped from Authentik 2025.10.4, and checks that the seeded data
is back. It changes only the last line, to start just the Authentik services,
because that stack runs nothing else. A change to the block has to keep that
run passing.

Do not roll back with `hola update --ref <older release>` instead. A release that
ships `scripts/authentik-upgrade.sh` refuses a database on a newer line than it
pins, but releases before it do not check, and Authentik would start an
unsupported downgrade. Restore the dump as above.

## 7. Restoring the apps

**Primary path: restore-on-install from the provider.** For each app, in
dependency order (databases' consumers after their databases; Backrest itself
is already installed):

1. Uninstall the stale record the platform restore brought back (`error` or
   `stopped`, section 5): `hola uninstall <old-id> --yes`. Its data root on this
   host is empty anyway. This also removes the env record section 5 step 5
   restored for it.
2. Install the same app **at the version the capture was taken from**, choosing
   the provider's capture in the restore picker, or with the CLI:
   `hola install <app> --restore-list` shows the candidates, then
   `hola install <app>@<version> --restore-from <candidate-id> --ack restore-env-not-carried`.
   A provider capture carries no env record, so the app's configuration is not
   carried and the acknowledgement is required; generated settings are
   generated afresh, and any value that must match the old install is set with
   `--set KEY=VALUE` from `<backup>/apps-env/<old-id>/env.json`. Hola lands the
   data with a staged, verified move: the destination is set aside, the capture
   lands, and the original is removed only after the landing is durable (spec
   014 US3).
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
[vm-e2e-host-setup.md](vm-e2e-host-setup.md)). The exact bench procedure, its
preconditions and the report template are in
[qualification/RECOVERY_DRILL.md](release/qualification/RECOVERY_DRILL.md).
`bin/vm-qualify --phase recovery` automates the platform half (sections 1, 5,
6 and the section 7 alternate path) but not the provider, so it never
qualifies on its own.

1. **Source VM:** an Authentik-mode host with a representative app with a
   database (Vaultwarden, or Postiz for a multi-service stack) and Backrest.
   Seed sentinels: a known account in the app, a known file in its data root, a
   known Authentik user **with a password**. Run one provider backup and note
   the time (provider RPO anchor). Write a second file in the data root after
   it: it must be lost. Take the platform copies (section 1) off the VM and note
   the time (platform RPO anchor).
2. **Destroy** the source VM (`bin/vm-destroy`). Note the time (RTO start).
3. **Replacement VM:** a fresh VM on the same address. Follow sections 5, 6, 4
   and 7, in that order (section 3).
4. **Verify:**
   - `bin/vm-web-check`: the dashboard signs in over OIDC as Authentik's
     bootstrap admin (`akadmin`).
   - `bin/vm-sso-check --app backrest`: `akadmin` completes a full SSO login
     through the restored Authentik into a forward-auth app. It always signs in
     as `akadmin` with the restored `AUTHENTIK_BOOTSTRAP_PASSWORD`, so it proves
     the restored identity database and the restored `.env` agree; it proves
     nothing about any other user. Vaultwarden is not an SSO app, so it is not a
     target for this check.
   - **By hand, sign in as the seeded user** at `https://<auth host>/` with the
     password set on the source. Only this shows that the seeded user and its
     password hash came back.
   - The app's seeded account and the first data-root file are present; the
     second file is absent.
   - `hola deployments --json` lists the same apps, running, under new
     deployment ids, and no stale record.

   Note the time when the platform and SSO checks pass, and when the apps do
   (the two RTO ends).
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
- **App configuration on the primary path.** A provider capture carries no env
  record, and uninstalling the stale record removes the one section 5 restored,
  so a restored app starts with freshly generated settings unless they are set
  by hand (section 7).
- **Version pinning.** Restore-on-install enforces version-skew rules. A capture
  from a version the catalog no longer lists cannot be installed by the
  primary path (spec 014 FR-001 refuses unlisted versions). Use the alternate
  path.
- **Env record location** depends on spec 012 (section 1).
- **Not drilled** (section 8). Until it is, treat every step above as unverified.
