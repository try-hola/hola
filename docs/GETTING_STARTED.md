# Getting started with Hola

This is the first-run path for a new operator: check the host, install, sign in,
install a first app, open it and confirm its data survives a restart. Every
command below exists in the `hola` CLI on `main`; if one fails, run `hola doctor` (see
[When something fails](#when-something-fails)).

Hola is a **single-host, single-operator public beta**. Everything runs on one
Docker host; you drive it from your laptop with the `hola` CLI and the web
dashboard.

## 1. Requirements

`hola bootstrap` measures these on the host before it changes anything and stops
with the action to take when one is not met.

| Requirement | Minimum (bootstrap stops below it) | Recommended | Notes |
|---|---|---|---|
| OS | Linux with Docker Engine | Ubuntu 24.04 LTS | Only Ubuntu 24.04 (amd64) is exercised by the project's own end-to-end runs. Other distributions are **untested**. |
| CPU architecture | x86_64 or arm64 | x86_64 | arm64 images are published but arm64 hosts are **untested**. |
| Docker | Docker Engine + the Compose v2 plugin (`docker compose version`) | current stable | No minimum Engine/Compose version is established yet. Install: `curl -fsSL https://get.docker.com \| sh`. |
| SSH user | can run `docker` without sudo | | `sudo usermod -aG docker $USER`, then reconnect. |
| Tools | `curl`, `tar` | | No git or build toolchain is needed: images are prebuilt. |
| Memory (with SSO, the default) | 3 GiB | 6 GiB | Authentik (SSO) and its Postgres need about 2 GiB on their own. |
| Memory (without SSO) | 2 GiB | 4 GiB | Only when `HOLA_AUTH_MODE=none` is set by hand. |
| Free disk for the install dir | 10 GiB | 20 GiB+ | Images, app volumes, pre-upgrade snapshots and backups all live on this filesystem; each app adds its own. |
| Ports | 80 and 443 free on a fresh install | | Hola's Traefik proxy owns them. |
| DNS | an A record for the dashboard name and a wildcard (or one record per app) under the base domain | wildcard | See [DNS and TLS](#3-dns-and-tls). |

The memory and disk figures are the thresholds the preflight enforces. They are
planning estimates, not measured footprints of every catalog app: a heavy app
(for example a media server) needs more.

## 2. Install the CLI and bootstrap the host

On your laptop:

```bash
curl -fsSL https://raw.githubusercontent.com/try-hola/hola/main/cli-install.sh | sh
hola bootstrap --host user@your-host --dry-run   # preview every step, changes nothing
hola bootstrap --host user@your-host
```

> **Until the first signed stable release exists** ([#652](https://github.com/try-hola/hola/issues/652)),
> the latest stable release carries no `SHA256SUMS` (the first signed release is the
> pre-release `cli-v0.11.0-rc.19`), so the installer stops and names
> `HOLA_ALLOW_UNSIGNED=1` as the way to install an unverified release
> ([#695](https://github.com/try-hola/hola/issues/695)). With `--prerelease` the installer
> picks the newest pre-release, which is signed from `cli-v0.11.0-rc.19` on and needs no
> opt-in. The CLI the opt-in installs (`cli-v0.10.0`) predates this page: its
> `hola bootstrap` does not verify the bundle it downloads, and it has no `hola doctor` or
> `hola refresh`.

`hola bootstrap` asks for your domains and TLS settings, checks them, then:

1. probes the host (Docker, Compose, permissions, memory, disk, architecture,
   ports) and stops with the action to take if anything is missing;
2. downloads the Compose bundle for your CLI's version and verifies it on builds that support signed artifacts;
3. writes the `.env` (over stdin, so secrets never appear on a command line);
4. runs the installer, which pulls the images and starts the stack;
5. waits for the dashboard to answer, then fetches your first sign-in link.

Each step is printed as it starts. The sign-in link wait is bounded; if it gives
up, it tells you to resume with:

```bash
hola credentials --host user@your-host
```

The admin API key and the address are saved to
`~/.config/hola/hola-<host>.env` (mode 0600). Later `hola` commands use that
file automatically when it is the only one there and `HOLA_API_URL` is not set;
with several hosts, `source` the one you want or set `HOLA_API_URL` and
`HOLA_TOKEN` yourself.

## 3. DNS and TLS

Pick the row that matches your network.

| Your host is... | Use | What you need |
|---|---|---|
| reachable from the internet on port 80 | HTTP-01 (the default) | public A records for the dashboard, `auth.` and each app name |
| on a LAN only, no public IP, no port forwarding | **DNS-01** with a wildcard certificate | a domain whose public DNS your provider (Route 53 or Cloudflare) can edit through its API; the A records may point at a **private** address |

### LAN-only, without a public IP or port forwarding

Use a real domain you control (for example `home.example.com`), choose DNS-01 in
the wizard (`ACME_DNS_PROVIDER=route53` or `cloudflare` plus its credentials),
and point a wildcard A record `*.home.example.com` at the host's **private**
address (for example `192.168.1.20`). Let's Encrypt validates the domain through
a TXT record your provider's API writes, so nothing has to be reachable from the
internet, and every browser on your LAN trusts the certificate.

What does **not** work for SSO:

- a made-up internal name (`*.lan`, `*.home`) or an `sslip.io`/`nip.io` name
  with Traefik's self-signed default certificate. Browsers warn on every page,
  and single sign-on breaks: the dashboard signs in through Authentik, and an
  untrusted certificate on the sign-in path makes every sign-in fail. Hola now
  stops retrying after one failed sign-in instead of looping, and `hola doctor`
  reports the certificate as the cause;
- your own CA, unless every browser that opens Hola trusts it. If you use one,
  set `HOLA_OIDC_ISSUER` only when the issuer is outside this host, and give the
  server container your CA: mount the CA file into the `server` service with a
  `docker-compose.override.yml` and set `NODE_EXTRA_CA_CERTS` to its path there.
  (A self-provisioned Authentik needs none of this: the server reaches it over
  the internal network.)

The base domain itself (`home.example.com`) redirects to the dashboard; see
[OPERATIONS.md](OPERATIONS.md#base-domain-redirect).

## 4. Sign in

Open the link `hola bootstrap` (or `hola credentials`) printed. It sets the
password of your Hola admin account in Authentik; then open
`https://<your dashboard domain>` and sign in. SSO coverage and recovery are in
[OPERATIONS.md](OPERATIONS.md#single-sign-on-sso).

## 5. Install a first app

```bash
hola catalog              # browse; add --refresh to fetch the newest catalog
hola install <appId>      # e.g. hola install uptime-kuma
hola deployments          # find its deployment id and URL
hola show <deploymentId>
```

`hola install` waits for the install job and, if it fails, prints the job id,
the reason and the next command to run. Installing an app version the server
has not seen yet refreshes the catalog once automatically; `hola install --refresh`
forces a refresh first, and `hola refresh` refreshes every catalog source.

## 6. Open it and check that data persists

Open the URL `hola show <deploymentId>` prints, create something in the app,
then:

```bash
hola restart <deploymentId>
```

Reload the app: what you created must still be there. App data lives in Docker
volumes that survive restarts, upgrades and `hola update`; see
[OPERATIONS.md](OPERATIONS.md#data-layout).

## When something fails

```bash
hola doctor                       # checks this machine, the server and its health
hola doctor --host user@your-host # adds the host checks (memory, disk, ports, Docker)
hola logs <deploymentId>          # an app's logs, or why it has none yet
```

Every check `hola doctor` prints that is not a pass names what to do. To ask
for help, create a support bundle; it is redacted (no tokens, passwords, keys or
cookies), shown to you in full first, and written only after you confirm:

```bash
hola doctor --export hola-support.json
```

The bundle is a local file. Nothing is uploaded; you decide whether to share it.
