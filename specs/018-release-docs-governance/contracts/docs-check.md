# Contract: `release docs check`

```bash
bun run --cwd packages/release docs check            # exit 0 = no issues; 1 = issues printed; 2 = usage
bun run --cwd packages/release docs check --json     # DocsReport as JSON
```

Read-only, offline. Never fetches a URL.

| Rule | Applies to | Fails when |
|---|---|---|
| `link` | link-checked docs | a relative link's target file does not exist |
| `anchor` | link-checked docs | `file.md#anchor` (or `#anchor`) names no heading in the target (GitHub slug: lowercase, strip punctuation except `-` and spaces, spaces → `-`, duplicate suffix `-1`, `-2`) |
| `command` | owned docs | an inline-code span or fenced-block line beginning `hola <word>` names a word that is not a registered CLI command (and is not `--help`/`--version`) |
| `tailscale-experimental` | owned docs | a paragraph mentions "Tailscale" and does not contain "experimental" |
| `mcp-shipped` | owned docs | a paragraph mentions MCP aggregation/aggregated MCP and does not also say it is not shipped (`not shipped`, `not implemented`, `draft`, `not built`) |

Links inside fenced code blocks are ignored. `mailto:` and `http(s):` links are collected as
`externalLinks` and not checked. The default test suite runs the check over the committed
documents and fails on any issue.
