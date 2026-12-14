# Data Model: 011 Launch Baseline, Evidence Ledger and Qualification

All four documents are committed JSON under `docs/release/`. Their shapes are pinned by the schemas in `contracts/`. Each JSON file carries `"schemaVersion": 1`. Key order is fixed by the writer, so diffs stay minimal.

## 1. Ledger (`docs/release/ledger.json`)

```
Ledger
├── schemaVersion: 1
├── planOfRecord: { url, reviewed: "YYYY-MM-DD" }
├── statusVocabulary: ["Not started","In progress","In review","Verified","Deferred"]   (fixed)
├── tasks: Task[45]          (ordered by id)
└── gates: Gate[12]          (ordered by id)

Task
├── id: "01".."45"                       unique, exact set
├── title: string                         plan-of-record wording
├── group: "security-trust" | "reliability-release" | "first-time-ux" | "catalog"
│          | "docs-governance" | "marketing-community"
├── priority: "P0" (01–15) | "P1" (16–45)  fixed by id
├── owner: string                         default "TBD"
├── status: Status
├── owningPrompt: "01".."10"              exactly one
├── contributingPrompts: string[]         ⊆ "01".."10", excludes owningPrompt
├── anchors: string[]                     ^(hola|apps)#\d+$
├── gates: string[]                       ⊆ gate ids; must agree with Gate.tasks
├── evidence: EvidenceItem[]
├── blockers: Blocker[]
├── deferral?: { reason, approvedBy, approvedOn }   required iff status = Deferred
└── notes?: string

Gate
├── id: "G01".."G12"
├── title: string
├── status: Status
├── tasks: string[]                       contributing task ids (bidirectional with Task.gates)
├── evidence: EvidenceItem[]
├── blockers: Blocker[]
└── deferral?: as above

EvidenceItem
├── ref: string           commit sha (≥7) or tag
├── command: string
├── environment: string   e.g. "devcontainer, bun 1.3.14, no docker daemon"
├── result: "pass" | "fail" | "skip" | "blocked"
├── counts?: { pass?, fail?, skip? }
├── date: "YYYY-MM-DD"
├── links?: string[]      issue / PR / run / artifact / docs/release/qualification/… path
└── summary?: string

Blocker
├── what: string
├── removableBy: string   e.g. "owner: provide Proxmox endpoint + self-hosted runner"
├── since: "YYYY-MM-DD"
└── open: boolean
```

**State rules** (enforced by `validate.ts`, research R3):

- `Not started` and `In progress` have no extra requirements.
- `In review` needs at least one evidence item. This is a lint warning, not an error.
- `Verified` needs at least one complete evidence item and **no** `open: true` blocker.
- `Deferred` needs `deferral.{reason, approvedBy, approvedOn}`.
- Any status can carry blockers. A blocked item is never `Verified`.

**Initial ownership** follows the plan of record's batch table. Batch N maps to owning prompt `0N` (`10` for batch 10). Tasks the table lists under more than one batch take the **first** listed batch as owner and the rest as contributors:

- 15: owner 01, contributor 10
- 38: owner 01, contributors 03 and 08

## 2. Baseline (`docs/release/baseline.json`)

```
Baseline
├── schemaVersion: 1
├── generatedAt: ISO-8601
├── generator: { command, bunVersion, gitVersion }
├── platform:  RepoBaseline   (try-hola/hola)
├── catalog:   CatalogBaseline | Unverified
├── features:  FeatureRow[]
├── architectures: ArchRow[]
├── dependencies: { bun: {pinned, packageManager}, node?, docker: {documented, source},
│                   compose: {documented, source}, workspace: [{name, version, private}],
│                   audit: {exitCode, summary, ranAt} | Unverified }
├── issues: IssueRow[] | Unverified
├── candidate: { proposedLine, ref, inScope: string[], outOfScope: string[],
│                status: "proposal — awaiting owner decision" }
├── knownGaps: { id, description, source, trackedBy? }[]
└── discrepancies: { claim, source, measured, note }[]

RepoBaseline
├── repo, defaultBranch
└── refs: RefRow[]     main, latestStable, latestPrerelease, release/* branches
RefRow: { name, kind: "branch"|"stable-tag"|"prerelease-tag", sha, version, date,
          aheadOfMain, behindMain }

FeatureRow: { id: "spec-003" | "F05" | ..., title,
              presence: { [refName]: { present: boolean, method: "tree"|"ancestry"|"symbol", detail } } }
CatalogBaseline: { repo, sha, entries, stableChannelEntries, fetchedAt }
ArchRow: { artifact: "cli"|"server-image"|"web-image", target, built: true, tested: boolean, evidence? }
IssueRow: { anchor, state, title, readAt }
Unverified: { status: "unverified", error, at }
```

## 3. Governance (`docs/release/governance.json`)

```
Governance
├── schemaVersion: 1, checkedAt, checker: { command, ghUser?: "<redacted unless --show-user>" }
└── repos: [{ repo, adminAccess: boolean, controls: Control[] }]

Control: { id, title, outcome: "present"|"absent"|"unverifiable",
           observed: string, probe: string (endpoint), note? }
```

Control ids: `branch-protection`, `required-checks`, `required-reviews`, `force-push-blocked`, `secret-scanning`, `push-protection`, `dependabot-alerts`, `private-vuln-reporting`, `codeowners`, `security-policy`, `contributing`, `code-of-conduct`, `dependency-updates`, `hangar-run` (always `unverifiable`, with the manual-check note).

## 4. Qualification report (`docs/release/qualification/<date>-<candidate>-<verdict>.json`)

```
QualificationReport
├── schemaVersion: 1
├── candidate: { ref, sha? }, from?: { ref }          (update phase origin)
├── harness: { sha, dirty: boolean }
├── host: { templateId, image?, memoryMb }
├── authMode: "authentik"
├── trustedTls: boolean
├── startedAt, finishedAt
├── phases: [{ name: "fresh"|"update", vmid, cases: Case[], teardown: Teardown }]
├── verdict: "QUALIFIED" | "NOT QUALIFIED"
└── blockedReason?: string          (only when exit 3: never ran)

Case: { id, critical: boolean, result: "PASS"|"FAIL"|"SKIP", reason, seconds }
Teardown: { action: "destroyed"|"snapshotted"|"kept"|"failed"|"none", detail }   # none = dry run / blocked before create
```

**Case catalogue** (ids are stable):

- **Fresh phase.** All critical except where marked: `create`, `ssh`, `bootstrap`, `stack-health`, `authentik-ready`, `trusted-tls`, `browser-login`, `catalog-browse`, `install`, `reach`, `stop`, `start`, `restart`, `stack-restart`, `post-stack-restart-reach`, `uninstall`.
- **Update phase.** `from-bootstrap` (critical; reported distinctly per spec Edge Cases), `trusted-tls`, `from-install`, `seed-sentinels`, `update`, `post-update-health`, `post-update-reach`, `data-preserved`, `env-preserved`, `acme-preserved`, `deployment-preserved` (all critical), and `update-from-prerelease` (non-critical, opt-in via `--also-from-prerelease`).

**Verdict**: `QUALIFIED` ⇔ at least one critical case exists and every critical case is `PASS`. A step that aborts records each not-yet-run critical case as `SKIP` with reason `not reached: <case>`.
