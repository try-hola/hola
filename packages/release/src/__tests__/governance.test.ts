import { describe, expect, test } from 'bun:test';

import { governanceCheck } from '../governance/cli';
import { CONTROL_IDS, parseInclude, probeRepo } from '../governance/controls';
import type { GhResponse, GhRunner } from '../governance/controls';

interface Scenario {
  admin: boolean;
  protection: GhResponse;
  /** GET repos/o/r/rules/branches/main; defaults to 200 with no active rules. */
  rules?: GhResponse;
  repoExtra?: Record<string, unknown>;
  alerts?: number;
  pvr?: GhResponse;
  files?: string[];
  profile?: Record<string, unknown>;
}

function stub(s: Scenario): { run: GhRunner; calls: string[][] } {
  const calls: string[][] = [];
  const run: GhRunner = async (args) => {
    calls.push(args);
    const path = args[3]!;
    const res = (status: number, body: unknown = null): GhResponse => ({ status, body });
    if (path === 'repos/o/r') return res(200, { default_branch: 'main', permissions: { admin: s.admin }, ...s.repoExtra });
    if (path === 'repos/o/r/branches/main/protection') return s.protection;
    if (path === 'repos/o/r/rules/branches/main') return s.rules ?? res(200, []);
    if (path === 'repos/o/r/vulnerability-alerts') return res(s.alerts ?? 204);
    if (path === 'repos/o/r/private-vulnerability-reporting') return s.pvr ?? res(200, { enabled: true });
    if (path === 'repos/o/r/community/profile') return res(200, { files: s.profile ?? { contributing: { url: 'x' }, code_of_conduct: null } });
    const m = /^repos\/o\/r\/contents\/(.*)$/.exec(path);
    if (m) return (s.files ?? []).includes(m[1]!) ? res(200, {}) : res(404, { message: 'Not Found' });
    return res(404);
  };
  return { run, calls };
}

const protectedBody: GhResponse = {
  status: 200,
  body: {
    required_status_checks: { contexts: ['build'] },
    required_pull_request_reviews: { required_approving_review_count: 0 },
    allow_force_pushes: { enabled: false },
    allow_deletions: { enabled: false },
  },
};

const byId = <T extends { id: string }>(cs: T[]): Record<string, T> => Object.fromEntries(cs.map((c) => [c.id, c]));

