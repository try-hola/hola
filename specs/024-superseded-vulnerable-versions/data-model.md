# Data Model: Superseded Vulnerable Versions

All types live in `packages/shared/src/supersession.ts` (re-exported from `@hola/shared`) unless noted.

## Scan summary additions (amendment A2, `supply-chain.ts`)

```ts
type NotAffectedJustification =
  | 'component_not_present'
  | 'vulnerable_code_not_present'
  | 'vulnerable_code_not_in_execute_path'
  | 'vulnerable_code_cannot_be_controlled_by_adversary'
  | 'inline_mitigations_already_exist';

type ScanWaiver = { id; repository; expires; reason?; issue?; notAffected?: NotAffectedJustification };

type KevRecord = {
  catalogVersion: string;   // ≤ 32 chars, [0-9A-Za-z._-]
  dateReleased: string;     // ISO-8601 date-time or date, ≤ 64
  sha256: string;           // 64 lowercase hex
  exploited: string[];      // advisory ids (ADVISORY_ID rule), de-duplicated, ≤ 10000
};

type ScanSummaryView = { …existing; kev?: KevRecord };
```

## Supersession assessment

```ts
type SupersessionStatus = 'superseded' | 'superseded-exploited' | 'unverified';

type SupersededFinding = {
  id: string;
  repository: string;
  reason?: string;
  issue?: string;
  /** true/false from a KEV record; null when no summary used carried one. */
  exploited: boolean | null;
};

type SupersessionAssessment = {
  status: SupersessionStatus;
  version: string;          // the candidate (or installed) version
  fixedVersion: string;     // newest eligible version on the candidate's channel
  fixedChannel?: string;
  findings: SupersededFinding[];   // ≥ 1
  kev?: { catalogVersion: string; dateReleased: string; stale: boolean };
  reason?: string;          // present iff status === 'unverified'
  assessedAt: string;       // ISO-8601
};

type SupersessionAcknowledgementKind = 'confirmed' | 'exploited-override';

type SupersessionAcknowledgement = {
  kind: SupersessionAcknowledgementKind;
  by?: string;              // actor label (as grant history uses)
  at: string;
  assessment: SupersessionAssessment;
};

type UpdateFixNotice = {
  installedVersion: string;
  latestVersion: string;
  assessment: SupersessionAssessment;
};
```

**Rules**

- No assessment (`undefined`) when: no verified candidate summary; no applicable waiver (all have `notAffected`, or none); no newer eligible version; or the verified fixed summary still lists every applicable finding.
- `superseded-exploited` iff some fixed finding has `exploited === true`.
- `unverified` lists every applicable waived finding (fix status unknown); `exploited` from the candidate's own KEV record.
- `requiredAcknowledgement(a)`: `undefined` → `none`; `superseded`/`unverified` → `confirm`; `superseded-exploited` → `override`.

## Where they are carried

| Holder | Field | Notes |
|---|---|---|
| `Draft` (server `draft.ts`), `CreateDraftResponse`, `GetDraftResponse` | `supersession?: SupersessionAssessment` | server-computed; stripped from client patches |
| `FinalizedManifest` | `supersession?` | copied at finalize |
| `CreateDeploymentFromDraftRequest` | `allowSuperseded?: boolean; allowExploited?: boolean` | plus server-set `supersessionActor?: string` |
| `PromoteDeploymentRequest` (API) / `PromoteRequest` (service) | same two flags (+ actor) | |
| `Release` | `supersession?: SupersessionAcknowledgement` | only when an acknowledgement was required and given |
| `EnhancedDeploymentDetail` (stored) | `updateFixNotice?: UpdateFixNotice` | persisted |
| `DeploymentListItem`, `DeploymentDetail` | `updateFixNotice?: SupersessionAssessment` | projected while versions match |
| `GetDeploymentUpdateCheckResponse` | `fixesWaivedFindings?: SupersessionAssessment` | |
| `RollbackResponse` | `supersession?: SupersessionAssessment` | warning only |
| `RollbackTarget` | `supersession?: SupersessionAssessment` | no-pull computation |

## Error details (409)

```ts
{ code: 'SUPERSEDED_VERSION' | 'SUPERSEDED_EXPLOITED', supersession: SupersessionAssessment }
```

## try-hola/apps

- `security/waivers.json` entry: `notAffected?: NotAffectedJustification`.
- `security/kev-snapshot.json`: `{ source: "https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json", catalogVersion, dateReleased, sha256, retrievedAt, count, idsSha256, cveIDs: string[] }` (sorted, unique, `count === cveIDs.length`, `idsSha256` = sha256 of `cveIDs.join('\n')`; `sha256` = digest of the feed bytes, informational since the feed itself is not committed), schema `schemas/kev-snapshot.schema.json`.
