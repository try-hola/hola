# Roll back and recover (draft)

> **Draft — awaiting owner approval; not a published release**

What an operator does if the candidate misbehaves. It links the existing procedures instead of
copying them, so there is one place to fix each.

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

## Roll back the platform

Install the previous release tag over the current one:

```bash
hola update --host user@host --ref <previous tag>
```

Pinning a tag skips the CLI self-update. The update takes a pre-upgrade snapshot of the
configuration, certificate store and control-plane volume first, so the operator can also
restore from that snapshot. See [Operator handbook: Update](../../operator-handbook.md#update).

## Roll back one app

```bash
hola rollback <deploymentId> --restore-data
```

`--restore-data` restores the app's pre-upgrade data snapshot as well. Details:
[Operator handbook: Update](../../operator-handbook.md#update) and
[Operations: pre-upgrade snapshots](../../OPERATIONS.md#pre-upgrade-snapshots-and-data-aware-rollback).

## Recover on a replacement host

Follow [Disaster recovery](../../DISASTER_RECOVERY.md). Its disposable-VM drill has **not** been
run ([section 8](../../DISASTER_RECOVERY.md#8-verification-and-the-vm-drill-not-run)), so the
procedure is documented but not demonstrated end to end.

## Backup, restore and troubleshooting

[Operator handbook: Backup](../../operator-handbook.md#backup),
[Restore](../../operator-handbook.md#restore) and
[Troubleshoot](../../operator-handbook.md#troubleshoot). Run `hola doctor` first.
