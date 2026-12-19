# Contract: redaction (`packages/cli/src/lib/redact.ts`)

`redactText(text, ctx) → { text, counts }`, `redactConfig(config) → { values, knownSecrets }`, `redactDeep(value, ctx)`.

| Rule id | Matches | Replacement |
|---|---|---|
| `key` | config key matching `SECRET_KEY_RE` in `packages/shared/src/redact.ts` (TOKEN, SECRET, PASSWORD, PASSWD, PASSPHRASE, PASS, `_KEY`, APIKEY, API_KEY, CREDENTIAL, COOKIE, PRIVATE, SESSION, SALT, AUTH_KEY, AUTHKEY, AUTHORIZATION; case-insensitive) | `[REDACTED:key]` |
| `known-value` | any occurrence of a secret-keyed value with length ≥ 8, also percent-encoded or JSON-escaped | `[REDACTED:value]` |
| `bearer` | `Bearer <token>` (case-insensitive) | `Bearer [REDACTED:bearer]` |
| `authorization` | an `Authorization:` / `Proxy-Authorization:` value under any scheme (`Basic`, `token`, …), header or JSON form | `Authorization: <scheme> [REDACTED:authorization]` |
| `private-key` | `-----BEGIN [A-Z ]*PRIVATE KEY-----` … `-----END …-----`, or a BEGIN line with no END (truncated): through the end of the text | `[REDACTED:private-key]` |
| `url-userinfo` | `scheme://user:pass@` (empty user allowed; through the last `@` of the authority) | `scheme://[REDACTED:userinfo]@` |
| `cookie` | `Cookie:` / `Set-Cookie:` header values, `__Host-hola_session=` / `authentik_session=` values | `[REDACTED:cookie]` |
| `jwt` | `eyJ[\w-]+\.[\w-]+\.[\w-]+` | `[REDACTED:jwt]` |
| `aws-key-id` | `AKIA[0-9A-Z]{16}` / `ASIA…` | `[REDACTED:aws-key-id]` |
| `vendor-token` | GitHub tokens (`ghp_…`, `github_pat_…`) and Tailscale keys (`tskey-…`) | `[REDACTED:vendor-token]` |
| `mcp-token` | a Hola MCP token `hola_mcp_<id>_<secret>` and any `hola_mcp_` run (truncated or percent-encoded), in headers, JSON or URLs (spec 002 slice 05) | `[REDACTED:mcp-token]` |
| `flow-token` | `flow_token=<value>` | `flow_token=[REDACTED:flow-token]` |
| `api-key-param` | `(api[_-]?key\|token\|secret\|password)=<value>` or `: <value>` in query strings / key=value text, and the JSON forms `"name":"value"` / `\"name\":\"value\"` (a quoted value is removed whole) | `<name>=[REDACTED:param]` |

Rules apply in a fixed order (private-key, known-value, bearer, authorization, jwt, url-userinfo, cookie, aws, vendor-token, mcp-token, flow-token, param). Redaction is idempotent. Fixture: `packages/cli/src/__tests__/fixtures/redaction-fixture.ts` plants ≥ 10 forms; the test asserts none survive and that non-secret context (hostnames, versions, ids) does.
