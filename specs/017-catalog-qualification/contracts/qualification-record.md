# Contract: Qualification record (`try-hola/apps/qualification/<app>.json`)

Machine form: `schemas/qualification.schema.json` (JSON Schema 2020-12). Semantic rules: `bin/validate-qualification.mjs`. Entities: `../data-model.md`.

## Cases (criteriaVersion 1)

| Case | Passes when (on a real disposable host unless noted) |
|---|---|
| `anonymous-pull` | The bundle and every compose image resolve without credentials. A `registry-api` run proves manifest-level resolution; a `vm` run proves the pull. |
| `image-pins` | Every compose image is `repo:tag@sha256:<64 hex>` (static; any environment). |
| `install` | Installs from the catalog unattended (secrets generated, documented required values supplied) and the deployment reaches `running`. |
| `ingress` | Reachable at `https://<name>.<base>` with a trusted certificate; no host ports. |
| `auth` | The declared `auth` mode works end to end (OIDC login / forward-auth gate / LDAP bind). `not-applicable` only for an app declaring no `auth` block, with the reason. |
| `initialization` | First-run initialisation completes without manual steps beyond documented ones (admin creation, schema seeding, init containers exit 0). |
| `persistence-restart` | Data written through the app survives `hola` restart of the deployment. |
| `upgrade` | Promote from the previous bundle version preserves data; `upgrade` metadata matches the hazard audit. |
| `uninstall-reinstall` | Uninstall leaves no containers/networks; reinstall under the same name succeeds. |
| `backup` | A backup runs every declared pre/post hook (one per database participation) and captures the data root. |
| `restore` | Restoring that backup into a fresh install returns the written data. |
| `privileges` | Every declared elevated permission / provider grant is shown for consent and only applied when consented. `not-applicable` when none is declared. |
| `resources` | Idle RAM and disk after install are measured and recorded in `evidence`. |
| `architecture` | Every image publishes `linux/amd64` (the architecture Hola's qualification VMs run). The run's `evidence` lists which images also publish `linux/arm64`; an image without arm64 is noted in the reason, not failed, because arm64 hosts are not yet a supported qualification target (readiness task 33). `fail` when an image lacks amd64. |
| `documentation` | The app README states auth mode, data locations, required values, upgrade notes and every limitation in the record. |

## Example (abridged)

```json
{
  "app": "postiz",
  "criteriaVersion": 1,
  "level": "experimental",
  "levelReason": "Backend can die after a host reboot (apps#134); the platform's boot heal is unverified on a real host.",
  "flagship": false,
  "limitations": [
    { "id": "boot-race", "severity": "blocking", "summary": "…", "issues": ["https://github.com/try-hola/apps/issues/134"] }
  ],
  "upgradeAudit": { "datastores": ["postgres:postiz-postgres", "postgres:temporal-postgres", "redis:postiz-redis"], "hazards": ["H1", "H3", "H7"], "metadata": "complete", "notes": "…", "issues": [] },
  "backupCoverage": { "accepts": true, "databaseServices": ["postiz-postgres", "temporal-postgres", "postiz-redis"], "hookedServices": ["postiz-postgres", "temporal-postgres"], "gaps": ["postiz-redis: queue state, copied live"] },
  "runs": [
    { "id": "2026-12-15-registry", "date": "2026-12-15", "bundleVersion": "2.2.2", "bundleDigest": "sha256:…",
      "platform": { "release": null, "reason": "registry check, no host" }, "os": null, "arch": null,
      "environment": { "kind": "registry-api", "description": "devcontainer, anonymous Docker Registry v2 API" },
      "command": "node bin/check-registry.mjs --record 2026-12-15", "harnessRef": "try-hola/apps@<sha>",
      "cases": { "install": { "status": "not-run", "reason": "needs a disposable VM (bin/vm-catalog-test); none available" }, "…": {} } }
  ]
}
```

## Harness rows

`bin/vm-catalog-test --qualification-out DIR` writes one `Run` per app (research R5 mapping). Rows are drafts to append to `runs[]`; the maintainer completes the cases the harness does not exercise.

## Validator CLI

`node bin/validate-qualification.mjs` — every record vs `catalog.json` and `src/`. `node bin/validate-qualification.mjs --record <file> --bundle <dir>` — one record against one bundle directory (used for the sample). Exit 1 on any error; warnings printed, exit 0.
