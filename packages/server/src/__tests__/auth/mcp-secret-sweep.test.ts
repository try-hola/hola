/**
 * Secret sweep (spec 002 slice 04, FR-029/FR-030/SC-005): plant synthetic secrets,
 * drive every access operation, and assert none appears anywhere except the one
 * owner-only file meant to hold it. "A backup copy of hola-data" is every file the
 * service wrote, read back as text.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';

import { RealMcpUpstreamCredentials } from '../../services/core/mcp/upstream-credentials';
import { started, USER_A, grantAll, type Harness } from '../mcp/access-harness';
import { tokenSecret } from '../mcp/token-parts';

const INTROSPECTION = 'synthetic-introspection-secret'; // FakeProvisioner's client secret
const UPSTREAM = 'synthetic-upstream-credential-7777';

let logs: string[] = [];
const realLog = console.log;
const realWarn = console.warn;
const realErr = console.error;
beforeEach(() => {
  logs = [];
  const sink = (...a: unknown[]) => void logs.push(a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' '));
  console.log = sink;
  console.warn = sink;
  console.error = sink;
});
afterEach(() => {
  console.log = realLog;
  console.warn = realWarn;
  console.error = realErr;
});

const everywhere = (h: Harness, extra: unknown[]): Map<string, string> => {
  const out = new Map<string, string>();
  for (const [p, f] of h.files.files) out.set(`file:${p}`, f.content);
  out.set('logs', logs.join('\n'));
  extra.forEach((e, i) => out.set(`value:${i}`, JSON.stringify(e)));
  return out;
};

describe('secret sweep', () => {
  test('a Hola token secret is held nowhere (only its verifier), an introspection secret only in introspection.secret, an upstream credential only in its 0440 file', async () => {
    const h = await started();
    const creds = new RealMcpUpstreamCredentials(h.files, h.paths);
    await h.svc.createProfile({ id: 'dev', name: 'Dev' }, 'admin');
    await h.svc.setGrants('dev', [grantAll]);
    const t = await h.svc.createToken({ name: 'ci', profile: 'dev' }, 'admin');
    const secret = tokenSecret(t.token);
    const rotated = await h.svc.rotateToken(t.id, 'admin');
    const rotatedSecret = tokenSecret(rotated.token);
    await h.svc.revokeToken(rotated.id, 'admin');
    await h.svc.bind(USER_A, 'dev', 'admin');
    await h.svc.ensureOAuth();
    await creds.prepare('abcdefghij', UPSTREAM);
    await h.svc.unbind(USER_A, 'admin');

    const surfaces = [await h.svc.listProfiles(), await h.svc.listTokens(), await h.svc.listBindings(), await h.svc.renderProfiles(), h.writer.current(), h.audits, h.svc.status(), await h.svc.healthCheck()];
    const all = everywhere(h, surfaces);

    for (const [where, text] of all) {
      expect(text, `${where} holds a token secret`).not.toContain(secret);
      expect(text, `${where} holds a rotated token secret`).not.toContain(rotatedSecret);
      expect(text, `${where} holds a full token`).not.toContain(t.token);
      if (where !== `file:${h.paths.adapterIntrospectionSecret}`) expect(text, `${where} holds the introspection secret`).not.toContain(INTROSPECTION);
      if (where !== `file:${h.paths.secretsDir}/abcdefghij.token`) expect(text, `${where} holds the upstream credential`).not.toContain(UPSTREAM);
    }
    expect(h.files.files.get(h.paths.adapterIntrospectionSecret)).toMatchObject({ mode: 0o440, gid: 64991 });
    expect(h.files.files.get(`${h.paths.secretsDir}/abcdefghij.token`)).toMatchObject({ mode: 0o440, gid: 64990 });
    expect(h.files.files.get(h.paths.access)!.mode).toBe(0o600);
  });

  test('failures do not echo secrets either: a failed provisioner, a failed write and a refused value', async () => {
    const h = await started();
    const creds = new RealMcpUpstreamCredentials(h.files, h.paths);
    h.prov.ensureMcpResource = async () => {
      throw new Error('authentik 500');
    };
    await h.svc.ensureOAuth();
    await creds.prepare('abcdefghij', UPSTREAM);
    h.files.failWrites = () => true;
    let message = '';
    try {
      await creds.prepare('abcdefghij', `${UPSTREAM}-next`);
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).not.toContain(UPSTREAM);
    expect(logs.join('\n')).not.toContain(UPSTREAM);
  });
});
