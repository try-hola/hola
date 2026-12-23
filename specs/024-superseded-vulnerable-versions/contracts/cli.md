# Contract: CLI (spec 024)

## `hola install <app>[@version] | <oci-ref>`

New flags: `--allow-superseded`, `--allow-exploited` (operator only; implies `--allow-superseded`).

- When the draft carries an assessment, the CLI prints it before finalizing (text below). Without the needed flag it stops with exit 1 before calling install, naming the flag; with it, it installs.
- Server refusals (409/403) print the server message and exit 1 (`--json`: the error document with `code`).

Text (one block, plain language):

```
Superseded: 1.4.10 has a waived vulnerability that 1.4.11 fixes.
  CVE-2026-111497 (docker.io/example/app) — waived: <reason>  [known exploited]
  Tracking issue: https://github.com/try-hola/apps/issues/…
  Known-exploited information as of 2026-12-22.
  Install 1.4.11 instead, or pass --allow-superseded to install 1.4.10 anyway.
```

`unverified`: "Could not check whether <fixedVersion> fixes the waived vulnerabilities of <version>: <reason>." `superseded-exploited` ends with "Only the server's operator can install it, with --allow-exploited; the override is logged."

## `hola upgrade <id> --app-version <v>`

Same two flags, forwarded to promote.

## `hola rollback <id>`

Prints the response's `supersession` as a warning line block ("Rolled back onto <v>, which has a waived vulnerability that <fixed> fixes …"). Never changes the exit code.

## `hola show <id>`

Runs the update check after the deployment read and prints "Update <latest> fixes a waived vulnerability: …" (or the unverified line). `--json` adds `updateCheck` to the document.

## `hola deployments`

A row whose `updateFixNotice` is set shows `fixes waived vuln` (or `fixes known-exploited vuln`) next to the update marker; `--json` carries the field.
