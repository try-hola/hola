# Contract: `candidate`, `preview`, `decision`

All run from the repository root with Bun 1.3.14 (`bun run --cwd packages/release <module> …`).
Relative paths are taken from the repository root. Exit codes: `0` ok, `1` findings or
not-ok (printed as `path: rule: message`), `2` usage or unreadable input. Nothing here tags,
pushes, publishes, promotes, announces or changes a setting (FR-014); the only network access
is the read-only lookups of `candidate verify`.

## `candidate`

```bash
bun run --cwd packages/release candidate check [--json]
bun run --cwd packages/release candidate freeze [--version <x.y.z>|none] [--commit <sha>] [--catalog <dir>] [--out <file>]
bun run --cwd packages/release candidate verify [--json]
```

- `check` (hermetic, offline): validates `docs/release/candidate.json` against
  `candidate.schema.json` and the rules in data-model.md section 2 (`shape`, `tag`, `artifacts`,
  `digest`, `bundles`, `fingerprint`, `verification-coverage`); additionally prints one line per ref
  whose verification result is not `present` or that was never verified. Exit 1 on any rule
  violation or any non-`present` ref; the not-frozen reasons are printed, not hidden.
- `freeze`: writes (or with `--out` elsewhere) a draft record from the platform commit
  (`--commit`, default `git rev-parse HEAD`), the version (`none` records `tagToBe: null` with
  `tagReason`), the catalog (`--catalog` local checkout or the remote `try-hola/apps` head), and
  artifacts marked `notBuilt` with a reason unless a release workflow has produced them. Always
  writes `verification: null` and recomputes the fingerprint. Refuses to overwrite a record whose
  fingerprint differs unless `--version`/`--commit` changed it, and prints
  `fingerprint changed: evidence bound to <old> no longer counts`.
- `verify`: maintainer command, read-only. For each ref in the record: commit and tag via
  `git ls-remote https://github.com/try-hola/hola` (and `gh api repos/try-hola/hola/commits/<sha>`
  for a commit not at a ref tip), catalog commit via `gh api repos/try-hola/apps/commits/<sha>`,
  bundle and image digests via the anonymous GHCR probe (`checkRef`; built `image-server` and
  `image-web` artifacts by `ghcr.io/try-hola/<server|web>@<checksum>`). Each result is `present`,
  `missing` or `unverified` (with the error), written into `verification` with the date and the
  exact command. A lookup that cannot run is `unverified`, never `present`. A bundle whose digest
  is still null is pinned to what its tag resolves to, which changes `fingerprint` (digests are
  part of the identity; the command prints the supersession notice). A digest the record already
  pins is never rewritten: a tag that resolves elsewhere is `missing`. Re-verifying a pinned
  record never changes `fingerprint`. The only file written is the local freeze record.

## `preview`

```bash
bun run --cwd packages/release preview check [--json]
```

Validates `docs/release/preview/outcomes.json` against `preview-outcomes.schema.json` and the
rules in data-model.md section 4, including the sanitize text scan over every string. Exit 1 on
findings. Zero participants with `authorization: null` is valid and means "none yet".

## `decision`

```bash
bun run --cwd packages/release decision render [--dir <docs-release-dir>]
bun run --cwd packages/release decision check  [--dir <docs-release-dir>] [--json]
```

- `render`: loads ledger, candidate, qualification reports, preview outcomes and approval from
  `--dir` (default `docs/release`), computes `decide(inputs)`, writes `go-no-go.json`,
  `GO_NO_GO.md` and refreshes the generated `<!-- candidate:begin -->…<!-- candidate:end -->`
  blocks in the `public-beta/` documents. Refuses to render when the ledger or candidate record is
  structurally invalid (prints the violations). Never reads the clock; identical inputs give
  byte-identical output.
- `check`: fails (exit 1) when a committed output differs from a fresh render
  (`go-no-go.json`, `GO_NO_GO.md`, any candidate block), or when a public-beta document prints a
  version, tag or digest that disagrees with the freeze record, or lacks the draft banner. A
  NO-GO decision is **not** a failure: the check asserts currency and correctness, never GO.
  `--json` prints `{ decision, reasons, stale: string[] }`.

## Decision rule (summary; full text in research R6)

NO-GO unless every one of the seven conditions in R6 clears. `decide` is pure; reasons are
sorted by gate id then rule id: `gate-not-verified`, `gate-linked-task-open`,
`gate-missing-candidate-evidence`, `candidate-not-frozen`, `no-qualified-report`,
`preview-not-authorized`, `preview-too-few`, `preview-stale-candidate`,
`preview-critical-unretested`, `ledger-invalid`, `approval-absent`, `approval-not-go`,
`approval-stale`.

Clarifications the implementation enforces: a gate's linked tasks are the catalogue's list
united with the ledger's own; a preview participant counts toward the minimum only with consent
in force and an install attempted (`steps.install` not `not-attempted`); preview outcomes whose
`candidate` is not the current freeze fingerprint are `preview-stale-candidate` (FR-003); an
approval that fails `approval.schema.json` (other than a non-`GO` decision, which is
`approval-not-go`) counts as absent.

## CI

`packages/release/src/__tests__/decision.test.ts`, `candidate.test.ts`, `preview.test.ts`,
`ledger-risk.test.ts` and `release-docs.test.ts` run the `check` paths over the committed files
inside `bun run test`. No workflow is added; no merge check depends on hosts, previews or
approvals.
