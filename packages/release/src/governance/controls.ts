/**
 * Read-only repository governance probes (spec 011 research R7).
 *
 * Every network call goes through `ghGet`, which always passes `-X GET`. This module
 * exports no write path: there is no function here that can issue another verb.
 */

import { isPinnedUses, usesRefs } from '../workflows/lint';

export type Outcome = 'present' | 'absent' | 'unverifiable';

export const CONTROL_IDS = [
  'branch-protection',
  'required-checks',
  'required-reviews',
  'force-push-blocked',
  'secret-scanning',
  'push-protection',
  'dependabot-alerts',
  'private-vuln-reporting',
  'codeowners',
  'security-policy',
  'contributing',
  'code-of-conduct',
  'dependency-updates',
  'actions-pinned',
  'default-token-read-only',
  'issue-templates',
  'org-2fa',
  'support-policy',
  'hangar-run',
] as const;
export type ControlId = (typeof CONTROL_IDS)[number];

export interface Control {
  id: ControlId;
  title: string;
  outcome: Outcome;
  observed: string;
  probe: string;
  note?: string;
}

export interface RepoGovernance {
  repo: string;
  adminAccess: boolean;
  controls: Control[];
}

export interface GhResponse {
  status: number;
  body: unknown;
}

/** Runs `gh <args>` and parses `--include` output. Injectable for tests. */
export type GhRunner = (args: string[]) => Promise<GhResponse>;

export function parseInclude(raw: string): GhResponse {
  const text = raw.replace(/\r\n/g, '\n');
  const m = /^HTTP\/[\d.]+\s+(\d{3})/.exec(text);
  const status = m ? Number(m[1]) : 0;
  const idx = text.indexOf('\n\n');
  const bodyText = idx >= 0 ? text.slice(idx + 2).trim() : '';
  let body: unknown = null;
  if (bodyText) {
    try {
      body = JSON.parse(bodyText);
    } catch {
      body = bodyText;
    }
  }
  return { status, body };
}

export const defaultRunner: GhRunner = async (args) => {
  const proc = Bun.spawn(['gh', ...args], { stdout: 'pipe', stderr: 'pipe' });
  const [out, err] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  const parsed = parseInclude(out || err);
  if (parsed.status === 0) throw new Error(`gh api produced no HTTP status: ${(err || out).trim().slice(0, 200)}`);
  return parsed;
};

/** The only way this module reaches the network. Always a GET. */
export function ghGet(run: GhRunner, path: string): Promise<GhResponse> {
  return run(['api', '-X', 'GET', path, '--include']);
}

const obj = (v: unknown): Record<string, unknown> => (typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : {});

function ctl(id: ControlId, title: string, outcome: Outcome, observed: string, probe: string, note?: string): Control {
  return note ? { id, title, outcome, observed, probe, note } : { id, title, outcome, observed, probe };
}

/** 403 -> unverifiable (no access). 404 -> absent only when we have admin; otherwise ambiguous. */
function missing(status: number, admin: boolean): { outcome: Outcome; observed: string } {
  if (status === 404 && admin) return { outcome: 'absent', observed: 'HTTP 404 (not configured)' };
  if (status === 404) return { outcome: 'unverifiable', observed: 'HTTP 404 (not configured, or no admin access to see it)' };
  return { outcome: 'unverifiable', observed: `HTTP ${status} (needs admin access)` };
}

async function fileExists(run: GhRunner, repo: string, paths: string[]): Promise<{ found: string | null; probe: string; status: number }> {
  let last = 404;
  for (const p of paths) {
    const r = await ghGet(run, `repos/${repo}/contents/${p}`);
    last = r.status;
    if (r.status === 200) return { found: p, probe: paths.map((x) => `repos/${repo}/contents/${x}`).join(' | '), status: 200 };
    if (r.status !== 404) return { found: null, probe: paths.map((x) => `repos/${repo}/contents/${x}`).join(' | '), status: r.status };
  }
  return { found: null, probe: paths.map((x) => `repos/${repo}/contents/${x}`).join(' | '), status: last };
}

interface Rule {
  type: string;
  parameters: Record<string, unknown>;
}

/** One source's verdict on a control: `undefined` when that source could not be read. */
interface Evidence {
  present: boolean | undefined;
  observed: string;
}

