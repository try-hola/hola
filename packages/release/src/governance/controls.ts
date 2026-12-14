/**
 * Read-only repository governance probes (spec 011 research R7).
 *
 * Every network call goes through `ghGet`, which always passes `-X GET`. This module
 * exports no write path: there is no function here that can issue another verb.
 */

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

export async function probeRepo(run: GhRunner, repo: string): Promise<RepoGovernance> {
  const repoRes = await ghGet(run, `repos/${repo}`);
  if (repoRes.status !== 200) throw new Error(`repos/${repo}: HTTP ${repoRes.status}`);
  const r = obj(repoRes.body);
  const admin = obj(r.permissions).admin === true;
  const branch = typeof r.default_branch === 'string' ? r.default_branch : 'main';
  const controls: Control[] = [];

  // Branch protection family.
  const protPath = `repos/${repo}/branches/${branch}/protection`;
  const prot = await ghGet(run, protPath);
  if (prot.status === 200) {
    const p = obj(prot.body);
    const contexts = (obj(p.required_status_checks).contexts as string[] | undefined) ?? [];
    const checks = ((obj(p.required_status_checks).checks as { context: string }[] | undefined) ?? []).map((c) => c.context);
    const names = [...new Set([...contexts, ...checks])];
    const count = obj(p.required_pull_request_reviews).required_approving_review_count;
    const reviewCount = typeof count === 'number' ? count : 0;
    const noForce = obj(p.allow_force_pushes).enabled === false;
    const noDelete = obj(p.allow_deletions).enabled === false;
    controls.push(ctl('branch-protection', `Branch protection on ${branch}`, 'present', `protected: ${branch}`, protPath));
    controls.push(ctl('required-checks', 'Required status checks', names.length > 0 ? 'present' : 'absent', names.length > 0 ? names.join(', ') : 'none required', protPath));
    controls.push(ctl('required-reviews', 'Required approving reviews', reviewCount >= 1 ? 'present' : 'absent', `required_approving_review_count: ${reviewCount}`, protPath));
    controls.push(ctl('force-push-blocked', 'Force-push and deletion blocked', noForce && noDelete ? 'present' : 'absent', `allow_force_pushes: ${!noForce}, allow_deletions: ${!noDelete}`, protPath));
  } else {
    const m = missing(prot.status, admin);
    const title = (id: ControlId, t: string) => ctl(id, t, m.outcome, m.observed, protPath);
    controls.push(title('branch-protection', `Branch protection on ${branch}`));
    controls.push(title('required-checks', 'Required status checks'));
    controls.push(title('required-reviews', 'Required approving reviews'));
    controls.push(title('force-push-blocked', 'Force-push and deletion blocked'));
  }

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

  controls.push(
    ctl('hangar-run', 'Hangar governance run', 'unverifiable', 'not performed by this check', 'n/a (manual)', 'Run the Hangar policy check (hola#375) manually and record the result in ledger task 38.'),
  );

  const order = new Map(CONTROL_IDS.map((id, i) => [id, i]));
  controls.sort((a, b) => order.get(a.id)! - order.get(b.id)!);
  return { repo, adminAccess: admin, controls };
}
