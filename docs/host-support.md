# Host support matrix

This page lists which hosts Hola has actually been run on and which it is only expected to
work on. It covers the code on `main` as of 2026-12-15. That code is merged but not tagged;
the latest tagged stable release is `cli-v0.10.0`.

The columns mean:

- **Tested** means a recorded project run exercised it. That evidence is cited in the row.
  Every recorded end-to-end host run so far comes from **before** this batch of changes.
  None has been run against the current candidate yet, so treat even the tested rows as
  needing a re-run.
- **Expected (untested)** means the code and the published artifacts are meant to support
  it, but no recorded project run exists.
- **Not supported** means it is known not to work, or no artifact is published for it.

The memory, disk and port requirements are on the
[Getting started requirements](GETTING_STARTED.md#1-requirements) page, which is the single
source for those numbers. `hola bootstrap` and `hola doctor --host` check them on the host.

## The server host

| Dimension | Tested | Expected (untested) | Not supported | Evidence |
|---|---|---|---|---|
| OS | Ubuntu 24.04 LTS (`noble`), as a disposable Proxmox VM | Other current Linux distributions that run Docker Engine | Windows and macOS as the **server** host | `bin/proxmox-build-template` (default image `noble-server-cloudimg-amd64`); [GETTING_STARTED.md](GETTING_STARTED.md#1-requirements) |
| CPU | x86_64 (amd64) | arm64: images are published for `linux/arm64`, but no arm64 host has been run | 32-bit CPUs | `.github/workflows/cli-release.yml` (`platforms: linux/amd64,linux/arm64`) |
| Docker | Docker Engine as installed on the test VMs; the CI real-Docker lane on GitHub's `ubuntu-latest` runners | Any current Docker Engine. No minimum version has been established | Not known to work: rootless Docker and Podman have never been exercised (the server needs a Docker socket) | [GETTING_STARTED.md](GETTING_STARTED.md#1-requirements); `.github/workflows/` |
| Compose | The Compose v2 plugin (`docker compose`) | Any current v2 plugin | Compose v1 (`docker-compose`): the installer refuses it | `packages/compose/scripts/install.sh` |
| Memory, disk, ports | See [requirements](GETTING_STARTED.md#1-requirements) | | | `hola bootstrap` preflight; `hola doctor --host` |
| DNS | `sslip.io` names on test VMs | A wildcard A record, or one record per app, under your base domain | Made-up internal names (`*.lan`) with SSO, because the certificate is not trusted ([GETTING_STARTED.md](GETTING_STARTED.md#lan-only-without-a-public-ip-or-port-forwarding)) | `bin/vm-test-ca` |
| TLS | A private test CA on disposable VMs (spec 009) | Let's Encrypt HTTP-01 (default) and DNS-01 through Route 53 or Cloudflare (`ACME_DNS_PROVIDER`). There is no recorded project run of real Let's Encrypt issuance | Any other DNS-01 provider (only Route 53 and Cloudflare are wired) | `bin/vm-test-ca`; `packages/compose/docker-compose.dns01.yml`; [compose README](../packages/compose/README.md#private--homelab-tls-dns-01) |
| Private ingress | none | Tailscale (**experimental**: never verified on a real tailnet) | | [TAILSCALE_INGRESS.md](TAILSCALE_INGRESS.md) |

## The operator's machine (the `hola` CLI)

| Platform | Tested | Expected (untested) | Not supported | Evidence |
|---|---|---|---|---|
| Linux x86_64 | CI runs the CLI test suite on `ubuntu-latest`; the VM end-to-end runs drive the CLI from Linux | | | `.github/workflows/ci-bun.yml` |
| Linux arm64, macOS x86_64, macOS arm64 | | A binary is published for each | | `.github/workflows/cli-release.yml` (`linux-x64 linux-arm64 darwin-x64 darwin-arm64`) |
| Windows | | WSL, using the Linux binary | Native Windows: no binary is published | `.github/workflows/cli-release.yml` |

## What is needed to move a row to Tested

The release candidate must be run on the host shape, with the result recorded as release
ledger evidence (`docs/release/ledger.json`). As of 2026-12-15, no such run exists for this
candidate. That is a blocker on readiness task 33 in the ledger.
