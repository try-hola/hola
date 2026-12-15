# Contract: `bin/vm-capture`

```bash
bin/vm-capture --release cli-vX.Y.Z[-rc.N] [--out DIR] [--keep-on-fail] [--dry-run] [-h]
```

| Exit | Meaning |
|---|---|
| 0 | captures written and `launch sanitize` passed (`SANITIZE.txt` = PASS) |
| 1 | a capture step failed, or sanitization failed (output kept, marked `UNSANITIZED`) |
| 2 | usage error |
| 3 | blocked before any VM exists; the reason is printed: inexact tag, tag not on origin, no committed `QUALIFIED` report for the tag, no test CA, a Proxmox variable missing, `ffmpeg` or Playwright missing |

Order of refusals: tag shape → origin → qualification report → test CA → Proxmox variables → tools.
A qualification report counts only when it is tracked by git and unmodified against `HEAD`,
names the tag as `candidate.ref`, is not a dry run, and is `QUALIFIED` both in its `verdict`
field and by `qr_verdict` (`bin/lib/qualify-report.sh`) recomputed over its cases.

The output directory gets an `UNSANITIZED` marker as soon as it is created; only a run that
exits 0 removes it, so a crashed or killed run's output is marked too.
`--dry-run` fakes every VM/CLI/browser/ffmpeg step, still runs the refusals for the tag shape
and the sanitization of whatever the dry run wrote, and must never be cited as capture evidence.

Flow (real run): `vm-create` → `vm-wait-ssh` → settle → render env (generated admin key; Authentik
mode) → trusted-TLS runtime → `hola bootstrap --ref <tag>` with timed transcript → trusted-TLS
Traefik cert → install `homepage`, `dozzle --grant container-logs@1`, `backrest --grant backup@1`
via `at_install` → `bin/lib/capture.mjs` (screens, install replay, demo) → `ffmpeg` (GIF) →
`launch sanitize` with the run's known-secrets file → teardown (`vm-destroy`, or snapshot with
`--keep-on-fail`).

Secrets: the admin key and the Authentik password exist only in process environment and a
0600 known-secrets file created with `mktemp` OUTSIDE the output directory (so the scan never reads,
and never self-matches, it) and deleted at exit; they are never on a
command line or in stdout.
