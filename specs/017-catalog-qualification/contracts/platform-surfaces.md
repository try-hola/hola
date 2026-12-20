# Contract: platform surfaces (try-hola/hola)

## `@hola/shared` — `packages/shared/src/catalog-qualification.ts`

```ts
export const QUALIFICATION_LEVELS = ['verified', 'community', 'experimental'] as const;
export type QualificationLevel = (typeof QUALIFICATION_LEVELS)[number];
export type QualificationSeverity = 'blocking' | 'degraded' | 'informational';
export type QualificationLimitation = { summary: string; severity: QualificationSeverity; issues: string[] };
export type CatalogQualification = {
  level: QualificationLevel;
  declaredLevel?: QualificationLevel;
  criteriaVersion: number;
  assessedVersion?: string;
  assessedAt?: string;
  assessedBy?: string;
  platform?: string | null;
  limitations: QualificationLimitation[];
  evidenceUrl?: string;
  invalidated?: string;
};
export function coerceCatalogQualification(raw: unknown): CatalogQualification | undefined;
export function displayedQualification(q: CatalogQualification, runningVersion: string, offeredVersion?: string | null): CatalogQualification;
```

- `coerceCatalogQualification`: non-object or unknown `level` → `undefined`; unknown severity → `informational`; drops non-https issue/evidence URLs, empty summaries, malformed dates; caps limitation summaries at 500 chars and the list at 20.
- `displayedQualification`: lowering only. Any level with a `blocking` limitation → `experimental` (+ `declaredLevel`, `invalidated`). `verified` → `community` (+ `declaredLevel`, `invalidated`) when `assessedAt`/`assessedVersion`/`platform` missing, when `assessedBy` is not `vm`, when `offeredVersion` is given and differs from `assessedVersion` (null: no stable version offered), when `runningVersion` is `unknown`/unparseable, or when `major.minor` differs. Platform strings accept `0.12.0`, `v0.12.0`, `cli-v0.12.0-rc.1`.
- `CatalogApp.qualification?: CatalogQualification` (one optional field in `index.ts`).

## Server — `services/core/catalog.ts`

`RemoteCatalog.apps[].qualification?: unknown`; `mapAppFromVersions` adds `qualification` = `displayedQualification(coerce(raw), runningHolaVersion(), <the version it advertises> ?? null)` **only when `source.id === 'hola'`** (the built-in official source). Served by `GET /api/catalog/apps` and `GET /api/catalog/apps/:id` unchanged otherwise. Never read by drafts, deployments or lifecycle.

## SDK

No code change: the SDK returns `GetCatalogAppsResponse`/`GetCatalogAppResponse` from `@hola/shared`, so the field is typed for SDK users automatically.

## CLI — `hola catalog`

Per-app line gains a suffix for official apps: `[Verified 2026-12-20]`, `[Community]`, `[Experimental · 2 limitations]`, `[Not assessed]`; a lowered level appends ` (previously verified)` (or ` (declared <level>)`), the dashboard's note (see the amendment below). `--json` carries the object verbatim.

## Web — `components/ui/QualificationBadge.tsx`

Props: `{ qualification?: CatalogQualification; compact?: boolean }`. Renders a pill (`data-level`) with the label from `qualification-labels.ts` (`Verified`, `Community`, `Experimental`, `Not assessed`) inside a native `<details>`/`<summary>` disclosure (keyboard-operable; click/keypress does not bubble to the card). The panel lists assessed version, date, method (`assessedBy`), platform, the invalidation reason, limitations (severity + summary + issue links) and the evidence link. Only `level === 'verified'` produces the word "Verified" (a lowered level's note reads "previously verified" or "declared <level>"). One call site: `pages/Catalog.tsx` card meta row.

**Interface offered to prompt 06 (spec 016)**: import `QualificationBadge` and pass `app.qualification`; do not re-derive levels.

## Amendment (2026-12-20): one wording for a lowered level (hola#686)

The CLI suffix for a lowered level was ` (was Verified)`, which put the word "Verified" next to a
level that is not Verified, contrary to FR-016, while the dashboard said "previously verified". Both
now use `qualificationWasNote` from `@hola/shared` (`catalog-qualification.ts`): `previously verified`
for a lowered Verified record, `declared <level>` otherwise, and nothing when the level was not
lowered. The CLI renders it in parentheses after the label (`[Community (previously verified)]`,
`[Experimental · 1 limitation (declared community)]`); the dashboard pill renders the same text.
Only `level === 'verified'` produces the word "Verified" on either surface.