/**
 * The branch protection family, from BOTH places GitHub keeps it: classic branch protection
 * (`branches/{b}/protection`) and the rulesets active on the branch (`rules/branches/{b}`,
 * readable without admin). A control is `present` when either source shows it, `absent` only
 * when both sources were read and neither does, and `unverifiable` otherwise. When the branch
 * has no active rules the output is exactly the classic-only result.
 */
async function branchProtection(run: GhRunner, repo: string, branch: string, admin: boolean): Promise<Control[]> {
  const protPath = `repos/${repo}/branches/${branch}/protection`;
  const rulesPath = `repos/${repo}/rules/branches/${branch}`;
  const prot = await ghGet(run, protPath);
  const rulesRes = await ghGet(run, rulesPath);

  // Classic: read (200), known not configured (404 with admin), or unknown.
  const classicRead = prot.status === 200;
  const m = missing(prot.status, admin);
  const classicKnown = classicRead || m.outcome === 'absent';
  const classic = (present: boolean, observed: string): Evidence => (classicRead ? { present, observed } : { present: classicKnown ? false : undefined, observed: m.observed });

  const rules: Rule[] | null =
    rulesRes.status === 200 && Array.isArray(rulesRes.body)
      ? rulesRes.body.map((r) => ({ type: String(obj(r).type ?? ''), parameters: obj(obj(r).parameters) }))
      : null;
  const ofType = (t: string) => (rules ?? []).filter((r) => r.type === t);
  const fromRules = (present: boolean, observed: string): Evidence | null =>
    rules === null ? { present: undefined, observed: `rulesets: HTTP ${rulesRes.status}` } : rules.length === 0 ? null : { present, observed: `rulesets: ${observed}` };
  const probe = rules !== null && rules.length === 0 ? protPath : `${protPath} | ${rulesPath}`;

  const decide = (id: ControlId, title: string, c: Evidence, r: Evidence | null): Control => {
    const rulesKnown = rules !== null;
    const outcome: Outcome = c.present || r?.present ? 'present' : classicKnown && rulesKnown ? 'absent' : 'unverifiable';
    return ctl(id, title, outcome, r ? `${c.observed}; ${r.observed}` : c.observed, probe);
  };

  const p = obj(prot.body);
  const contexts = (obj(p.required_status_checks).contexts as string[] | undefined) ?? [];
  const checks = ((obj(p.required_status_checks).checks as { context: string }[] | undefined) ?? []).map((c) => c.context);
  const names = [...new Set([...contexts, ...checks])];
  const count = obj(p.required_pull_request_reviews).required_approving_review_count;
  const reviewCount = typeof count === 'number' ? count : 0;
  const noForce = obj(p.allow_force_pushes).enabled === false;
  const noDelete = obj(p.allow_deletions).enabled === false;

  const ruleTypes = [...new Set((rules ?? []).map((r) => r.type))].sort();
  const ruleChecks = [
    ...new Set(
      ofType('required_status_checks').flatMap((r) =>
        ((r.parameters.required_status_checks as unknown[] | undefined) ?? []).map((c) => obj(c).context).filter((c): c is string => typeof c === 'string'),
      ),
    ),
  ];
  const ruleReviews = Math.max(0, ...ofType('pull_request').map((r) => (typeof r.parameters.required_approving_review_count === 'number' ? r.parameters.required_approving_review_count : 0)));
  const ruleNoForce = ofType('non_fast_forward').length > 0;
  const ruleNoDelete = ofType('deletion').length > 0;

  // Force-push and deletion combine per flag: each may be blocked by either source.
  const forceC = classic(noForce && noDelete, `allow_force_pushes: ${!noForce}, allow_deletions: ${!noDelete}`);
  const forceR = fromRules(ruleNoForce && ruleNoDelete, `blocks force-push: ${ruleNoForce}, blocks deletion: ${ruleNoDelete}`);
  const forceBoth = classicRead && (noForce || ruleNoForce) && (noDelete || ruleNoDelete);

  return [
    decide('branch-protection', `Branch protection on ${branch}`, classic(true, `protected: ${branch}`), fromRules(ruleTypes.length > 0, ruleTypes.join(', '))),
    decide('required-checks', 'Required status checks', classic(names.length > 0, names.length > 0 ? names.join(', ') : 'none required'), fromRules(ruleChecks.length > 0, ruleChecks.length > 0 ? ruleChecks.join(', ') : 'none required')),
    decide('required-reviews', 'Required approving reviews', classic(reviewCount >= 1, `required_approving_review_count: ${reviewCount}`), fromRules(ruleReviews >= 1, `required_approving_review_count: ${ruleReviews}`)),
    decide('force-push-blocked', 'Force-push and deletion blocked', forceBoth ? { ...forceC, present: true } : forceC, forceR),
  ];
}

