# Hola quickstart

Hola installs and manages self-hosted apps on **one Linux server you own**. You control the
server from your laptop with the `hola` command and a web dashboard. Every app gets its own
HTTPS address. The dashboard and apps that declare SSO use the same Hola sign-in.

Hola is a **single-host, single-operator public beta**. The latest tagged stable release is
`cli-v0.10.0`. Newer work on `main` is merged but not yet in a tagged release.

> **This page describes the next release, which is the code on `main`.** Until that release
> is tagged, it differs in two ways. No published release carries a signed `SHA256SUMS` yet
> ([#652](https://github.com/try-hola/hola/issues/652)), so the installer stops unless you
> explicitly accept an unverified release with `HOLA_ALLOW_UNSIGNED=1`
> ([#695](https://github.com/try-hola/hola/issues/695)). And the CLI you get that way
> (`cli-v0.10.0`, or `cli-v0.11.0-rc.18` with `--prerelease`) predates this page: its
> `hola bootstrap` does not verify the bundle it downloads, and it has no `hola doctor`.

> This page is the short version. [Getting started](GETTING_STARTED.md) is the full first-run
> guide, with requirements, LAN-only TLS and troubleshooting. Nobody outside the project has
> tested this quickstart from start to finish yet. If a step does not match what you see,
> please [open an issue](https://github.com/try-hola/hola/issues).

## What you need

- A Linux server (Ubuntu 24.04 is the only distribution the project has tested) with Docker
  Engine and the Compose v2 plugin, SSH access, and ports 80 and 443 free.
- Enough memory and disk for Hola and its single sign-on service. The numbers are on the
  [requirements](GETTING_STARTED.md#1-requirements) page, and `hola bootstrap` checks them
  for you.
- A domain name: one address for the dashboard, plus a wildcard (or one record per app)
  under a base domain. A LAN-only host works with DNS-01 certificates; see
  [DNS and TLS](GETTING_STARTED.md#3-dns-and-tls).
- A laptop running Linux or macOS for the `hola` command.

The [host support matrix](host-support.md) shows which setups have been tested and which
are only expected to work.

## 1. Install the `hola` command (on your laptop)

```bash
curl -fsSL https://raw.githubusercontent.com/try-hola/hola/main/cli-install.sh | sh
```

The installer checks the binary against the release's `SHA256SUMS`. If `cosign` is
installed, it also checks the signature on that file. See
[artifact trust](release/ARTIFACT_TRUST.md).

## 2. Set up the server

```bash
hola bootstrap --host user@your-server --dry-run   # shows every step, changes nothing
hola bootstrap --host user@your-server
```

`hola bootstrap` asks for your domains, checks the server, downloads the release bundle and
verifies its signature, writes the configuration and starts Hola. When it finishes, it prints a sign-in link.

## 3. Sign in

Open the link to set your admin password, then open `https://<your dashboard domain>`. If you
lost the link, this command fetches it again:

```bash
hola credentials --host user@your-server
```

## 4. Install an app

```bash
hola catalog                # browse the catalog
hola install uptime-kuma    # or any app id from the catalog
hola deployments            # shows the app's address
```

You can also do all of this from the dashboard.

## If something goes wrong

```bash
hola doctor --host user@your-server
```

Every problem `hola doctor` reports comes with what to do about it.

## What Hola does not do yet

- **No scheduled backups and no one-click platform restore.** Apps can be backed up through
  a backup app from the catalog (Backrest), and a new install can restore from it. Backing up
  Hola itself is a manual procedure. See the [operator handbook](operator-handbook.md#backup).
- **No notifications.**
- **Platform-wide MCP aggregation is unshipped.** The implementation on `main` is off by
  default and awaiting release qualification. Some catalog apps serve their own MCP endpoint.
  See [MCP client setup](mcp-clients.md).
- **Private Tailscale access is experimental.** It has not been verified on a real tailnet.

## Next

- [Operator handbook](operator-handbook.md): updates, backups, credentials, uninstall.
- [Security model](security/threat-model.md): what Hola trusts and where the limits are.
- [Extending Hola](extending.md): custom catalogs, app manifests, the API.
