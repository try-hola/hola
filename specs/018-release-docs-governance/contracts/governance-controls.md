# Contract: three new governance controls

All probes are `gh api -X GET … --include` through `ghGet`.

| id | Title | Probe | present | absent | unverifiable |
|---|---|---|---|---|---|
| `issue-templates` | Issue and pull-request templates | `repos/{r}/contents/.github/ISSUE_TEMPLATE` (dir listing) and `repos/{r}/contents/.github/PULL_REQUEST_TEMPLATE.md` | the directory lists ≥1 `.md`/`.yml`/`.yaml` file other than `config.yml` (observed names the files and whether a PR template exists) | directory 404 | any other status |
| `org-2fa` | Organization requires two-factor authentication | `orgs/{owner}` | `two_factor_requirement_enabled === true` | `=== false` | field absent (only org owners see it), owner is a user account (`repos/{r}` `.owner.type !== 'Organization'` → observed says so), or non-200 |
| `support-policy` | Support statement | contents `SUPPORT.md`, `.github/SUPPORT.md`, `docs/SUPPORT.md` | any found | all 404 | other status |

`CONTROL_IDS` order: existing ids, then `issue-templates`, `org-2fa`, `support-policy`, then
`hangar-run` last. Unverifiable controls keep producing a ledger blocker on task 38.
