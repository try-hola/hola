import {
  requiredAcknowledgement,
  rollbackSupersessionWarning,
  supersessionFindingLines,
  supersessionHeadline,
  supersessionKevLine,
  supersessionRemedy,
  updateFixHeadline,
  type SupersessionAssessment,
} from '@hola/shared';

/**
 * CLI text for a superseded-version assessment (spec 024), in the words the
 * dashboard uses. Never says "not exploited": without a KEV record the text says
 * the status was not recorded.
 *
 * - `install`: shown after the draft is created, before anything is finalized.
 * - `installed`: rule 3, on `hola show` / `hola deployments` / the update check.
 * - `rollback`: the warning a rollback prints (never a refusal).
 */
export function supersessionLines(
  a: SupersessionAssessment,
  kind: 'install' | 'installed' | 'rollback',
  deploymentId?: string,
): string[] {
  const head =
    kind === 'install'
      ? `Superseded: ${supersessionHeadline(a)}`
      : kind === 'installed'
        ? `Security update: ${updateFixHeadline(a)}`
        : `Warning: ${rollbackSupersessionWarning(a)}`;
  const lines = [head];
  supersessionFindingLines(a).forEach((line, i) => {
    lines.push(`  ${line}`);
    const issue = a.findings[i]?.issue;
    if (issue) lines.push(`    Tracking issue: ${issue}`);
  });
  lines.push(`  ${supersessionKevLine(a)}`);
  if (kind === 'install') lines.push(`  ${supersessionRemedy(a)}`);
  if (kind === 'installed' && a.status !== 'unverified') {
    lines.push(`  Upgrade with: hola upgrade ${deploymentId ?? '<deployment>'} (nothing is updated automatically)`);
  }
  return lines;
}

/**
 * The flag an install of this assessment still lacks, or undefined when the
 * given flags suffice. The server enforces the same rule; this only lets the CLI
 * stop before finalizing, naming the flag.
 */
export function missingSupersessionFlag(
  a: SupersessionAssessment | undefined,
  flags: { allowSuperseded?: boolean; allowExploited?: boolean },
): '--allow-superseded' | '--allow-exploited' | undefined {
  const need = requiredAcknowledgement(a);
  if (need === 'override') return flags.allowExploited ? undefined : '--allow-exploited';
  if (need === 'confirm') return flags.allowSuperseded || flags.allowExploited ? undefined : '--allow-superseded';
  return undefined;
}

/** One short marker for the deployment list's row. */
export function updateFixMarker(a: SupersessionAssessment | undefined): string | undefined {
  if (!a) return undefined;
  if (a.status === 'unverified') return 'waived-vuln fix unverified';
  return a.status === 'superseded-exploited' ? 'fixes known-exploited vuln' : 'fixes waived vuln';
}