describe('governance controls', () => {
  test('resolves each control id, with required-reviews 0 observed as absent', async () => {
    const { run } = stub({
      admin: true,
      protection: protectedBody,
      repoExtra: { security_and_analysis: { secret_scanning: { status: 'enabled' }, secret_scanning_push_protection: { status: 'disabled' } } },
      files: ['.github/CODEOWNERS', '.github/dependabot.yml', 'SECURITY.md'],
    });
    const g = await probeRepo(run, 'o/r');
    expect(g.adminAccess).toBe(true);
    expect(g.controls.map((c) => c.id)).toEqual([...CONTROL_IDS]);
    const c = byId(g.controls);
    expect(c['branch-protection']!.outcome).toBe('present');
    expect(c['required-checks']).toMatchObject({ outcome: 'present', observed: 'build' });
    expect(c['required-reviews']).toMatchObject({ outcome: 'absent', observed: 'required_approving_review_count: 0' });
    expect(c['force-push-blocked']!.outcome).toBe('present');
    expect(c['secret-scanning']!.outcome).toBe('present');
    expect(c['push-protection']!.outcome).toBe('absent');
    expect(c['dependabot-alerts']!.outcome).toBe('present');
    expect(c['private-vuln-reporting']!.outcome).toBe('present');
    expect(c.codeowners!.outcome).toBe('present');
    expect(c['security-policy']!.outcome).toBe('present');
    expect(c.contributing!.outcome).toBe('present');
    expect(c['code-of-conduct']!.outcome).toBe('absent');
    expect(c['dependency-updates']!.outcome).toBe('present');
  });

  test('404 on branch protection is absent with admin access and unverifiable without', async () => {
    const withAdmin = await probeRepo(stub({ admin: true, protection: { status: 404, body: {} } }).run, 'o/r');
    expect(byId(withAdmin.controls)['branch-protection']!.outcome).toBe('absent');
    const without = await probeRepo(stub({ admin: false, protection: { status: 404, body: {} } }).run, 'o/r');
    expect(without.adminAccess).toBe(false);
    expect(byId(without.controls)['branch-protection']!.outcome).toBe('unverifiable');
    expect(byId(without.controls)['required-reviews']!.outcome).toBe('unverifiable');
  });

  test('403 on private-vulnerability-reporting is unverifiable', async () => {
    const g = await probeRepo(stub({ admin: false, protection: protectedBody, pvr: { status: 403, body: {} } }).run, 'o/r');
    expect(byId(g.controls)['private-vuln-reporting']!.outcome).toBe('unverifiable');
    expect(byId(g.controls)['secret-scanning']!.outcome).toBe('unverifiable');
  });

  test('hangar-run is always unverifiable', async () => {
    for (const admin of [true, false]) {
      const g = await probeRepo(stub({ admin, protection: protectedBody }).run, 'o/r');
      expect(byId(g.controls)['hangar-run']!.outcome).toBe('unverifiable');
    }
  });

  test('every call is a GET and never POST, PUT, PATCH or DELETE', async () => {
    const { run, calls } = stub({ admin: true, protection: protectedBody });
    await probeRepo(run, 'o/r');
    expect(calls.length).toBeGreaterThan(8);
    for (const argv of calls) {
      const i = argv.indexOf('-X');
      expect(i).toBeGreaterThanOrEqual(0);
      expect(argv[i + 1]).toBe('GET');
      for (const verb of ['POST', 'PUT', 'PATCH', 'DELETE']) expect(argv).not.toContain(verb);
    }
  });
});

const ruleset = (type: string, parameters?: Record<string, unknown>) => ({
  type,
  ...(parameters ? { parameters } : {}),
  ruleset_source_type: 'Repository',
  ruleset_source: 'o/r',
  ruleset_id: 7,
});
const fullRuleset: GhResponse = {
  status: 200,
  body: [
    ruleset('deletion'),
    ruleset('non_fast_forward'),
    ruleset('pull_request', { required_approving_review_count: 1, dismiss_stale_reviews_on_push: true }),
    ruleset('required_status_checks', { required_status_checks: [{ context: 'build' }, { context: 'lint', integration_id: 15368 }], strict_required_status_checks_policy: false }),
  ],
};
const PROT = 'repos/o/r/branches/main/protection';
const RULES = 'repos/o/r/rules/branches/main';
const FAMILY = ['branch-protection', 'required-checks', 'required-reviews', 'force-push-blocked'] as const;

