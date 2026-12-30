import { GROUPS, PROMPT_BATCHES, STATUSES } from './types';
import type { Blocker, EvidenceItem, Gate, Ledger, Task } from './types';

/**
 * Shared contracts that several prompts must coordinate on, from the plan of record's batch
 * table: deployment, manifest and grant contracts for prompts 02, 04 and 05 (prompt 04 "coordinate
 * interface changes with 2"; prompt 03 aligns with 2 on the trust policy).
 */
export const SHARED_CONTRACTS: Readonly<Record<string, string>> = Object.freeze({
  '02': 'deployment, manifest and grant contracts',
  '03': 'trust policy (aligns with 02)',
  '04': 'deployment, manifest and grant contracts (interface changes coordinated with 02)',
  '05': 'deployment, manifest and grant contracts (final isolation tests after 02)',
});

const GROUP_TITLES: Record<string, string> = {
  'security-trust': 'Security and trust',
  'reliability-release': 'Reliability and release',
  'first-time-ux': 'First-time user experience',
  catalog: 'Catalog',
  'docs-governance': 'Documentation and governance',
  'marketing-community': 'Marketing and community',
};

function esc(s: string): string {
  return s.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

function anchorLink(a: string): string {
  const [repo, n] = a.split('#');
  return `[${a}](https://github.com/try-hola/${repo === 'apps' ? 'apps' : 'hola'}/issues/${n})`;
}

function openBlockers(b: Blocker[]): number {
  return b.filter((x) => x.open).length;
}

function table(headers: string[], rows: string[][]): string[] {
  return [
    `| ${headers.join(' | ')} |`,
    `| ${headers.map(() => '---').join(' | ')} |`,
    ...rows.map((r) => `| ${r.map(esc).join(' | ')} |`),
  ];
}

function evidenceLines(ev: EvidenceItem[]): string[] {
  const out: string[] = [];
  for (const e of ev) {
    const counts = e.counts
      ? ` (${(['pass', 'fail', 'skip'] as const)
          .filter((k) => e.counts?.[k] !== undefined)
          .map((k) => `${k} ${e.counts?.[k]}`)
          .join(', ')})`
      : '';
    out.push(`- Evidence \`${e.result}\`${counts} at \`${e.ref}\` on ${e.date}: \`${e.command}\` [${e.environment}]`);
    if (e.summary) out.push(`  - ${e.summary.replace(/\r?\n/g, ' ')}`);
    for (const l of e.links ?? []) out.push(`  - ${l}`);
  }
  return out;
}

function blockerLines(bl: Blocker[]): string[] {
  return bl.map(
    (b) =>
      `- Blocker (${b.open ? 'open' : 'closed'}) since ${b.since}: ${b.what.replace(/\r?\n/g, ' ')} Removable by: ${b.removableBy}`,
  );
}

function detail(
  title: string,
  e: { evidence: EvidenceItem[]; blockers: Blocker[]; notes?: string; deferral?: Task['deferral'] },
): string[] {
  if (e.evidence.length === 0 && e.blockers.length === 0 && !e.notes && !e.deferral) return [];
  const out = [`#### ${title}`, ''];
  if (e.notes) out.push(`- Notes: ${e.notes.replace(/\r?\n/g, ' ')}`);
  if (e.deferral)
    out.push(`- Deferred: ${e.deferral.reason} (approved by ${e.deferral.approvedBy} on ${e.deferral.approvedOn})`);
  out.push(...evidenceLines(e.evidence), ...blockerLines(e.blockers), '');
  return out;
}

/** Deterministic Markdown view of the ledger. The same input always yields the same string. */
export function render(ledger: Ledger): string {
  const L: string[] = [];
  L.push('# Release readiness ledger', '');
  L.push(
    '> Generated from `docs/release/ledger.json` - do not edit. Regenerate with `bun run --cwd packages/release ledger render`.',
    '',
  );
  L.push(`Plan of record: ${ledger.planOfRecord.url} (reviewed ${ledger.planOfRecord.reviewed}).`, '');

  L.push('## Summary', '');
  const count = (items: { status: string }[], s: string) => items.filter((i) => i.status === s).length;
  L.push(
    ...table(
      ['Status', 'Tasks', 'Gates'],
      STATUSES.map((s) => [s, String(count(ledger.tasks, s)), String(count(ledger.gates, s))]),
    ),
    '',
  );

  const byId = [...ledger.tasks].sort((a, b) => a.id.localeCompare(b.id));
  for (const priority of ['P0', 'P1'] as const) {
    L.push(`## ${priority} tasks`, '');
    for (const group of GROUPS) {
      const rows = byId.filter((t) => t.priority === priority && t.group === group);
      if (rows.length === 0) continue;
      L.push(`### ${GROUP_TITLES[group]}`, '');
      L.push(
        ...table(
          ['ID', 'Title', 'Owner', 'Status', 'Risk', 'Prompt', 'Gates', 'Anchors', 'Evidence', 'Open blockers'],
          rows.map((t) => [
            t.id,
            t.title,
            t.owner,
            t.status,
            t.risk ? `${t.risk.class}/${t.risk.severity}` : '-',
            t.owningPrompt,
            t.gates.join(', ') || '-',
            t.anchors.map(anchorLink).join(', ') || '-',
            String(t.evidence.length),
            String(openBlockers(t.blockers)),
          ]),
        ),
        '',
      );
    }
  }

  L.push('## Gates', '');
  const gates = [...ledger.gates].sort((a, b) => a.id.localeCompare(b.id));
  L.push(
    ...table(
      ['Gate', 'Title', 'Status', 'Tasks', 'Evidence', 'Open blockers'],
      gates.map((g: Gate) => [
        g.id,
        g.title,
        g.status,
        g.tasks.join(', '),
        String(g.evidence.length),
        String(openBlockers(g.blockers)),
      ]),
    ),
    '',
  );

  const requirements = [...(ledger.requirements ?? [])].sort((a, b) => a.id.localeCompare(b.id));
  if (requirements.length > 0) {
    L.push('## Requirements', '');
    L.push(
      'Added by the owner after the plan of record. `docs/release/decisions.json` says which decision needs each one.',
      '',
    );
    L.push(
      ...table(
        ['Requirement', 'Title', 'Owner', 'Status', 'Evidence', 'Open blockers'],
        requirements.map((r) => [
          r.id,
          r.title,
          r.owner,
          r.status,
          String(r.evidence.length),
          String(openBlockers(r.blockers)),
        ]),
      ),
      '',
    );
  }

  const detailBlocks: string[] = [];
  for (const t of byId) detailBlocks.push(...detail(`Task ${t.id}: ${t.title}`, t));
  for (const g of gates) detailBlocks.push(...detail(`Gate ${g.id}`, g));
  for (const r of requirements) detailBlocks.push(...detail(`Requirement ${r.id}`, r));
  if (detailBlocks.length > 0) L.push('## Evidence and blockers', '', ...detailBlocks);

  L.push('## Prompt matrix', '');
  L.push('Each task has exactly one owning prompt. Contributions and gate coverage are derived from the ledger.', '');
  L.push(
    ...table(
      ['Prompt', 'Workstream', 'Owns tasks', 'Contributes to', 'Gates touched', 'Depends on', 'Shared contracts'],
      PROMPT_BATCHES.map((b) => {
        const owned = byId.filter((t) => t.owningPrompt === b.prompt);
        const contributed = byId.filter((t) => t.contributingPrompts.includes(b.prompt));
        const gateIds = [...new Set([...owned, ...contributed].flatMap((t) => t.gates))].sort();
        return [
          b.prompt,
          b.workstream,
          owned.map((t) => t.id).join(', ') || '-',
          contributed.map((t) => t.id).join(', ') || '-',
          b.prompt === '10' ? 'all (go/no-go sign-off)' : gateIds.join(', ') || '-',
          b.dependsOn.join(', ') || '-',
          SHARED_CONTRACTS[b.prompt] ?? '-',
        ];
      }),
    ),
    '',
  );
  return L.join('\n');
}
