# Contract: redaction (`packages/cli/src/lib/redact.ts`)

`redactText(text, ctx) → { text, counts }`, `redactConfig(config) → { values, knownSecrets }`, `redactDeep(value, ctx)`.

| Rule id | Matches | Replacement |
|---|---|---|
| `key` | config key matching `/(TOKEN\|SECRET\|PASSWORD\|PASSWD\|PASS\|_KEY\|APIKEY\|API_KEY\|CREDENTIAL\|COOKIE\|PRIVATE\|SESSION\|SALT)/i` | `[REDACTED:key]` |
| `known-value` | any occurrence of a secret-keyed value with length ≥ 8 | `[REDACTED:value]` |
| `bearer` | `Bearer <token>` (case-insensitive) | `Bearer [REDACTED:bearer]` |
| `private-key` | `-----BEGIN [A-Z ]*PRIVATE KEY-----` … `-----END …-----` | `[REDACTED:private-key]` |
| `url-userinfo` | `scheme://user:pass@` | `scheme://[REDACTED:userinfo]@` |
| `cookie` | `Cookie:` / `Set-Cookie:` header values, `__Host-hola_session=` values | `[REDACTED:cookie]` |
| `jwt` | `eyJ[\w-]+\.[\w-]+\.[\w-]+` | `[REDACTED:jwt]` |
| `aws-key-id` | `AKIA[0-9A-Z]{16}` / `ASIA…` | `[REDACTED:aws-key-id]` |
| `flow-token` | `flow_token=<value>` | `flow_token=[REDACTED:flow-token]` |
| `api-key-param` | `(api[_-]?key\|token\|secret\|password)=<value>` in query strings / key=value text | `<name>=[REDACTED:param]` |

Rules apply in a fixed order (private-key, known-value, bearer, jwt, url-userinfo, cookie, aws, flow-token, param). Redaction is idempotent. Fixture: `packages/cli/src/__tests__/fixtures/redaction-fixture.ts` plants ≥ 10 forms; the test asserts none survive and that non-secret context (hostnames, versions, ids) does.