describe('governance controls: rulesets', () => {
  test('protection provided only by rulesets is present, not absent', async () => {
    const g = await probeRepo(stub({ admin: true, protection: { status: 404, body: {} }, rules: fullRuleset }).run, 'o/r');
    const c = byId(g.controls);
    for (const id of FAMILY) {
      expect(c[id]!.outcome).toBe('present');
      expect(c[id]!.probe).toBe(`${PROT} | ${RULES}`);
    }
    expect(c['branch-protection']!.observed).toBe('HTTP 404 (not configured); rulesets: deletion, non_fast_forward, pull_request, required_status_checks');
    expect(c['required-checks']!.observed).toBe('HTTP 404 (not configured); rulesets: build, lint');
    expect(c['required-reviews']!.observed).toBe('HTTP 404 (not configured); rulesets: required_approving_review_count: 1');
  });

  test('rulesets also count without admin access, where classic protection is unreadable', async () => {
    const g = await probeRepo(stub({ admin: false, protection: { status: 404, body: {} }, rules: fullRuleset }).run, 'o/r');
    for (const id of FAMILY) expect(byId(g.controls)[id]!.outcome).toBe('present');
  });

  test('a ruleset missing a control leaves it absent with admin access and unverifiable without', async () => {
    const rules: GhResponse = { status: 200, body: [ruleset('deletion'), ruleset('pull_request', { required_approving_review_count: 0 })] };
    const admin = byId((await probeRepo(stub({ admin: true, protection: { status: 404, body: {} }, rules }).run, 'o/r')).controls);
    expect(admin['branch-protection']!.outcome).toBe('present');
    expect(admin['required-checks']).toMatchObject({ outcome: 'absent', observed: 'HTTP 404 (not configured); rulesets: none required' });
    expect(admin['required-reviews']).toMatchObject({ outcome: 'absent', observed: 'HTTP 404 (not configured); rulesets: required_approving_review_count: 0' });
    expect(admin['force-push-blocked']).toMatchObject({ outcome: 'absent', observed: 'HTTP 404 (not configured); rulesets: blocks force-push: false, blocks deletion: true' });
    // Without admin the classic protection may exist unseen: only what rulesets show is decided.
    const noAdmin = byId((await probeRepo(stub({ admin: false, protection: { status: 404, body: {} }, rules }).run, 'o/r')).controls);
    expect(noAdmin['branch-protection']!.outcome).toBe('present');
    expect(noAdmin['required-checks']!.outcome).toBe('unverifiable');
    expect(noAdmin['required-reviews']!.outcome).toBe('unverifiable');
    expect(noAdmin['force-push-blocked']!.outcome).toBe('unverifiable');
  });

  test('classic protection and rulesets combine per control', async () => {
    // Classic blocks force-push but allows deletion and needs no review; the ruleset adds the rest.
    const protection: GhResponse = {
      status: 200,
      body: { required_status_checks: { contexts: ['build'] }, required_pull_request_reviews: { required_approving_review_count: 0 }, allow_force_pushes: { enabled: false }, allow_deletions: { enabled: true } },
    };
    const rules: GhResponse = { status: 200, body: [ruleset('deletion'), ruleset('pull_request', { required_approving_review_count: 2 })] };
    const c = byId((await probeRepo(stub({ admin: true, protection, rules }).run, 'o/r')).controls);
    expect(c['required-checks']).toMatchObject({ outcome: 'present', observed: 'build; rulesets: none required' });
    expect(c['required-reviews']).toMatchObject({ outcome: 'present', observed: 'required_approving_review_count: 0; rulesets: required_approving_review_count: 2' });
    expect(c['force-push-blocked']).toMatchObject({ outcome: 'present', observed: 'allow_force_pushes: false, allow_deletions: true; rulesets: blocks force-push: false, blocks deletion: true' });
  });

  test('unreadable rulesets never turn a missing control into absent', async () => {
    const rules: GhResponse = { status: 403, body: { message: 'Forbidden' } };
    const none = byId((await probeRepo(stub({ admin: true, protection: { status: 404, body: {} }, rules }).run, 'o/r')).controls);
    for (const id of FAMILY) {
      expect(none[id]!.outcome).toBe('unverifiable');
      expect(none[id]!.observed).toBe('HTTP 404 (not configured); rulesets: HTTP 403');
      expect(none[id]!.probe).toBe(`${PROT} | ${RULES}`);
    }
    // What classic protection proves present stays present; what it lacks is now undecided.
    const classic = byId((await probeRepo(stub({ admin: true, protection: protectedBody, rules }).run, 'o/r')).controls);
    expect(classic['branch-protection']!.outcome).toBe('present');
    expect(classic['required-checks']!.outcome).toBe('present');
    expect(classic['force-push-blocked']!.outcome).toBe('present');
    expect(classic['required-reviews']).toMatchObject({ outcome: 'unverifiable', observed: 'required_approving_review_count: 0; rulesets: HTTP 403' });
  });

  test('no active rules leaves the classic-only output byte-identical', async () => {
    for (const [admin, protection] of [[true, protectedBody], [true, { status: 404, body: {} }], [false, { status: 404, body: {} }]] as const) {
      const g = byId((await probeRepo(stub({ admin, protection, rules: { status: 200, body: [] } }).run, 'o/r')).controls);
      for (const id of FAMILY) expect(g[id]!.probe).toBe(PROT);
    }
    const c = byId((await probeRepo(stub({ admin: true, protection: protectedBody }).run, 'o/r')).controls);
    expect(c['branch-protection']).toMatchObject({ outcome: 'present', observed: 'protected: main' });
    expect(c['required-checks']).toMatchObject({ outcome: 'present', observed: 'build' });
    expect(c['force-push-blocked']).toMatchObject({ outcome: 'present', observed: 'allow_force_pushes: false, allow_deletions: false' });
    const absent = byId((await probeRepo(stub({ admin: true, protection: { status: 404, body: {} } }).run, 'o/r')).controls);
    for (const id of FAMILY) expect(absent[id]).toMatchObject({ outcome: 'absent', observed: 'HTTP 404 (not configured)' });
  });

  test('the rulesets probe is a GET', async () => {
    const { run, calls } = stub({ admin: true, protection: protectedBody, rules: fullRuleset });
    await probeRepo(run, 'o/r');
    expect(calls).toContainEqual(['api', '-X', 'GET', RULES, '--include']);
  });
});

