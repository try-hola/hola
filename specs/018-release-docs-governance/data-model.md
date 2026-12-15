# Data model: 018

## Governance control (extends spec 011 `Control`)

| Field | Type | Notes |
|---|---|---|
| id | `ControlId` | adds `issue-templates`, `org-2fa`, `support-policy` to `CONTROL_IDS` (before `hangar-run`) |
| title | string | |
| outcome | `present` \| `absent` \| `unverifiable` | unchanged semantics |
| observed | string | evidence string |
| probe | string | the GET path(s) used |
| note | string? | manual check when unverifiable |

## Docs check

```ts
interface DocsIssue { file: string; line: number; rule: 'link' | 'anchor' | 'command' | 'tailscale-experimental' | 'mcp-shipped'; message: string }
interface DocsReport { files: string[]; issues: DocsIssue[]; externalLinks: string[] }
```

- `OWNED_DOCS`: the list of repository-relative paths the claims rules apply to.
- `LINK_CHECKED_DOCS`: `OWNED_DOCS` plus the edited historical documents (links only).
- Commands: the set of first words of `.command('…')` in `packages/cli/src/index.ts`.

## Finding regression record (document section, `docs/security/september-findings.md`)

`F<nn>` heading → priority, title, fixing PR/commit, regression tests (paths), command,
result at base (pass/fail with counts), date, environment, residual issues, real-host
blocker (`NOT RUN — needs …`).

## Ledger evidence item (spec 011 schema, unchanged)

`ref` (≥7-char sha), `command`, `environment`, `result` (`pass|fail|skip|blocked`), `date`,
`links[]`, `summary`. Blocker: `what`, `removableBy`, `since`, `open`.
