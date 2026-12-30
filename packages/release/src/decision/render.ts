import { renderCandidateBlock, summarizeProblems } from './block';
import type { DecisionName } from './scope';
import type { GoNoGo } from './types';

/** Where each decision's report is written, relative to the release directory. */
export const REPORT_FILES: Readonly<Record<DecisionName, { json: string; md: string }>> = Object.freeze({
  release: { json: 'go-no-go.json', md: 'GO_NO_GO.md' },
  announcement: { json: 'announce-go-no-go.json', md: 'ANNOUNCE_GO_NO_GO.md' },
});

function sortKeys(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (typeof v === 'object' && v !== null) {
    return Object.fromEntries(
      Object.keys(v)
        .sort()
        .map((k) => [k, sortKeys((v as Record<string, unknown>)[k])]),
    );
  }
  return v;
}

/** `go-no-go.json`: sorted keys, two-space indent, trailing newline. */
export function renderJson(report: GoNoGo): string {
  return JSON.stringify(sortKeys(report), null, 2) + '\n';
}

const esc = (s: string): string => s.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');

function table(headers: string[], rows: string[][]): string[] {
  return [
    `| ${headers.join(' | ')} |`,
    `| ${headers.map(() => '---').join(' | ')} |`,
    ...rows.map((r) => `| ${r.map(esc).join(' | ')} |`),
  ];
}

/**
 * `GO_NO_GO.md` (release) and `ANNOUNCE_GO_NO_GO.md` (announcement): opens with the decision and
 * the approval request, follows the section order of data-model.md section 6, and ends with the
 * generated candidate block. Deterministic.
 */