describe('governance cli', () => {
  test('an unauthenticated gh exits 1 and writes nothing', async () => {
    const writes: string[] = [];
    const { run } = stub({ admin: true, protection: protectedBody });
    const res = await governanceCheck(['o/r'], '/tmp/never.json', { run, authed: async () => false, now: () => 'now', write: (p) => writes.push(p) });
    expect(res.code).toBe(1);
    expect(res.message).toContain('not authenticated');
    expect(writes).toEqual([]);
  });

  test('a probe failure writes nothing', async () => {
    const writes: string[] = [];
    const run: GhRunner = async () => ({ status: 500, body: {} });
    const res = await governanceCheck(['o/r'], 'x', { run, authed: async () => true, now: () => 'now', write: (p) => writes.push(p) });
    expect(res.code).toBe(1);
    expect(writes).toEqual([]);
  });

  test('writes a document with fixed key order', async () => {
    let written = '';
    const { run } = stub({ admin: true, protection: protectedBody });
    const res = await governanceCheck(['o/r'], 'out.json', { run, authed: async () => true, now: () => '2026-12-14T00:00:00Z', write: (_p, c) => { written = c; } });
    expect(res.code).toBe(0);
    const doc = JSON.parse(written) as Record<string, unknown>;
    expect(Object.keys(doc)).toEqual(['schemaVersion', 'checkedAt', 'checker', 'repos']);
    expect(Object.keys((doc.repos as Record<string, unknown>[])[0]!)).toEqual(['repo', 'adminAccess', 'controls']);
  });

  test('parseInclude reads the status line and JSON body', () => {
    expect(parseInclude('HTTP/2.0 200 OK\nContent-Type: x\n\n{"a":1}')).toEqual({ status: 200, body: { a: 1 } });
    expect(parseInclude('HTTP/2.0 204 No Content\nX: y\n\n')).toEqual({ status: 204, body: null });
  });
});

