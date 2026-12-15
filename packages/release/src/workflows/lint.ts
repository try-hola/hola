/**
 * Hermetic GitHub Actions workflow hardening lint (spec 013, FR-020/FR-021, SC-005).
 *
 * Pure over file text: no network, no `gh`. The same rules back the governance
 * `actions-pinned` control (which fetches the text read-only) and the workflow test that
 * runs on every pull request.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export interface WorkflowFinding {
  file: string;
  rule: 'unpinned-action' | 'no-top-level-permissions' | 'workflow-level-write' | 'id-token-outside-allowed' | 'untrusted-input-in-run' | 'invalid-yaml';
  detail: string;
}

export interface LintOptions {
  /** Workflow file names (basename) whose JOBS may request `id-token: write`. */
  idTokenAllowed?: string[];
}

const SHA = /^[0-9a-f]{40}$/;

/** Is a `uses:` value acceptable? Local actions and digest-pinned docker images are; any other ref must be a full commit SHA. */
export function isPinnedUses(ref: string): boolean {
  const v = ref.trim().replace(/^['"]|['"]$/g, '');
  if (v.startsWith('./')) return true;
  if (v.startsWith('docker://')) return /@sha256:[0-9a-f]{64}$/.test(v);
  const at = v.lastIndexOf('@');
  return at > 0 && SHA.test(v.slice(at + 1));
}

/** Every `uses:` value in a workflow, from the raw text (comments stripped). */
export function usesRefs(text: string): string[] {
  const out: string[] = [];
  for (const line of text.split('\n')) {
    const m = /^\s*(?:-\s*)?uses:\s*(\S+)/.exec(line);
    if (m) out.push(m[1]!.replace(/^['"]|['"]$/g, ''));
  }
  return out;
}

const obj = (v: unknown): Record<string, unknown> => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

function grantsWrite(perms: unknown): string[] {
  if (perms === 'write-all') return ['write-all'];
  return Object.entries(obj(perms))
    .filter(([, v]) => v === 'write')
    .map(([k]) => `${k}: write`);
}

/**
 * Expressions an attacker can influence (issue/PR text, branch names, dispatch inputs)
 * must reach a shell through `env:`, never interpolated into `run:` (script injection).
 */
const UNTRUSTED = /\$\{\{\s*(github\.event\.inputs\.|inputs\.|github\.head_ref|github\.event\.(issue|pull_request|comment|review|head_commit|commits|pages)\b[^}]*\b(title|body|message|name|ref|label|head_ref|default_branch|email))/;

export function lintWorkflowText(file: string, text: string, opts: LintOptions = {}): WorkflowFinding[] {
  const findings: WorkflowFinding[] = [];
  for (const ref of usesRefs(text)) {
    if (!isPinnedUses(ref)) findings.push({ file, rule: 'unpinned-action', detail: ref });
  }
  let doc: Record<string, unknown>;
  try {
    doc = obj(Bun.YAML.parse(text));
  } catch (e) {
    findings.push({ file, rule: 'invalid-yaml', detail: (e as Error).message });
    return findings;
  }
  if (!('permissions' in doc)) findings.push({ file, rule: 'no-top-level-permissions', detail: 'no workflow-level permissions block (the default token may be read-write)' });
  for (const w of grantsWrite(doc.permissions)) findings.push({ file, rule: 'workflow-level-write', detail: w });
  if (obj(doc.permissions)['id-token'] === 'write') findings.push({ file, rule: 'id-token-outside-allowed', detail: 'id-token: write at workflow level' });

  const base = file.split('/').pop()!;
  for (const [jobId, job] of Object.entries(obj(doc.jobs))) {
    const j = obj(job);
    if (obj(j.permissions)['id-token'] === 'write' && !(opts.idTokenAllowed ?? []).includes(base)) {
      findings.push({ file, rule: 'id-token-outside-allowed', detail: `job ${jobId}` });
    }
    const steps = Array.isArray(j.steps) ? j.steps : [];
    steps.forEach((s, i) => {
      const run = obj(s).run;
      if (typeof run === 'string' && UNTRUSTED.test(run)) {
        findings.push({ file, rule: 'untrusted-input-in-run', detail: `job ${jobId} step ${i + 1}: ${UNTRUSTED.exec(run)![0]}` });
      }
    });
  }
  return findings;
}

/** Lints every `*.yml` / `*.yaml` in `dir` (non-recursive, like GitHub). */
export function lintWorkflows(dir: string, opts: LintOptions = {}): { files: string[]; findings: WorkflowFinding[] } {
  const files = readdirSync(dir)
    .filter((f) => f.endsWith('.yml') || f.endsWith('.yaml'))
    .sort();
  const findings = files.flatMap((f) => lintWorkflowText(f, readFileSync(join(dir, f), 'utf8'), opts));
  return { files, findings };
}
