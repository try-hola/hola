# Data model: External preview, release candidate freeze and go/no-go

All records live under `docs/release/` and are validated by `packages/release`. Dates are
`YYYY-MM-DD`; shas are 40 lowercase hex (refs in evidence keep the ledger's existing "at least
seven characters" rule); digests are `sha256:` + 64 lowercase hex; fingerprints are 64 lowercase
hex.

## 1. Ledger extensions (`docs/release/ledger.json`, `ledger/types.ts`)

Unchanged: `schemaVersion: 1`, the 45 tasks and 12 gates, `STATUSES`, `Blocker`, `Deferral`.

| Addition | Where | Shape | Rules (`ledger/validate.ts`) |
|---|---|---|---|
| `risk?` | `Task`, `Gate` | `{ class: 'security' \| 'data-loss'; severity: 'critical' \| 'high' \| 'medium' \| 'low'; issues: string[] }` | `risk-shape`: vocabulary; each issue matches `^(hola\|apps)#\d+$`. `risk-required`: tasks `01`–`14` carry `risk`. `no-high-risk-deferral`: `status: 'Deferred'` with `severity` `critical` or `high` is an error |
| `candidate?` | `EvidenceItem` | 64 lowercase hex | `candidate-shape` |

Status after this work (Clarification 5): tasks 15 and 45 `In progress`; every gate `In
progress` with ≥ 1 open blocker; no new `Verified`.

## 2. Candidate freeze record (`docs/release/candidate.json`)

```text
CandidateFreeze {
  $schema: "./candidate.schema.json"
  schemaVersion: 1
  frozenOn: date
  version: string | null            // e.g. "0.11.0"; null until the owner chooses
  tagToBe: string | null            // "cli-v<version>"; null iff version null
  tagReason?: string                // required when tagToBe is null
  platform: { repo: "try-hola/hola"; commit: sha40 }
  artifacts: Artifact[]             // cli-linux-x64, cli-linux-arm64, cli-darwin-x64, cli-darwin-arm64,
                                    // compose-bundle, image-server, image-web (fixed ids, sorted)
  catalog: { repo: "try-hola/apps"; commit: sha40; bundles: Bundle[] }   // bundles sorted by app, version
  fingerprint: hex64                // sha256(canonicalJson(record minus fingerprint, verification));
                                    // bundle digests ARE included: a bundle tag is mutable, so the
                                    // digest is what names the artifact evidence was produced against
  verification: Verification | null // null until `candidate verify` has run
}
Artifact { id: string; state: "built"; checksum: digest } | { id: string; state: "notBuilt"; reason: string }
Bundle {
  app: string; version: string; channel: "stable" | "beta"; oci: string;
  digest: digest | null; digestReason?: string      // required iff digest null
  qualification: { level: string; assessedBy: string; assessedAt: date | null } | null
}
Verification {
  checkedOn: date; command: string
  refs: { ref: string; kind: "commit" | "tag" | "digest"; result: "present" | "missing" | "unverified"; detail?: string }[]  // sorted by ref
}
```

Validation (`candidate/validate.ts`, rule ids in brackets): schema shape [`shape`]; tag and
version agree and `tagReason` iff null [`tag`]; fixed artifact ids, each once [`artifacts`];
digest/`digestReason` exclusivity [`digest`]; sorted, unique bundles [`bundles`]; fingerprint
equals recomputation [`fingerprint`]; every verification ref names a ref in the record and
every record ref appears in verification [`verification-coverage`]. "Frozen" (used by the
decision) additionally requires no `notBuilt`, no null digest, `tagToBe` set and every
verification result `present`.

Digest pinning: `candidate verify` pins a null bundle digest to what the tag resolves to (a new
fingerprint) and never rewrites a pinned one; a tag that now resolves elsewhere is recorded
`missing`. `candidate freeze` carries pinned digests forward for unchanged bundles (same app,
version and OCI ref), so re-freezing a verified record is idempotent. Built `image-server` /
`image-web` checksums are verification refs (`ghcr.io/try-hola/<server|web>@<checksum>`).

Lifecycle: `draft` (version null or something not built/unresolved) → `frozen` (all refs present
and verified) → `superseded` (any identity change: new fingerprint; evidence carrying the old
fingerprint stops counting). Only the current file is committed; history is git.

## 3. Qualification reports (`docs/release/qualification/*.json`, existing)

Unchanged schema (`specs/011-launch-baseline-qualification/contracts/qualification-report.schema.json`).
Counted for the candidate iff `verdict === 'QUALIFIED'`, `host.templateId !== 'dry-run'`,
`candidate.ref === tagToBe`, `candidate.sha === platform.commit`. A run that could not start is
not committed as a report; it is ledger evidence `result: 'blocked'`, `summary: 'NOT RUN: …'`.

## 4. Preview outcome record (`docs/release/preview/outcomes.json`)

```text
PreviewOutcomes {
  schemaVersion: 1
  authorization: null | { approvedBy: string; approvedOn: date; channel: string; minParticipants: int ≥ 5; maxParticipants: int ≤ 10 }
  candidate: hex64 | null           // fingerprint the preview ran against
  participants: Participant[]       // sorted by id
  issues: PreviewIssue[]            // sorted by id
}
Participant {
  id: "P01".."P99"; hardware: "x86_64-mini-pc" | "x86_64-server" | "arm64-sbc" | "vm" | "other";
  experience: "new" | "intermediate" | "experienced"; os: string;
  consent: { given: date; withdrawn: date | null };
  steps: { install: Outcome; firstApp: Outcome; update: Outcome; backup: Outcome };  // Outcome: "pass" | "fail" | "assisted" | "not-attempted"
  diagnostics: "none" | "shared-sanitized"
}
PreviewIssue { id: "PV-001"…; severity: "critical" | "major" | "minor"; links: string[]; participants: string[];
               retest: null | { candidate: hex64; result: "pass" | "fail"; date: date } }
```

Rules (`preview/validate.ts`): shape and vocab; participants non-empty only when
`authorization` non-null; withdrawn participants have no steps beyond `not-attempted` and no
diagnostics; every string passes `scanText` (`launch/sanitize.ts:161`) with zero findings (no
emails, hostnames, tokens, home paths); `links` are `https://github.com/try-hola/…` only.
Committed today: `{ schemaVersion: 1, authorization: null, candidate: null, participants: [],
issues: [] }`.

## 5. Owner approval (`docs/release/approval.json`)

```text
Approval { schemaVersion: 1; approval: null | { decision: "GO"; approvedBy: string; approvedOn: date; inputFingerprint: hex64; note?: string } }
```

Written only by the owner (or on the owner's explicit instruction). Committed today with
`approval: null`.

## 6. Go/no-go report (`docs/release/go-no-go.json` + `GO_NO_GO.md`, generated)

```text
GoNoGo {
  schemaVersion: 1
  decision: "GO" | "NO-GO"
  inputFingerprint: hex64
  candidate: { version, tagToBe, platformCommit, catalogCommit, fingerprint, frozen: boolean, problems: string[] }
  gates: { id, title, status, passed: boolean, candidateBound: boolean, evidence: EvidenceSummary[], openBlockers: { what, removableBy }[], openTasks: string[] }[]   // G01..G12
  tasks: { id, priority, status, risk: Risk | null, anchors: string[], evidence: number, openBlockers: number }[]          // 01..45
  qualification: { reports: { file, verdict, counted: boolean, why: string }[] }
  catalog: { bundles: int, digestsResolved: int, byLevel: Record<string,int>, hostAssessed: int }
  preview: { authorized: boolean, participants: int, outcomes: "none yet" | {...counts}, openCritical: string[] }
  residualRisks: { item: string, risk: Risk, status: string }[]   // every task/gate with risk not Verified
  ownerActions: { action: string, anchor?: string }[]             // from open blockers whose removableBy names the owner + fixed list (R12)
  approval: { state: "absent" | "matches" | "stale" | "not-go", request: string }
  reasons: { gate?: string, rule: string, message: string }[]      // why NO-GO; empty iff GO
}
```

`GO_NO_GO.md` renders the same content in that order, opening with the decision line and the
approval request, and ending with the rendered candidate block that the public-beta documents
also embed.

## 7. Relationships

```text
candidate.fingerprint ──< ledger evidence.candidate (candidate-bound gates)
candidate.tagToBe/platform.commit ──< qualification report candidate.ref/sha
candidate.fingerprint ──< preview.candidate, preview issue retest.candidate
hash(ledger, candidate, preview, qualification) = report.inputFingerprint ──< approval.inputFingerprint
candidate.json ──render──> candidate block in GO_NO_GO.md and docs/release/public-beta/*.md
```
