# Data model: 019

## Claims registry (`docs/launch/claims.json`)

```ts
interface ClaimsRegistry {
  schemaVersion: 1;
  placeholders: Record<string, { value: string | null; owner: string; note: string }>; // exactly { HOLA_LANDING_URL }
  allowedUrlPrefixes: string[];      // https://github.com/try-hola/, https://raw.githubusercontent.com/try-hola/
  claims: Claim[];
}
type ClaimKind = 'capability' | 'limit' | 'process' | 'cut';
interface Claim {
  id: string;            // ^HC-\d{3}$, unique
  statement: string;     // the authoritative wording
  kind: ClaimKind;
  qualifier?: string;    // e.g. "on main, not in a release yet"
  sources: Source[];     // >= 1 unless kind === 'cut'
  ledger: string | null; // "task:NN" | "gate:GNN" | null (allowed only for limit and cut)
  reason?: string;       // required for cut: why the claim must not be made
  forbid?: string[];     // cut only: phrases (case-insensitive, >= 3 chars) a draft must never contain
}
type Source = { path: string; anchor?: string } | { url: string };
```

Validation (`launch claims check`):

| Rule | Fails when |
|---|---|
| `id` | an id does not match `HC-NNN` or repeats |
| `source-path` | a `path` does not exist in the repository |
| `source-anchor` | an `anchor` is not a heading/HTML id in the `.md` file (GitHub slugs, reusing the docs check's `anchorsOf`) |
| `source-url` | a `url` is not `https` or not under an allowed prefix |
| `ledger-ref` | `ledger` names no task/gate in `ledger.json`, or is null for `capability`/`process` |
| `ledger-status` | `kind` is `capability` or `process` while the ledger entry is `Not started` or `Deferred` |
| `cut-reason` | a `cut` claim has no `reason` |
| `placeholder` | placeholders are not exactly `{HOLA_LANDING_URL}`, or another tracked file (outside `docs/launch/` and `specs/`) contains `{{HOLA_LANDING_URL}}` |
| `stale` | `docs/launch/CLAIMS.md` differs from `render(registry, ledger)` |

## Draft (private Markdown)

- Body: sentences end with `[HC-NNN]` (one or more ids, comma-separated inside one bracket
  allowed: `[HC-001, HC-004]`).
- `## Claims` table: `| ID | Claim | Source | Ledger |`, one row per id used in the body.
- Ledger cell: `task NN: <Status>`, `gate GNN: <Status>`, or `limit` (ledger null).

Validation (`launch drafts <dir>`), per `*.md` except `series-plan.md` (which gets the
reference, placeholder and sanitize rules but no table requirement):

| Rule | Fails when |
|---|---|
| `unregistered` | any `HC-<digits>` token is not a registered id |
| `cut` | a `cut` claim is referenced, or a draft contains one of a cut claim's `forbid` phrases |
| `table-missing` | a draft has no `## Claims` table |
| `table-mismatch` | an id is in the body but not the table, or in the table but not the body |
| `ledger-stale` | a table row's ledger cell differs from the current ledger status |
| `placeholder` | a `{{NAME}}` is not a defined placeholder, or `00-announcement.md` lacks `{{HOLA_LANDING_URL}}` |
| `unlisted-host` | a draft names a host (bare or in a URL) that is not `github.com`, `raw.githubusercontent.com`, `ghcr.io` or a documentation domain (`example.com`/`.org`/`.net`, `*.example`, `*.test`, `*.invalid`, `localhost`): the landing page is only ever `{{HOLA_LANDING_URL}}`, and candidate site hosts are never written down |
| sanitize rules | any sanitization finding in the draft text |

## Sanitization finding

```ts
interface Finding { file: string; line: number; rule: SanitizeRule; hint: string } // hint never contains the matched secret
type SanitizeRule = 'email' | 'ipv4' | 'hostname' | 'private-key' | 'token' | 'credential' | 'home-path'
  | 'known-secret' | 'deny-list' | 'media-unrecorded' | 'oversize';
```

## Capture run (`logs/capture/<tag>/`, never committed)

```text
manifest.json          # tag, qualification report path, started/finished, masks applied (names only), files
install.transcript.txt # masked bootstrap output with elapsed seconds
screens/<n>-<scene>.png + .png.visible.txt
install.gif + install.gif.visible.txt
demo.webm + demo.webm.visible.txt   # per-scene visible text, scene durations
SANITIZE.txt           # result of launch sanitize (PASS / FAIL with findings)
```

## Discussion category plan

| Slug | Name | Format | Who starts | Form |
|---|---|---|---|---|
| `help` | Help | Question and answer | anyone | `.github/DISCUSSION_TEMPLATE/help.yml` |
| `requests` | Requests | Open-ended discussion | anyone | `requests.yml` |
| `showcase` | Showcase | Open-ended discussion | anyone | `showcase.yml` |
| `announcements` | Announcements | Announcement | maintainers | `announcements.yml` |

## Ledger evidence (spec 011 schema, unchanged)

`ref`, `command`, `environment`, `result`, `date`, `links[]`, `summary`; blockers `what`,
`removableBy`, `since`, `open`.