describe('supply-chain controls (spec 013)', () => {
  const SHA = 'c'.repeat(40);
  const b64 = (s: string) => Buffer.from(s).toString('base64');
  /** Wraps the base stub with the workflow directory and the token-permission endpoint. */
  function supply(o: { dir?: GhResponse; files?: Record<string, GhResponse>; perms?: GhResponse }): GhRunner {
    const { run: base } = stub({ admin: true, protection: protectedBody });
    return async (args) => {
      const path = args[3]!;
      expect(args.slice(0, 3)).toEqual(['api', '-X', 'GET']);
      if (path === 'repos/o/r/contents/.github/workflows') return o.dir ?? { status: 404, body: null };
      const f = /^repos\/o\/r\/contents\/(\.github\/workflows\/.*)$/.exec(path);
      if (f) return o.files?.[f[1]!] ?? { status: 404, body: null };
      if (path === 'repos/o/r/actions/permissions/workflow') return o.perms ?? { status: 403, body: null };
      return base(args);
    };
  }
  const dir: GhResponse = {
    status: 200,
    body: [
      { type: 'file', path: '.github/workflows/a.yml' },
      { type: 'file', path: '.github/workflows/b.yaml' },
      { type: 'file', path: '.github/workflows/README.md' },
    ],
  };
  const file = (text: string): GhResponse => ({ status: 200, body: { content: b64(text) } });

  test('actions-pinned is present when every uses: is a SHA, local or digest-pinned', async () => {
    const run = supply({
      dir,
      files: {
        '.github/workflows/a.yml': file(`jobs:\n  x:\n    steps:\n      - uses: actions/checkout@${SHA} # v7\n      - uses: ./.github/actions/local\n`),
        '.github/workflows/b.yaml': file(`jobs:\n  y:\n    steps:\n      - uses: docker://alpine@sha256:${'d'.repeat(64)}\n`),
      },
    });
    const c = byId((await probeRepo(run, 'o/r')).controls)['actions-pinned']!;
    expect(c.outcome).toBe('present');
    expect(c.observed).toBe('2 workflow(s), every uses: pinned');
  });

  test('actions-pinned is absent and names each unpinned action', async () => {
    const run = supply({
      dir,
      files: {
        '.github/workflows/a.yml': file('steps:\n  - uses: actions/checkout@v7\n  - uses: actions/checkout@v7\n'),
        '.github/workflows/b.yaml': file(`steps:\n  - uses: docker/login-action@${SHA}\n  - uses: oras-project/setup-oras@v2\n`),
      },
    });
    const c = byId((await probeRepo(run, 'o/r')).controls)['actions-pinned']!;
    expect(c.outcome).toBe('absent');
    expect(c.observed).toBe('unpinned: a.yml: actions/checkout@v7, b.yaml: oras-project/setup-oras@v2');
  });

  test('actions-pinned is unverifiable on an HTTP error', async () => {
    expect(byId((await probeRepo(supply({ dir: { status: 403, body: null } }), 'o/r')).controls)['actions-pinned']!.outcome).toBe('unverifiable');
    const partial = supply({ dir, files: { '.github/workflows/a.yml': file('x: 1\n') } });
    const c = byId((await probeRepo(partial, 'o/r')).controls)['actions-pinned']!;
    expect(c.outcome).toBe('unverifiable');
    expect(c.observed).toBe('.github/workflows/b.yaml: HTTP 404');
  });

  test('default-token-read-only: read → present, write → absent, 403 → unverifiable', async () => {
    const outcome = async (perms: GhResponse) => byId((await probeRepo(supply({ perms }), 'o/r')).controls)['default-token-read-only']!;
    expect((await outcome({ status: 200, body: { default_workflow_permissions: 'read' } })).outcome).toBe('present');
    const w = await outcome({ status: 200, body: { default_workflow_permissions: 'write' } });
    expect(w.outcome).toBe('absent');
    expect(w.observed).toBe('default_workflow_permissions: write');
    const f = await outcome({ status: 403, body: null });
    expect(f.outcome).toBe('unverifiable');
    expect(f.observed).toBe('HTTP 403 (needs admin access)');
  });
});

