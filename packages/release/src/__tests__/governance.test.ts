import { describe, expect, test } from 'bun:test';

import { governanceCheck } from '../governance/cli';
import { CONTROL_IDS, parseInclude, probeRepo } from '../governance/controls';
import type { GhResponse, GhRunner } from '../governance/controls';

interface Scenario {
  admin: boolean;
  protection: GhResponse;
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
