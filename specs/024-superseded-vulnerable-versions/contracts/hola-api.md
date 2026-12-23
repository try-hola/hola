# Contract: Hola API surfaces (spec 024)

All types in `@hola/shared` (`supersession.ts`); see [data-model.md](../data-model.md).

## Draft creation (`POST /api/drafts`, `POST /api/install-from-ref` then `GET /api/drafts/:id`)

Response and draft read carry `supersession?: SupersessionAssessment`. Absent means no rule applies. Never settable by a draft patch.

## Install (`POST /api/deployments`)

Request adds `allowSuperseded?: boolean`, `allowExploited?: boolean`.

| Draft assessment | Flags | Result |
|---|---|---|
| none | any | proceeds; flags ignored, nothing recorded |
| `superseded` / `unverified` | no `allowSuperseded`, no `allowExploited` | **409** `SUPERSEDED_VERSION`, details `{ supersession }` |
| `superseded` / `unverified` | `allowSuperseded` (or `allowExploited` by an operator) | proceeds; `release.supersession = { kind: 'confirmed', … }` |
| `superseded-exploited` | no `allowExploited` | **409** `SUPERSEDED_EXPLOITED`, details `{ supersession }` |
| `superseded-exploited` | `allowExploited` by a `manage:system` principal | proceeds; `release.supersession = { kind: 'exploited-override', by, at }`; warn log |
| any | `allowExploited` by a principal without `manage:system` | **403** before anything else; warn log |

The message names the candidate version, the fixed version, each finding (id, repository) and the flag/field that allows it.

## Promote (`POST /api/deployments/:id/promote`)

Same two fields and the same table, applied to the draft built for the target version.

## Rollback (`POST /api/deployments/:id/rollback`)

Never refused by this feature. Response adds `supersession?: SupersessionAssessment` (warning). The job payload carries `supersession`. Log: `warn` "Rolling back onto a superseded version" with `{ deploymentId, targetReleaseId, version, fixedVersion, advisoryIds, knownExploited }`.

## Deployment detail / list

`updateFixNotice?: SupersessionAssessment` (shown while installed and latest versions match the stored check). `rollbackTarget.supersession?` on the detail (computed without pulling).

## Update check (`GET /api/deployments/:id/update-check`)

Adds `fixesWaivedFindings?: SupersessionAssessment` when an update is available and the installed release's verified summary has applicable waived findings that the target's verified summary does not list (`superseded`/`superseded-exploited`), or the target cannot be verified (`unverified`).