describe('community and organization controls (spec 018)', () => {
  /** Wraps the base stub with the issue-template directory, the PR template and the org endpoint. */
  function community(o: { dir?: GhResponse; pr?: number; org?: GhResponse; ownerType?: string; support?: string[] }): { run: GhRunner; calls: string[][] } {
    const calls: string[][] = [];
    const { run: base } = stub({
      admin: true,
      protection: protectedBody,
      repoExtra: o.ownerType ? { owner: { type: o.ownerType } } : {},
      files: o.support ?? [],
    });
    const run: GhRunner = async (args) => {
      calls.push(args);
      const path = args[3]!;
      if (path === 'repos/o/r/contents/.github/ISSUE_TEMPLATE') return o.dir ?? { status: 404, body: null };
      if (path === 'repos/o/r/contents/.github/PULL_REQUEST_TEMPLATE.md') return { status: o.pr ?? 404, body: {} };
      if (path === 'orgs/o') return o.org ?? { status: 403, body: null };
      return base(args);
    };
    return { run, calls };
  }
  const tplDir = (names: string[]): GhResponse => ({ status: 200, body: names.map((name) => ({ type: 'file', name, path: `.github/ISSUE_TEMPLATE/${name}` })) });

  test('control order puts the new controls before hangar-run', () => {
    expect(CONTROL_IDS.slice(-4)).toEqual(['issue-templates', 'org-2fa', 'support-policy', 'hangar-run']);
  });

  test('issue-templates: templates present, config-only absent, missing dir absent, error unverifiable', async () => {
    const present = byId((await probeRepo(community({ dir: tplDir(['bug_report.yml', 'config.yml', 'feature_request.yml']), pr: 200 }).run, 'o/r')).controls);
    expect(present['issue-templates']).toMatchObject({ outcome: 'present', observed: 'bug_report.yml, feature_request.yml; pull-request template: .github/PULL_REQUEST_TEMPLATE.md' });
    const configOnly = byId((await probeRepo(community({ dir: tplDir(['config.yml']) }).run, 'o/r')).controls);
    expect(configOnly['issue-templates']!.outcome).toBe('absent');
    const missing = byId((await probeRepo(community({}).run, 'o/r')).controls);
    expect(missing['issue-templates']).toMatchObject({ outcome: 'absent', observed: 'no .github/ISSUE_TEMPLATE directory; no pull-request template' });
    const err = byId((await probeRepo(community({ dir: { status: 500, body: null } }).run, 'o/r')).controls);
    expect(err['issue-templates']!.outcome).toBe('unverifiable');
  });

  test('org-2fa: true present, false absent, hidden field or 403 unverifiable, user owner unverifiable', async () => {
    const on = byId((await probeRepo(community({ org: { status: 200, body: { login: 'o', two_factor_requirement_enabled: true } } }).run, 'o/r')).controls);
    expect(on['org-2fa']!.outcome).toBe('present');
    const off = byId((await probeRepo(community({ org: { status: 200, body: { two_factor_requirement_enabled: false } } }).run, 'o/r')).controls);
    expect(off['org-2fa']!.outcome).toBe('absent');
    const hidden = byId((await probeRepo(community({ org: { status: 200, body: { login: 'o' } } }).run, 'o/r')).controls);
    expect(hidden['org-2fa']!.outcome).toBe('unverifiable');
    expect(hidden['org-2fa']!.note).toContain('Require two-factor authentication');
    const forbidden = byId((await probeRepo(community({}).run, 'o/r')).controls);
    expect(forbidden['org-2fa']).toMatchObject({ outcome: 'unverifiable', observed: 'HTTP 403 (needs organization owner access)' });
    const { run, calls } = community({ ownerType: 'User', org: { status: 200, body: { two_factor_requirement_enabled: true } } });
    const user = byId((await probeRepo(run, 'o/r')).controls);
    expect(user['org-2fa']!.outcome).toBe('unverifiable');
    expect(calls.some((a) => a[3] === 'orgs/o')).toBe(false);
  });

  test('support-policy: any recognised location present, none absent', async () => {
    const found = byId((await probeRepo(community({ support: ['.github/SUPPORT.md'] }).run, 'o/r')).controls);
    expect(found['support-policy']).toMatchObject({ outcome: 'present', observed: '.github/SUPPORT.md' });
    const none = byId((await probeRepo(community({}).run, 'o/r')).controls);
    expect(none['support-policy']).toMatchObject({ outcome: 'absent', observed: 'no SUPPORT.md' });
  });

  test('the new probes are GETs', async () => {
    const { run, calls } = community({ dir: tplDir(['bug_report.yml']), org: { status: 200, body: {} } });
    await probeRepo(run, 'o/r');
    const newPaths = calls.filter((a) => /ISSUE_TEMPLATE|PULL_REQUEST_TEMPLATE|^orgs\/|SUPPORT\.md/.test(a[3]!));
    expect(newPaths.length).toBeGreaterThanOrEqual(5);
    for (const a of newPaths) expect(a.slice(0, 3)).toEqual(['api', '-X', 'GET']);
  });
});
