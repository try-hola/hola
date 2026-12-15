# HTTP API contract changes (spec 012)

All errors use the existing envelope `{ error: { code, message, details } }`; `details.code` carries the specific code (same shape as `PROVIDER_EXISTS`).

## Install — `POST /api/deployments` (create from draft)
Request adds `elevatedConsents?: string[]` (ids `<type>:<service>`).
- 409/400 `ELEVATED_CONSENT_REQUIRED` — `details: { code, grants: [{ id, type, service, reason, impact }] }` when a declared elevated permission is not consented.
- Existing `GRANT_CONSENT_REQUIRED` unchanged.

## Draft — `GET /api/drafts/:id`, `POST /api/drafts`
`security.elevated[]` entries now carry `services: string[]` and `impact: string` (from `ELEVATED_IMPACT`).

## Upgrade — `POST /api/deployments/:id/promote`
Request adds: `grants?: string[]`, `declinedGrants?: string[]`, `elevatedConsents?: string[]`, `declinedElevated?: string[]`.
- `GRANT_CONSENT_REQUIRED` — `details: { code, contracts: string[], elevated: string[], delta: GrantDelta }` when any added grant is unanswered. Nothing is staged.

## Grants — new
- `POST /api/deployments/:id/grants` body `{ grants?: string[]; elevatedConsents?: string[] }` → `{ deploymentId, jobId? }`. 400 `GRANT_NOT_DECLARED` for an id the active release does not declare. Capability `manage:grants`.
- `DELETE /api/deployments/:id/grants/:grantId` (`grantId` URL-encoded: `backup@1`, `privileged:gitea-runner`, `legacy:apps-data`, `legacy:privileged:gitea-runner`) → `{ deploymentId, jobId? }`. 404 `GRANT_NOT_HELD`. Capability `manage:grants`.
- `GET /api/deployments/:id` → `contracts` adds `elevated: ElevatedGrantRecord[]`, `legacyElevated?`, `declaredNotGranted?: string[]` (each omitted when empty); the detail itself carries `grantHistory: GrantHistoryEntry[]`. `GET /api/system/status` carries `networkIsolation: { mode }`.

## Sessions
- `POST /api/auth/login` `{ key }` — only the admin API key; 401 otherwise; 429 `RATE_LIMITED` + `Retry-After` after 10 failures / 5 min per client. Sets `__Host-hola_session=<opaque>`.
- `POST /api/auth/logout` — deletes the server session named by the cookie (if any) and expires the cookie.
- `GET /api/auth/sessions` → `{ items: [{ id, createdAt, lastSeenAt, userAgent, current }] }` (capability `manage:users`).
- `DELETE /api/auth/sessions` → revoke all; `DELETE /api/auth/sessions/:id` → revoke one (capability `manage:users`).

## Logs
`GET /api/deployments/:id/logs`, `/logs/stream`, `GET /api/jobs/:id/logs`, `/logs/stream`: for a principal without `read:secrets`, every known secret value of the deployment is replaced by `[REDACTED]`. Shape unchanged.

## System status
`GET /api/system/status` adds `networkIsolation: { mode: 'enforce' | 'legacy' }`.
