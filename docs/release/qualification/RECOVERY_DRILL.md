# Replacement-host recovery drill: bench procedure

This is the bench procedure for the drill in
[DISASTER_RECOVERY.md § 8](../../DISASTER_RECOVERY.md#8-verification-and-the-vm-drill-not-run)
(readiness task 11, gate G06, hola#646). It has **not been run yet**.

It has two parts, and both are needed:

1. **The automated run**, `bin/vm-qualify --phase recovery`. It restores the
   platform, SSO and one app's data onto a replacement VM, but it installs no
   backup provider and takes no provider backup. Its `backup-provider-restore`
   case is therefore always a critical SKIP, and the run is always
   NOT QUALIFIED. That is expected.
2. **The manual drill** below. It covers the provider path the harness cannot:
   a real Backrest backup to a real off-host restic repository, restored onto a
   replacement host by following the runbook's own commands.

The procedure lives here, beside the reports it produces, rather than in the
runbook: it is test-bench material (Proxmox, the test CA, the `bin/vm-*`
tools), and the runbook stays the operator's document. `bun run --cwd
packages/release docs check` checks this file's links and volume names.

## 1. Preconditions

Do not start until every one of these holds.

- **Disposable VMs in the qualification pool only.** The Proxmox token is the
  pool-limited one in [README.md § Owner-provided infrastructure](../README.md#owner-provided-infrastructure).
  Every VM this drill creates is destroyed at the end. Never point any step at
  a production host.
- **A throwaway restic repository off both VMs**, reachable from both (for
  example an SFTP directory or an S3-compatible bucket on bench storage),
  created for this drill and deleted after it. Its password is generated on
  the bench into a `0600` file and is never written anywhere else:

  ```bash
  export DR=$PWD/logs/dr-drill            # logs/ is gitignored
  install -d -m 700 "$DR"
  (umask 077; openssl rand -hex 32 > "$DR/restic-password")
  ```

- **A test CA**: `bin/vm-test-ca status` prints `trusted` (create it with
  `bin/vm-test-ca init`). A browser profile used for the manual steps trusts
  `ca.pem` from the CA directory (`VM_TEST_CA_DIR`, default
  `.devcontainer/.test-ca`). Use a throwaway profile.
- **An address that moves with the VM.** The replacement must answer on the
  source's address, because the restored configuration names the source's
  domains (`<ip>.sslip.io`). Either a DHCP reservation keyed on the NIC's MAC
  (the replacement gets the source's NIC definition, step 4.3) or a static
  address. Without it the automated run records `replacement-create` as a
  critical SKIP and the manual drill cannot verify anything.
- **An age key pair on the bench** for the platform copies (section 2 of the
  runbook): `age-keygen -o "$DR/age.key"` (keep it `0600`), and its public key
  as the recipient.
- **SHAs recorded before starting.** The candidate tag and the commit it names,
  and the harness commit the bench runs:

  ```bash
  export CANDIDATE=cli-vX.Y.Z-rc.N
  git fetch origin --tags
  git rev-list -n 1 "$CANDIDATE"          # candidate SHA
  git rev-parse HEAD                      # harness SHA
  git status --short                      # must print nothing
  ```

A shell helper for the CLI at the harness checkout, used in every step below.
It reads the admin key from the env file, so the key never appears on a
command line:

```bash
CA_DIR=${VM_TEST_CA_DIR:-$PWD/.devcontainer/.test-ca}
hola() {
  NODE_EXTRA_CA_CERTS="$CA_DIR/ca.pem" HOLA_NO_UPDATE_NOTICE=1 \
  HOLA_API_URL="https://apps.$BASE" HOLA_TOKEN="$(sed -n 's/^HOLA_API_KEY=//p' "$DR/hola.env")" \
    bun --cwd packages/cli src/index.ts "$@"
}
```

## 2. The automated run

```bash
bin/vm-qualify --candidate "$CANDIDATE" --phase recovery --report "$DR/recovery-report.json"
```

**Expected:** exit 1, verdict `NOT QUALIFIED`, every case `PASS` except
`backup-provider-restore`, which is a critical `SKIP` pointing at this file.
Any other result is a finding: record it, and fix the harness or file the
product bug before going on. The RPO and RTO it measured are on the cases'
`detail`:

```bash
jq '.phases[] | select(.name == "recovery") | .cases[] | select(.detail) | {id, detail}' "$DR/recovery-report.json"
```

`source-destroyed` carries `t_backup`, `t_destroy` and `rpoSeconds`;
`restored-sso` carries `t_platform_sso` and `rtoSecondsPlatformSso`;
`restored-apps` carries `t_apps`, `rtoSecondsApps` and the stale record it
checked and uninstalled. Times are Unix seconds.

Read the report before committing it, then commit it as
`docs/release/qualification/<YYYY-MM-DD>-<candidate>-NOT-QUALIFIED.json`
(the convention in [README.md](../README.md)).

## 3. The source host

Write down a UTC timestamp (`date -u +%Y-%m-%dT%H:%M:%SZ`) at every step that
names one.

3.1. **Bootstrap an Authentik-mode host** with the candidate. `vm-catalog-test`
does the whole setup (VM, trusted-TLS runtime shim, Authentik-mode env,
`hola bootstrap --ref`, the test certificate), smoke-tests one app and, with
`--keep`, leaves the VM running:

```bash
bin/vm-catalog-test --ref "$CANDIDATE" --apps vaultwarden --keep
export A=<the VMID it prints as "kept VM">
bin/vm-wait-ssh --vmid "$A"
export IP=$(sed -n 's/^VM_IP=//p' .devcontainer/.vm-state | tail -1) BASE=$IP.sslip.io
install -m 600 .devcontainer/hola-catalog.env "$DR/hola.env"
```

3.2. **Install the apps:**

```bash
hola install vaultwarden
hola install backrest --grant backup@1 --grant restore@1
hola deployments --json                 # note both deployment ids: VW_OLD, BR_OLD
```

3.3. **Seed the sentinels.**

- **A Vaultwarden account:** sign up at `https://vaultwarden.<base>/` with a
  throwaway email and a master password kept in a `0600` file under `$DR`.
- **A hashed file in its data root**, inside the path the provider backs up:

  ```bash
  bin/vm-ssh --vmid "$A" -- "openssl rand -hex 16 | sudo tee /srv/hola/apps/$VW_OLD/dr-sentinel-1 >/dev/null && sudo sha256sum /srv/hola/apps/$VW_OLD/dr-sentinel-1"
  ```

- **An Authentik user with a password:** in the Authentik admin interface at
  `https://auth.<base>/`, signed in as `akadmin` (its password is
  `AUTHENTIK_BOOTSTRAP_PASSWORD` in `/opt/hola/.env` on the VM; read it into
  the browser, never into a file in the repository), create a user and set a
  password on it. Keep the password in a `0600` file under `$DR`. Then sign in
  once as that user in a private window, to prove the sentinel works before
  the loss.

3.4. **One provider backup.** In Backrest at `https://backrest.<base>/`: add a
repository with the throwaway URI and the password from `$DR/restic-password`;
add a plan for `/srv/hola/apps`; run it once. When it finishes, record
**T_prov** and the snapshot id Backrest shows. Optionally confirm from the
bench with the runbook's restic commands (section 4, alternate path).

3.5. **A second sentinel, after the backup.** It must be LOST:

```bash
bin/vm-ssh --vmid "$A" -- "openssl rand -hex 16 | sudo tee /srv/hola/apps/$VW_OLD/dr-sentinel-2 >/dev/null"
```

3.6. **The platform copies**, with the runbook's commands
([§ 1 "Taking the copies"](../../DISASTER_RECOVERY.md#1-what-has-to-survive-the-host),
which use the `pg_dump` path of section 6, the `hola_`-prefixed volume names
and `./scripts/down.sh`), on the VM with `STACK=/opt/hola` and
`<backup>=/var/tmp/hola-dr-backup`. Then encrypt the directory on the VM and
take it off it:

```bash
bin/vm-ssh --vmid "$A"                  # run the runbook block there, then exit
bin/vm-ssh --vmid "$A" -- "command -v age || sudo apt-get install -y age"   # Debian-based template; off-runbook: log it
bin/vm-ssh --vmid "$A" -- "sudo tar -C /var/tmp/hola-dr-backup -czf - . | age -r <age-recipient>" > "$DR/platform.tgz.age"
age -d -i "$DR/age.key" "$DR/platform.tgz.age" | tar -tzf - >/dev/null   # readable, nothing written
```

Record **T_plat** when the stack went down for the copy.

3.7. **Keep the source's NIC definition** for the replacement (bench step, not
part of the runbook):

```bash
bash -c 'source bin/_common.sh && load_env && proxmox_curl GET "/nodes/$(node)/qemu/$1/config" | jq -r .data.net0' _ "$A" > "$DR/net0"
```

## 4. The loss and the replacement host

4.1. **Destroy the source** and record **T_loss**:

```bash
bin/vm-destroy --vmid "$A" --yes
```

4.2. **Create the replacement, stopped:** `bin/vm-create --no-start`, and
`export B=<the VMID it prints>`.

4.3. **Give it the source's NIC and start it** (bench step):

```bash
bash -c 'source bin/_common.sh && load_env && proxmox_curl PUT "/nodes/$(node)/qemu/$1/config" --data-urlencode "net0=$2" >/dev/null && proxmox_curl POST "/nodes/$(node)/qemu/$1/status/start" >/dev/null' _ "$B" "$(cat "$DR/net0")"
bin/vm-wait-ssh --vmid "$B"
sed -n 's/^VM_IP=//p' .devcontainer/.vm-state | tail -1   # must equal $IP; if not, stop: precondition failed
```

4.4. **Trusted-TLS runtime shim before bootstrap** (bench step; the test
certificate itself comes back inside `hola-data`):

```bash
bash -c 'source bin/_common.sh && load_env && source bin/lib/trusted-tls.sh && tt_install_runtime "$1" "$2"' _ "$B" "$IP"
```

4.5. **Follow the runbook in the order 5, 6, 4, 7**
([§ 3](../../DISASTER_RECOVERY.md#3-order-of-recovery)), using its commands
literally, with `STACK=/opt/hola` and `<backup>=/var/tmp/hola-dr-backup`. Put
the copies back on the VM first:

```bash
age -d -i "$DR/age.key" "$DR/platform.tgz.age" | bin/vm-ssh --vmid "$B" -- "install -d -m 700 /var/tmp/hola-dr-backup && sudo tar -C /var/tmp/hola-dr-backup -xzpf -"
```

- [§ 5](../../DISASTER_RECOVERY.md#5-restoring-the-platform): the bootstrap
  runs from the bench, `hola bootstrap --host hola-vm-$B --env-file "$DR/hola.env" --ref "$CANDIDATE"`
  (`--env-file` instead of the wizard is a bench deviation: log it); the rest
  on the VM.
- [§ 6](../../DISASTER_RECOVERY.md#6-single-sign-on): the restore path, from
  `authentik.sql`.
- **Platform and SSO check:**
  `HOLA_ENV_FILE="$DR/hola.env" bin/vm-web-check --url "https://apps.$BASE" --vmid "$B" --out "$DR/web"`
  (it reads the admin key from `HOLA_API_KEY` in that file, so the key stays
  off the command line), and sign in **by hand as the seeded Authentik user**
  at `https://auth.<base>/`. When both pass, record **T_sso**.
- [§ 4](../../DISASTER_RECOVERY.md#4-recovering-the-backup-provider): uninstall
  the stale Backrest record `BR_OLD` (it must read `error` or `stopped` first),
  install Backrest fresh with both grants, add the **existing** repository and
  confirm it lists the snapshot from 3.4.
- [§ 7](../../DISASTER_RECOVERY.md#7-restoring-the-apps): uninstall the stale
  Vaultwarden record `VW_OLD`, then restore it from the capture with
  `hola install vaultwarden --restore-list` and
  `hola install vaultwarden@<version> --restore-from <candidate-id> --ack restore-env-not-carried`.

Log **every command that is not in the runbook, word for word**, including
retries and anything typed to recover from a failed step. A step the runbook
gets wrong is a finding.

## 5. Verification

- `HOLA_ENV_FILE="$DR/hola.env" bin/vm-web-check --url "https://apps.$BASE" --vmid "$B" --out "$DR/web-final"`.
- `bin/vm-sso-check --vmid "$B" --app backrest --out "$DR/sso"`. Run it only
  once Backrest is running: with no running deployment of the app it installs
  one itself, without the grants. It signs in as `akadmin`, never as the seeded
  user.
- **By hand, as the seeded Authentik user**, at `https://auth.<base>/`.
- **The sentinels:** the Vaultwarden account signs in with its master
  password; `dr-sentinel-1` exists in the NEW deployment's data root with the
  hash from 3.3; `dr-sentinel-2` does NOT exist.

  ```bash
  bin/vm-ssh --vmid "$B" -- "sudo sha256sum /srv/hola/apps/<new-vaultwarden-id>/dr-sentinel-1; sudo test ! -e /srv/hola/apps/<new-vaultwarden-id>/dr-sentinel-2 && echo sentinel-2-absent"
  ```

- `hola deployments --json`: Vaultwarden and Backrest `running` under new ids;
  neither `VW_OLD` nor `BR_OLD` listed.

When the apps pass, record **T_apps**. Then destroy the replacement
(`bin/vm-destroy --vmid "$B" --yes`), delete the throwaway restic repository,
and delete `$DR` once the report is written.

## 6. What to record

| Measure | Computed as |
|---|---|
| Provider RPO | T_loss − T_prov (and `dr-sentinel-2` lost, as it must be) |
| Platform RPO | T_loss − T_plat |
| RTO, platform up with SSO | T_sso − T_loss |
| RTO, all apps restored | T_apps − T_loss |

Also: every manual step outside the runbook, word for word; every limitation
hit; every runbook correction the drill calls for; the automated run's report
file name and its own `rpoSeconds` / `rtoSeconds*` values. The measured values
then go into the table in
[DISASTER_RECOVERY.md § 9](../../DISASTER_RECOVERY.md#9-rpo--rto), and the
"not yet drilled" banner changes only if the drill passed.

## 7. Report template

Commit the report as
`docs/release/qualification/<YYYY-MM-DD>-<candidate>-recovery-drill.md`. The
release records read only `*.json` here (`packages/release/src/decision/inputs.ts`),
so a Markdown report never changes the go/no-go computation. Before committing
it, check it with `bun run --cwd packages/release launch sanitize <file>`
(with `--secrets-file` and `--deny-file` kept outside the repository): no
addresses, host names, keys, passwords or personal details. Write the VM's
address as `<ip>`.

```markdown
# Replacement-host recovery drill: <candidate>, <YYYY-MM-DD>

- Candidate: <tag> at <candidate SHA>
- Harness: try-hola/hola at <harness SHA>, Bun <version>
- Bench: disposable qualification-pool VMs <A> (source), <B> (replacement)
- Automated run: docs/release/qualification/<file>.json, verdict NOT QUALIFIED,
  only `backup-provider-restore` skipped: <yes/no, and what differed>
- Result: PASS | FAIL

## Timeline (UTC)

| Event | Time |
|---|---|
| T_prov (provider backup done, snapshot <id>) | |
| dr-sentinel-2 written | |
| T_plat (stack down for the platform copy) | |
| T_loss (source destroyed) | |
| T_sso (platform and SSO verified) | |
| T_apps (apps verified) | |

## RPO / RTO

| Measure | Observed |
|---|---|
| RPO, app data (provider) | |
| RPO, platform state (rows 1–4) | |
| RTO, platform up with SSO | |
| RTO, all apps restored | |

## Sentinels

| Sentinel | Expected | Found |
|---|---|---|
| Vaultwarden account | present | |
| dr-sentinel-1 (hash) | present, same hash | |
| dr-sentinel-2 | absent | |
| Authentik user signs in with its password | yes | |
| vm-web-check (akadmin, dashboard) | pass | |
| vm-sso-check --app backrest (akadmin) | pass | |
| hola deployments --json: same apps, new ids, no stale record | yes | |

## Commands outside the runbook (verbatim)

1. ...

## Runbook corrections

1. ...

## Limitations hit

1. ...
```

## 8. What the bench must not touch

- **Production**, or any VM outside the qualification pool. `bin/vm-destroy`
  only ever gets a VMID this drill created.
- **Volumes by bare name.** The stack's volumes are `hola_<name>` on the host;
  `-v hola-data:…` creates a new, empty volume (runbook section 1). The fixed
  `hola-mcp-*` names are the only unprefixed ones, and the drill does not touch
  them.
- **Secrets in commits or chat:** the restic password, the age key, the admin
  key, the Authentik passwords, the Vaultwarden master password, `.env` and
  `acme.json`. They stay in `0600` files under `$DR` and in the throwaway
  browser profile, and are deleted with them.
- **`bin/` during a run.** `bin/vm-qualify` and the libraries are read while
  the run is in progress; editing or checking out another commit under a run
  changes what it executes, and the harness SHA recorded in 1 stops being true.
  The working tree stays clean (`git status --short` prints nothing) from the
  first step to the last.