export function renderMarkdown(report: GoNoGo, rawCandidate: unknown): string {
  const L: string[] = [];
  const s = report.scope;
  const other: DecisionName = s.decision === 'release' ? 'announcement' : 'release';
  L.push(s.decision === 'release' ? '# Go/no-go report' : '# Announcement go/no-go report', '');
  L.push(
    '> Generated from the committed release records by `bun run --cwd packages/release decision render`; do not edit. The decision is computed, never chosen: this report grants nothing and nothing here tags, publishes or announces.',
    '',
  );
  L.push(`## Decision: ${report.decision}`, '');
  L.push(`**Approval request:** ${report.approval.request}`, '');
  L.push(`Approval on record: ${report.approval.state}. Input fingerprint: \`${report.inputFingerprint}\`.`, '');
  L.push(`**${s.title}:** ${s.question}`, '');
  const needs = [
    `gates ${s.gates.join(', ') || 'none'}`,
    ...(s.requirements.length > 0 ? [`requirements ${s.requirements.join(', ')}`] : []),
  ].join(' and ');
  L.push(
    `It needs ${needs}, a frozen candidate and a valid ledger and decision split (\`docs/release/decisions.json\`).${s.inherited.length > 0 ? ` It includes everything the release decision needs (${s.inherited.join(', ')}).` : ''}`,
  );
  if (s.elsewhere.length > 0)
    L.push(
      `Gates ${s.elsewhere.join(', ')} are decided by the ${other} decision ([${REPORT_FILES[other].md}](${REPORT_FILES[other].md})), not here.`,
    );
  else L.push(`The release decision is reported in [${REPORT_FILES[other].md}](${REPORT_FILES[other].md}).`);
  L.push('');

  L.push('## Why', '');
  if (report.reasons.length === 0) L.push('Every condition is met.', '');
  else {
    L.push(
      ...table(
        ['Gate', 'Rule', 'Reason'],
        report.reasons.map((r) => [r.gate ?? '-', r.rule, r.message]),
      ),
      '',
    );
  }

  L.push('## Candidate', '');
  L.push(
    ...table(
      ['Field', 'Value'],
      [
        ['Version', report.candidate.version ?? 'not chosen'],
        ['Tag to be created', report.candidate.tagToBe ?? 'none'],
        ['Platform commit', report.candidate.platformCommit ? `\`${report.candidate.platformCommit}\`` : '-'],
        ['Catalog commit', report.candidate.catalogCommit ? `\`${report.candidate.catalogCommit}\`` : '-'],
        ['Fingerprint', report.candidate.fingerprint ? `\`${report.candidate.fingerprint}\`` : '-'],
        ['Frozen', report.candidate.frozen ? 'yes' : 'no'],
      ],
    ),
    '',
  );
  if (report.candidate.problems.length > 0)
    L.push('Not frozen because:', '', ...summarizeProblems(report.candidate.problems).map((p) => `- ${p}`), '');

  L.push('## Gates', '');
  L.push(
    ...table(
      ['Gate', 'Title', 'Status', 'Passed', 'Candidate-bound', 'Counting evidence', 'Open blockers', 'Open tasks'],
      report.gates.map((g) => [
        g.id,
        g.title,
        g.status,
        g.passed ? 'yes' : 'no',
        g.candidateBound ? 'yes' : 'no',
        `${g.evidence.filter((e) => e.counts).length}/${g.evidence.length}`,
        String(g.openBlockers.length),
        g.openTasks.join(', ') || '-',
      ]),
    ),
    '',
  );
  for (const g of report.gates) {
    if (g.openBlockers.length === 0) continue;
    L.push(`### ${g.id} open blockers`, '');
    for (const b of g.openBlockers)
      L.push(`- ${b.what.replace(/\r?\n/g, ' ')} Removable by: ${b.removableBy.replace(/\r?\n/g, ' ')}`);
    L.push('');
  }

  if (report.requirements.length > 0) {
    L.push('## Requirements', '');
    L.push(
      'Requirements the owner added after the plan of record. Their evidence must carry the current candidate fingerprint.',
      '',
    );
    L.push(
      ...table(
        ['Requirement', 'Title', 'Status', 'Passed', 'Counting evidence', 'Open blockers'],
        report.requirements.map((r) => [
          r.id,
          r.title,
          r.status,
          r.passed ? 'yes' : 'no',
          `${r.evidence.filter((e) => e.counts).length}/${r.evidence.length}`,
          String(r.openBlockers.length),
        ]),
      ),
      '',
    );
    for (const r of report.requirements) {
      if (r.openBlockers.length === 0) continue;
      L.push(`### ${r.id} open blockers`, '');
      for (const b of r.openBlockers)
        L.push(`- ${b.what.replace(/\r?\n/g, ' ')} Removable by: ${b.removableBy.replace(/\r?\n/g, ' ')}`);
      L.push('');
    }
  }

  L.push('## Tasks', '');
  L.push(
    ...table(
      ['Task', 'Priority', 'Status', 'Risk', 'Anchors', 'Evidence', 'Open blockers'],
      report.tasks.map((t) => [
        t.id,
        t.priority,
        t.status,
        t.risk ? `${t.risk.class}/${t.risk.severity}` : '-',
        t.anchors.join(', ') || '-',
        String(t.evidence),
        String(t.openBlockers),
      ]),
    ),
    '',
  );

  L.push('## Qualification reports', '');
  if (report.qualification.reports.length === 0)
    L.push('None committed. No real-host qualification of this candidate exists.', '');
  else
    L.push(
      ...table(
        ['File', 'Verdict', 'Counted', 'Why'],
        report.qualification.reports.map((r) => [r.file, r.verdict, r.counted ? 'yes' : 'no', r.why]),
      ),
      '',
    );

  L.push('## Catalog', '');
  const levels =
    Object.entries(report.catalog.byLevel)
      .map(([k, v]) => `${k}: ${v}`)
      .join(', ') || 'none';
  L.push(
    `${report.catalog.bundles} bundle(s) in the freeze record; ${report.catalog.digestsResolved} digest(s) resolved; by qualification level: ${levels}; assessed on a real host: ${report.catalog.hostAssessed}.`,
    '',
  );

  L.push('## External preview', '');
  if (!s.gates.includes('G10'))
    L.push(`Not a condition of this decision: the preview is G10, which the ${other} decision holds.`, '');
  const p = report.preview;
  L.push(`Authorized: ${p.authorized ? 'yes' : 'no'}. Participants: ${p.participants}.`);
  if (p.outcomes === 'none yet') L.push('Outcomes: none yet.');
  else {
    L.push('Outcomes by step:', '', ...Object.entries(p.outcomes).map(([k, v]) => `- ${k}: ${v}`));
  }
  L.push(`Open critical issues: ${p.openCritical.length === 0 ? 'none' : p.openCritical.join(', ')}.`, '');

  L.push('## Residual risks', '');
  if (report.residualRisks.length === 0) L.push('None recorded.', '');
  else
    L.push(
      ...table(
        ['Item', 'Class', 'Severity', 'Status', 'Issues'],
        report.residualRisks.map((r) => [
          r.item,
          r.risk.class,
          r.risk.severity,
          r.status,
          r.risk.issues.join(', ') || '-',
        ]),
      ),
      '',
    );

  if (Object.keys(s.placement).length > 0) {
    L.push('## Gate placement', '');
    L.push(
      'Which decision holds each gate, and why. Edit `docs/release/decisions.json` to move one; a gate carrying, or linking a task carrying, a critical or high security or data-loss risk cannot leave the release decision.',
      '',
    );
    L.push(
      ...table(
        ['Gate', 'Decision', 'Why'],
        Object.entries(s.placement).map(([g, why]) => [
          g,
          s.gates.includes(g) && !(s.decision === 'announcement' && s.inherited.includes(g)) ? s.decision : other,
          why,
        ]),
      ),
      '',
    );
  }

  if (s.proposals.length > 0) {
    L.push('## Proposals (not decisions)', '');
    for (const pr of s.proposals) L.push(`- ${pr}`);
    L.push('');
  }

  L.push('## Owner actions', '');
  for (const a of report.ownerActions)
    L.push(`- ${a.action.replace(/\r?\n/g, ' ')}${a.anchor ? ` (${a.anchor})` : ''}`);
  L.push('');

  L.push('## Approval', '');
  L.push(`State: ${report.approval.state}.`, '', report.approval.request, '');
  L.push(
    `Only the owner, or someone on the owner's explicit instruction, writes \`docs/release/${s.decision === 'release' ? 'approval.json' : 'announce-approval.json'}\`.`,
    '',
  );

  L.push('## Candidate record', '');
  L.push(renderCandidateBlock(rawCandidate), '');
  return L.join('\n');
}