/**
 * `actions-pinned` (spec 013 R13): every `uses:` in `.github/workflows/*` is a local action,
 * a digest-pinned docker image, or ends in a full 40-hex commit SHA.
 */
async function actionsPinned(run: GhRunner, repo: string): Promise<Control> {
  const id = 'actions-pinned';
  const title = 'Third-party actions pinned to commit SHAs';
  const dir = `repos/${repo}/contents/.github/workflows`;
  const list = await ghGet(run, dir);
  if (list.status === 404) return ctl(id, title, 'present', 'no .github/workflows directory', dir);
  if (list.status !== 200 || !Array.isArray(list.body)) return ctl(id, title, 'unverifiable', `HTTP ${list.status}`, dir);
  const files = list.body
    .map((e) => obj(e))
    .filter((e) => e.type === 'file' && typeof e.path === 'string' && /\.ya?ml$/.test(e.path as string))
    .map((e) => e.path as string)
    .sort();
  const unpinned: string[] = [];
  for (const f of files) {
    const r = await ghGet(run, `repos/${repo}/contents/${f}`);
    const b = obj(r.body);
    if (r.status !== 200 || typeof b.content !== 'string') return ctl(id, title, 'unverifiable', `${f}: HTTP ${r.status}`, `${dir} + each file`);
    const text = Buffer.from(b.content, 'base64').toString('utf8');
    for (const ref of usesRefs(text)) if (!isPinnedUses(ref)) unpinned.push(`${f.split('/').pop()}: ${ref}`);
  }
  const probe = `${dir} + each file`;
  if (unpinned.length === 0) return ctl(id, title, 'present', `${files.length} workflow(s), every uses: pinned`, probe);
  return ctl(id, title, 'absent', `unpinned: ${[...new Set(unpinned)].join(', ')}`, probe);
}

/** `default-token-read-only` (spec 013 R13): the repository's default GITHUB_TOKEN permission is read. */
async function defaultTokenReadOnly(run: GhRunner, repo: string): Promise<Control> {
  const id = 'default-token-read-only';
  const title = 'Default workflow token is read-only';
  const path = `repos/${repo}/actions/permissions/workflow`;
  const r = await ghGet(run, path);
  if (r.status !== 200) return ctl(id, title, 'unverifiable', `HTTP ${r.status} (needs admin access)`, path);
  const p = obj(r.body).default_workflow_permissions;
  if (p === 'read') return ctl(id, title, 'present', 'default_workflow_permissions: read', path);
  if (p === 'write') return ctl(id, title, 'absent', 'default_workflow_permissions: write', path);
  return ctl(id, title, 'unverifiable', `default_workflow_permissions: ${String(p)}`, path);
}

/**
 * `issue-templates` (spec 018, Hangar `templates`): `.github/ISSUE_TEMPLATE` lists at least one
 * template file other than `config.yml`. The observed string also says whether a pull-request
 * template exists, which Hangar counts toward the same check.
 */
async function issueTemplates(run: GhRunner, repo: string): Promise<Control> {
  const id = 'issue-templates';
  const title = 'Issue and pull-request templates';
  const dir = `repos/${repo}/contents/.github/ISSUE_TEMPLATE`;
  const pr = await fileExists(run, repo, ['.github/PULL_REQUEST_TEMPLATE.md', '.github/pull_request_template.md', 'PULL_REQUEST_TEMPLATE.md']);
  const probe = `${dir} | ${pr.probe}`;
  const prNote = pr.found ? `pull-request template: ${pr.found}` : pr.status === 404 ? 'no pull-request template' : `pull-request template: HTTP ${pr.status}`;
  const list = await ghGet(run, dir);
  if (list.status === 404) return ctl(id, title, 'absent', `no .github/ISSUE_TEMPLATE directory; ${prNote}`, probe);
  if (list.status !== 200 || !Array.isArray(list.body)) return ctl(id, title, 'unverifiable', `HTTP ${list.status}`, probe);
  const names = list.body
    .map((e) => obj(e))
    .filter((e) => e.type === 'file' && typeof e.name === 'string')
    .map((e) => e.name as string)
    .filter((n) => /\.(md|ya?ml)$/i.test(n) && !/^config\.ya?ml$/i.test(n))
    .sort();
  if (names.length === 0) return ctl(id, title, 'absent', `.github/ISSUE_TEMPLATE has no template file; ${prNote}`, probe);
  return ctl(id, title, 'present', `${names.join(', ')}; ${prNote}`, probe);
}

