import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { validateCandidate } from '../candidate/validate';
import { canonicalJson } from '../trusted-root/compare';
import { errorsOf, validate } from '../ledger/validate';
import type { Ledger } from '../ledger/types';
import { validatePreview } from '../preview/validate';
import type { ApprovalFile, DecisionInputs, QualificationFile } from './types';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
export const DEFAULT_DIR = resolve(repoRoot, 'docs/release');

const HEX64_RE = /^[0-9a-f]{64}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const sha256 = (b: Buffer | string): string => createHash('sha256').update(b).digest('hex');
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

export interface LoadedInputs {
  inputs: DecisionInputs;
  /** Parse failures and structural violations; `render` refuses to write while any exist. */
  problems: string[];
}

/** Shape check for `approval.json` (approval.schema.json). */
export function validateApproval(input: unknown): string[] {
  const out: string[] = [];
  if (!isObj(input)) return ['approval.json: shape: must be a JSON object'];
  if (input.schemaVersion !== 1) out.push('approval.json: schemaVersion: must be 1');
  const a = input.approval;
  if (a === undefined) out.push('approval.json: approval: must be present (null until the owner approves)');
  else if (a !== null) {
    if (!isObj(a)) out.push('approval.json: approval: must be null or an object');
    else {
      if (a.decision !== 'GO') out.push('approval.json: approval.decision: must be GO');
      if (typeof a.approvedBy !== 'string' || a.approvedBy.trim() === '')
        out.push('approval.json: approval.approvedBy: must be a non-empty string');
      if (typeof a.approvedOn !== 'string' || !DATE_RE.test(a.approvedOn))
        out.push('approval.json: approval.approvedOn: must be YYYY-MM-DD');
      if (typeof a.inputFingerprint !== 'string' || !HEX64_RE.test(a.inputFingerprint))
        out.push('approval.json: approval.inputFingerprint: must be 64 lowercase hex characters');
    }
  }
  return out;
}

/**
 * A copy of the ledger with every array put in a canonical order. Ledger array order is not
 * semantic (tasks, gates, evidence, blockers, anchors), so neither the fingerprint nor any
 * rendered output may depend on it; the candidate and preview records enforce their own order.
 */
export function normalizeLedger(ledger: Ledger): Ledger {
  const norm = (v: unknown): unknown => {
    if (Array.isArray(v)) {
      const items = v.map(norm);
      return items.sort((a, b) => {
        const x = canonicalJson(a);
        const y = canonicalJson(b);
        return x < y ? -1 : x > y ? 1 : 0;
      });
    }
    if (isObj(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, norm(x)]));
    return v;
  };
  return norm(ledger) as Ledger;
}

/**
 * The fingerprint the owner approves: the ledger, the freeze record, the preview record and the
 * committed qualification reports (by content hash). The approval file is excluded, otherwise
 * approving would change what was approved (research R6).
 */
export function inputFingerprint(
  inputs: Pick<DecisionInputs, 'ledger' | 'candidate' | 'preview' | 'qualification'>,
): string {
  const qualification = [...inputs.qualification]
    .map((q) => ({ file: q.file, sha256: q.sha256 }))
    .sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
  return sha256(
    canonicalJson({
      ledger: normalizeLedger(inputs.ledger),
      candidate: inputs.candidate,
      preview: inputs.preview,
      qualification,
    }),
  );
}

function readJson(path: string, label: string, problems: string[]): unknown {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (e) {
    problems.push(`${label}: unreadable: ${(e as Error).message}`);
    return null;
  }
}

/** Loads every decision input from a release directory (default `docs/release`). */
export function loadInputs(dir = DEFAULT_DIR): LoadedInputs {
  const problems: string[] = [];
  const ledger = readJson(join(dir, 'ledger.json'), 'ledger.json', problems) as Ledger;
  const candidate = readJson(join(dir, 'candidate.json'), 'candidate.json', problems);
  const preview = readJson(join(dir, 'preview/outcomes.json'), 'preview/outcomes.json', problems);
  const approval = readJson(join(dir, 'approval.json'), 'approval.json', problems);
  const qualification: QualificationFile[] = [];
  const qdir = join(dir, 'qualification');
  if (existsSync(qdir)) {
    for (const name of readdirSync(qdir)
      .filter((n) => n.endsWith('.json'))
      .sort()) {
      const bytes = readFileSync(join(qdir, name));
      try {
        const report = JSON.parse(bytes.toString('utf8')) as { phases?: { name?: unknown }[] };
        // Spec 002: MCP ships experimental and off; its evidence never enters the release records.
        if (Array.isArray(report?.phases) && report.phases.some((p) => p?.name === 'mcp'))
          problems.push(
            `qualification/${name}: carries an mcp phase; MCP evidence is not release qualification evidence`,
          );
        qualification.push({ file: `qualification/${name}`, sha256: sha256(bytes), report });
      } catch (e) {
        problems.push(`qualification/${name}: unreadable: ${(e as Error).message}`);
      }
    }
  }
  if (ledger)
    for (const v of errorsOf(validate(ledger))) problems.push(`ledger.json: ${v.path}: ${v.rule}: ${v.message}`);
  if (candidate !== null)
    for (const v of validateCandidate(candidate)) problems.push(`candidate.json: ${v.path}: ${v.rule}: ${v.message}`);
  if (preview !== null)
    for (const v of validatePreview(preview))
      problems.push(`preview/outcomes.json: ${v.path}: ${v.rule}: ${v.message}`);
  if (approval !== null) problems.push(...validateApproval(approval));
  return { inputs: { ledger, candidate, preview, qualification, approval } as DecisionInputs, problems };
}

export type { ApprovalFile };
