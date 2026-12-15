# Data Model: spec 012

All records persist in the existing per-deployment `deployments/<id>/metadata.json` (`EnhancedDeploymentDetail`) unless stated. Every new field is optional and absent on pre-feature records.

## Deployment record additions (`EnhancedDeploymentDetail`)

| Field | Type | Written by | Meaning |
|---|---|---|---|
| `grantedElevated` | `ElevatedGrantRecord[]` | createFromDraft, promote, addGrants, revokeGrant | elevated permissions the operator consented to |
| `legacyElevated` | `{ releaseId: string; grants: { type: ElevatedPermissionType; service: string }[]; migratedAt: string }` | `migrateLegacyElevatedGrants` (once) | pre-feature privileged/escalation use, honoured only while `currentReleaseId === releaseId` |
| `grantHistory` | `GrantHistoryEntry[]` | every grant change | append-only audit |
| (existing) `grantedContracts`, `grantedPrivileges`, `legacyGrantedPrivileges` | — | now also promote/addGrants/revokeGrant | unchanged semantics (#496, F06) |

### `ElevatedGrantRecord`
`{ id: string /* "<type>:<service>" */; type: ElevatedPermissionType; service: string; reason: string; consentedAt: string; consentedBy?: string; releaseId?: string }`

### `GrantHistoryEntry`
`{ at: string; action: 'consented' | 'declined' | 'revoked' | 'carried' | 'dropped' | 'legacy-migrated' | 'reverted'; grant: string /* contract ref | elevated id | 'legacy:apps-data' | '*' (reverted) */; kinds?: string[]; principal?: string; releaseId?: string; note?: string }`

`reverted` (integration with spec 014 FR-003): a promote whose deploy job failed before `up` is reverted, and its grant changes with it. The promote snapshots the grant fields above (absent stays absent) into the job payload under the lock, before recording its answers; the revert restores them before re-rendering the previous release, except a grant revoked after the promote (never re-granted). One `reverted` entry, `grant: '*'`, `releaseId` = the release that never ran, `note` naming anything withheld; the upgrade's own entries stay.

Validation: `action` from the closed set; `grant` non-empty; history only appended, never edited or truncated.

## Grant id space

| Id form | Example | Source |
|---|---|---|
| contract ref | `backup@1` | manifest `provides` |
| elevated | `privileged:gitea-runner`, `allow-privilege-escalation:webtop` | manifest `security.elevated[].services` |
| legacy | `legacy:apps-data`, `legacy:privileged:gitea-runner` | migrated stamps |

## `GrantDelta` (computed, not stored)
`{ carried: GrantRef[]; added: GrantRef[]; removed: GrantRef[] }`, `GrantRef = { id; kind: 'contract' | 'elevated' | 'legacy'; impact: string; privileges?: string[] }`

## Manifest `security.elevated[]` (bundle manifest)
`{ type: 'allow-privilege-escalation' | 'privileged'; reason: string; services?: string[] }` — `services` required, non-empty, for `privileged`.

## Platform attachment (computed)
`{ container: string; network: string; reason: 'routing' | 'contract' | 'directory' | 'identity' }`. Desired set from deployments; actual set from `docker inspect <container>`.

State: desired ∖ actual → connect; (actual ∩ app networks) ∖ desired → disconnect; before `down` → disconnect all for the app.

## Isolation mode (host)
`HOLA_APP_NETWORK_ISOLATION`: `enforce` (default) | `legacy`. Unknown → `enforce` + warning. Surfaced on `SystemStatus.networkIsolation = { mode, reason? }`.

## Browser session (`config/sessions.json`, 0600)
`{ version: 1; sessions: SessionRecord[] }`, `SessionRecord = { idHash: string; principalId: string; keyFingerprint: string; createdAt: string; lastSeenAt: string; userAgent?: string }`.
Lifecycle: created at login → `lastSeenAt` refreshed (at most once a minute) on use → removed at logout / revoke / revoke-all; invalid when idle > 12 h, age > 30 d, or `keyFingerprint` ≠ current admin key. Public id for listing/revocation = `idHash.slice(0, 12)`.

## Fences
- `config/legacy-elevated-migration.json` — written before any record is stamped (fail-closed order, as F06).
