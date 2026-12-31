# Release notes: stable-channel public beta (draft)

> **Draft — awaiting owner approval; not a published release**

These notes describe the public beta that the release candidate record would produce. They are
a draft for the owner to review. Nothing here has been tagged, published or announced, and no
claim below is stronger than what the repository can show today.

## Which build these notes describe

The values below are generated from [`candidate.json`](../candidate.json) and nowhere else, so
the notes cannot disagree with the record. While the record says the candidate is not frozen,
these notes describe no shippable build.

<!-- candidate:begin -->

_Generated from `docs/release/candidate.json` by `decision render`; do not edit._

| Field | Value |
| --- | --- |
| Version | not chosen |
| Tag to be created | none (candidate version not chosen by the owner) |
| Platform commit | `3fddb4eae17da7987ba62e069b62c9d3de0b6e21` |
| Catalog commit | `08949990ea68e16e620d9189185183aff62ad862` |
| Artifacts built | 0 of 7 |
| Catalog bundles | 34 (digests resolved: 34) |
| Last verified | 2026-12-15 |
| Fingerprint | `9e4dc47341e6f23c510e7638916ddeaf2f25a5036553f5892a1208804b0031a0` |
| Frozen | no |

Not frozen because:

- tagToBe is null: candidate version not chosen by the owner
- 7 artifact(s) notBuilt: no release has been built from this commit

<!-- candidate:end -->

The current go/no-go decision is in [GO_NO_GO.md](../GO_NO_GO.md). Every open item that stands
between this draft and a release is in the [readiness ledger](../LEDGER.md).

## What is in the beta

- A single-host platform installed with `hola bootstrap`: Traefik as the default ingress,
  single sign-on through Authentik, a dashboard, and the `hola` command-line tool.
- A remote app catalog read from `try-hola/apps` as OCI bundles. The bundles in
  the candidate record are listed in the block above; each carries a qualification level.
- Guarded app lifecycle: install, upgrade, data-aware rollback, backup and restore through
  provider contracts, and per-app network isolation with reviewed privilege grants.
- Platform update with `hola update`, which takes a pre-upgrade snapshot first.

## What is not in the beta

- A published, signed release. Until the first signed release exists
  ([hola#652](https://github.com/try-hola/hola/issues/652)) the installer refuses every
  published release unless the operator opts in to unverified installs
  ([hola#695](https://github.com/try-hola/hola/issues/695)).
- Real-host qualification of this candidate. The harness needs infrastructure the project owner
  has not yet provided; the ledger records each missing case as NOT RUN.
- A public website, announcement or community launch. Those wait for the owner.

## Supported hosts

See the [host support matrix](../../host-support.md), which separates what has been run from
what is only expected to work. It is the single source; these notes add nothing to it.

## Known limitations

- Private ingress through Tailscale is **experimental**: it has never been verified on a real
  tailnet ([hola#593](https://github.com/try-hola/hola/issues/593)) and is excluded from
  supported claims.
- MCP aggregation across apps is not shipped. Only the individual app MCP capabilities that
  exist today are documented.
- Catalog qualification levels are `community` for almost every app and `experimental` for one.
  No level is "verified": the recorded checks ran against the registry, not on a disposable host.
- Restoring a restore provider from its own captures is circular
  ([hola#499](https://github.com/try-hola/hola/issues/499)); the disaster-recovery guide says
  how to bootstrap it.
- Replacement-host recovery and the real-host negative isolation, consent and authentication
  tests have not been run. See [Disaster recovery](../../DISASTER_RECOVERY.md#8-verification-and-the-vm-drill-not-run).
- Sign-in is not restricted by group. Any account in the built-in Authentik can sign in to the
  dashboard (read-only, including logs) and to every app that uses Authentik sign-in, unless
  the app limits groups itself. On a single-operator host that account is yours; do not create
  Authentik accounts for anyone else until
  [hola#156](https://github.com/try-hola/hola/issues/156) adds a default access group.

## Data-loss and security caveats

The open security and data-loss items are tracked in the [ledger](../LEDGER.md) with their
risk class and the issue each rests on. Read the residual-risk table in
[GO_NO_GO.md](../GO_NO_GO.md) before relying on any of the features above.

## How to verify and install

See [Verify and install](VERIFY_AND_INSTALL.md), [Rollback and recovery](ROLLBACK_AND_RECOVERY.md)
and [Release order](RELEASE_ORDER.md).
