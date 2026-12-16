# Contract: ledger extensions (`docs/release/ledger.json`)

`schemaVersion` stays `1`; both additions are optional. The committed JSON Schema in
`specs/011-launch-baseline-qualification/contracts/ledger.schema.json` is not rewritten; the
rules below are enforced by `packages/release/src/ledger/validate.ts` and tested in
`__tests__/ledger-risk.test.ts`.

| Field | On | Shape |
|---|---|---|
| `risk` | task, gate | `{ "class": "security" \| "data-loss", "severity": "critical" \| "high" \| "medium" \| "low", "issues": ["hola#480", "apps#45"] }` |
| `candidate` | evidence item | 64 lowercase hex: the freeze record fingerprint |

| Rule id | Severity | Fails when |
|---|---|---|
| `risk-shape` | error | `class` or `severity` outside the vocabulary, `issues` not an array of `^(hola\|apps)#\d+$` |
| `risk-required` | error | any task `01`–`14` has no `risk` |
| `no-high-risk-deferral` | error | `status` is `Deferred` and `risk.class` is `security` or `data-loss` with `severity` `critical` or `high` |
| `candidate-shape` | error | `candidate` is present and not 64 lowercase hex |

Existing rules (`deferred-approval`, `verified-evidence`, `verified-unblocked`, `blocker-shape`)
are unchanged. `render` prints `risk` as a `class/severity` cell in the task tables; it adds no
other change. Evidence carrying `candidate` counts toward a candidate-bound gate (G02, G04, G05,
G06, G07, G08, G10) only when it equals the current freeze fingerprint.

`NOT RUN` evidence: `result: "blocked"`, `summary` starting `NOT RUN:` naming the missing
prerequisite, plus an open blocker with `removableBy`. A `Verified` entry never rests on it
(existing rule: only `pass` verifies).