/**
 * `org-2fa` (spec 018, Hangar `two_fa`): the owning organization requires two-factor
 * authentication. GitHub returns `two_factor_requirement_enabled` only to organization owners,
 * so a missing field is unverifiable, never absent.
 */
async function orgTwoFactor(run: GhRunner, repo: string, ownerType: unknown): Promise<Control> {
  const id = 'org-2fa';
  const title = 'Organization requires two-factor authentication';
  const owner = repo.split('/')[0]!;
  const path = `orgs/${owner}`;
  const manual = `Organization owner checks Settings → Authentication security → "Require two-factor authentication" for ${owner}.`;
  if (ownerType !== undefined && ownerType !== 'Organization') return ctl(id, title, 'unverifiable', `owner type is ${String(ownerType)}, not an organization`, path, manual);
  const r = await ghGet(run, path);
  if (r.status !== 200) return ctl(id, title, 'unverifiable', `HTTP ${r.status} (needs organization owner access)`, path, manual);
  const v = obj(r.body).two_factor_requirement_enabled;
  if (v === true) return ctl(id, title, 'present', 'two_factor_requirement_enabled: true', path);
  if (v === false) return ctl(id, title, 'absent', 'two_factor_requirement_enabled: false', path);
  return ctl(id, title, 'unverifiable', 'two_factor_requirement_enabled not visible to this token', path, manual);
}

/** `support-policy` (spec 018): a SUPPORT.md in one of the locations GitHub recognises. */
async function supportPolicy(run: GhRunner, repo: string): Promise<Control> {
  const s = await fileExists(run, repo, ['SUPPORT.md', '.github/SUPPORT.md', 'docs/SUPPORT.md']);
  if (s.found) return ctl('support-policy', 'Support statement', 'present', s.found, s.probe);
  if (s.status === 404) return ctl('support-policy', 'Support statement', 'absent', 'no SUPPORT.md', s.probe);
  return ctl('support-policy', 'Support statement', 'unverifiable', `HTTP ${s.status}`, s.probe);
}

