# Contract: `GET /api/system/diagnostics`

- **Auth**: authenticated principal with `manage:system` (admin). Not in the public-path list. 401 unauthenticated, 403 without the capability.
- **Query**: none. (Catalog is always force-refreshed with a 15 s bound; each probe has its own bound.)
- **200**: `DiagnosticsReport` (see data-model.md). Never contains secret values.
- **Errors**: only for auth; a failing probe is a `fail`/`unknown` check, not an HTTP error.

## Server checks (ids)

| id | area | source | pass when | non-pass |
|---|---|---|---|---|
| `docker` | docker | `SystemStatus.docker` | `ok` | fail: "Docker daemon unreachable from the server" |
| `disk` | disk | `SystemStatus.disk` | free ≥ 20 GiB and ≥ 10% | warn < 20 GiB or < 10%; fail < 5 GiB or < 5% |
| `auth-provider` | auth | Authentik `/-/health/live/` via internal URL (authentik mode only) | 2xx | fail with status/error; `unknown` mode none → pass "SSO disabled" is NOT emitted, check omitted |
| `auth-oidc-discovery` | auth | the provider's discovery path (internal) | jwks_uri resolved | fail: "server cannot fetch the identity provider's keys" + LAN guide |
| `auth-branding` | auth | BrandingStatus | applied/unchanged | warn failed (reason); unknown pending/skipped |
| `tls-<name>` | tls | cert probe via Traefik SNI for HOLA_DOMAIN, HOLA_AUTHENTIK_DOMAIN, base (if redirect on) | ≥ 21 days, not default cert | warn < 21 d or staging/default cert; fail expired/< 7 d; unknown probe failed |
| `catalog-<sourceId>` | catalog | `catalog.refresh(true)` | source ok | fail with sanitized error |
| `jobs-failed` | health | jobs failed in last 24 h | 0 | warn N with newest id + error |
| `deployments-unhealthy` | health | deployments with status error/failed | 0 | warn list of names |
| `root-redirect-conflict` | dns | routing map has a deployment host equal to the bare base | none | warn naming it |
| `version` | health | server package version | always pass (informational) | — |

SDK: `sdk.system.diagnostics(): Promise<DiagnosticsReport>`.
