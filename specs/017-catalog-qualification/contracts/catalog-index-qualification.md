# Contract: `catalog.json` → `apps[].qualification`

Optional object per app, emitted by `bin/build-catalog.sh` from `qualification/<app>.json`; validated by `schemas/catalog.schema.json`. Servers that do not know it ignore it (unknown index keys are ignored).

```json
"qualification": {
  "level": "community",
  "criteriaVersion": 1,
  "assessedVersion": "2.1.4",
  "assessedAt": "2026-12-15",
  "assessedBy": "registry-api",
  "platform": null,
  "limitations": [
    { "summary": "…", "severity": "degraded", "issues": ["https://github.com/try-hola/apps/issues/161"] }
  ],
  "evidenceUrl": "https://github.com/try-hola/apps/blob/main/qualification/immich.json"
}
```

Generator rules:
- `assessed*`/`platform` come from the **qualifying run at the current stable version** when the declared level is `verified`, else from the **latest run**.
- Declared `verified` with no qualifying run at the current `package.json` version → `level: "community"`, `declaredLevel: "verified"`, `invalidated: "Verified at <old>; bundle <new> has not been qualified"`.
- No record → no `qualification` key (CI fails earlier; the generator stays tolerant).
- `evidenceUrl` base: `CATALOG_EVIDENCE_BASE` (default `https://github.com/try-hola/apps/blob/main/qualification`).