export async function probeRepo(run: GhRunner, repo: string): Promise<RepoGovernance> {
  const repoRes = await ghGet(run, `repos/${repo}`);
  if (repoRes.status !== 200) throw new Error(`repos/${repo}: HTTP ${repoRes.status}`);
  const r = obj(repoRes.body);
  const admin = obj(r.permissions).admin === true;
  const branch = typeof r.default_branch === 'string' ? r.default_branch : 'main';
  const controls: Control[] = [];

  controls.push(...(await branchProtection(run, repo, branch, admin)));

  // Repo security_and_analysis (visible to admins only).
  const sa = obj(r.security_and_analysis);
  const saStatus = (key: string): string | undefined => {
    const s = obj(sa[key]).status;
    return typeof s === 'string' ? s : undefined;
  };
  for (const [id, title, key] of [
    ['secret-scanning', 'Secret scanning', 'secret_scanning'],
    ['push-protection', 'Push protection', 'secret_scanning_push_protection'],
  ] as const) {
    const s = saStatus(key);
    const probe = `repos/${repo} .security_and_analysis.${key}.status`;
    if (s === 'enabled') controls.push(ctl(id, title, 'present', 'enabled', probe));
    else if (s === 'disabled') controls.push(ctl(id, title, 'absent', 'disabled', probe));
    else controls.push(ctl(id, title, 'unverifiable', 'security_and_analysis not visible to this token', probe));
  }

  // Dependabot alerts.
  const va = await ghGet(run, `repos/${repo}/vulnerability-alerts`);
  const vaProbe = `repos/${repo}/vulnerability-alerts`;
  if (va.status === 204) controls.push(ctl('dependabot-alerts', 'Dependabot alerts', 'present', 'HTTP 204 (enabled)', vaProbe));
  else {
    const m = missing(va.status, admin);
    controls.push(ctl('dependabot-alerts', 'Dependabot alerts', m.outcome, m.observed, vaProbe));
  }

  // Private vulnerability reporting.
  const pvr = await ghGet(run, `repos/${repo}/private-vulnerability-reporting`);
  const pvrProbe = `repos/${repo}/private-vulnerability-reporting`;
  if (pvr.status === 200) {
    const en = obj(pvr.body).enabled === true;
    controls.push(ctl('private-vuln-reporting', 'Private vulnerability reporting', en ? 'present' : 'absent', `enabled: ${en}`, pvrProbe));
  } else controls.push(ctl('private-vuln-reporting', 'Private vulnerability reporting', 'unverifiable', `HTTP ${pvr.status} (needs admin access)`, pvrProbe));

  // CODEOWNERS.
  const co = await fileExists(run, repo, ['.github/CODEOWNERS', 'CODEOWNERS', 'docs/CODEOWNERS']);
  controls.push(
    co.found
      ? ctl('codeowners', 'CODEOWNERS', 'present', co.found, co.probe)
      : co.status === 404
        ? ctl('codeowners', 'CODEOWNERS', 'absent', 'no CODEOWNERS file', co.probe)
        : ctl('codeowners', 'CODEOWNERS', 'unverifiable', `HTTP ${co.status}`, co.probe),
  );

  // SECURITY.md via contents; CONTRIBUTING and CODE_OF_CONDUCT via the community profile.
  const sec = await fileExists(run, repo, ['SECURITY.md', '.github/SECURITY.md', 'docs/SECURITY.md']);
  controls.push(
    sec.found
      ? ctl('security-policy', 'Security policy', 'present', sec.found, sec.probe)
      : sec.status === 404
        ? ctl('security-policy', 'Security policy', 'absent', 'no SECURITY.md', sec.probe)
        : ctl('security-policy', 'Security policy', 'unverifiable', `HTTP ${sec.status}`, sec.probe),
  );
  const profile = await ghGet(run, `repos/${repo}/community/profile`);
  const profileProbe = `repos/${repo}/community/profile`;
  for (const [id, title, key] of [
    ['contributing', 'CONTRIBUTING', 'contributing'],
    ['code-of-conduct', 'Code of conduct', 'code_of_conduct'],
  ] as const) {
    if (profile.status !== 200) controls.push(ctl(id, title, 'unverifiable', `HTTP ${profile.status}`, profileProbe));
    else {
      const f = obj(obj(profile.body).files)[key];
      controls.push(f ? ctl(id, title, 'present', 'present in community profile', profileProbe) : ctl(id, title, 'absent', `files.${key} is null`, profileProbe));
    }
  }

  // Dependency update automation.
  const du = await fileExists(run, repo, ['.github/dependabot.yml', 'renovate.json', '.github/renovate.json']);
  controls.push(
    du.found
      ? ctl('dependency-updates', 'Dependency update automation', 'present', du.found, du.probe)
      : du.status === 404
        ? ctl('dependency-updates', 'Dependency update automation', 'absent', 'no dependabot.yml or renovate.json', du.probe)
        : ctl('dependency-updates', 'Dependency update automation', 'unverifiable', `HTTP ${du.status}`, du.probe),
  );

  controls.push(await actionsPinned(run, repo));
  controls.push(await defaultTokenReadOnly(run, repo));
  controls.push(await issueTemplates(run, repo));
  controls.push(await orgTwoFactor(run, repo, obj(r.owner).type));
  controls.push(await supportPolicy(run, repo));

  controls.push(
    ctl('hangar-run', 'Hangar governance run', 'unverifiable', 'not performed by this check', 'n/a (manual)', 'Run the Hangar policy check (hola#375) manually and record the result in ledger task 38.'),
  );

  const order = new Map(CONTROL_IDS.map((id, i) => [id, i]));
  controls.sort((a, b) => order.get(a.id)! - order.get(b.id)!);
  return { repo, adminAccess: admin, controls };
}
