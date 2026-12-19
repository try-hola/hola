/**
 * `hola mcp profile|token|binding` (spec 002, slice 05): profiles and exact tools, the one-time token
 * output in its three modes, and bindings.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

import { runMcp } from '../commands/mcp';
import { apiError, capture, makeWorld, PROFILE, TOKEN, TOKEN_CREATED, TOKEN_META } from './mcp-world';

let dir: string;
beforeEach(() => {
  process.exitCode = 0;
  dir = mkdtempSync(join(tmpdir(), 'hola-mcp-cli-'));
});
afterEach(() => {
  vi.restoreAllMocks();
  process.exitCode = 0;
  rmSync(dir, { recursive: true, force: true });
});

const NOW = new Date('2026-12-19T12:00:00.000Z');
const grantCall = (w: ReturnType<typeof makeWorld>) => w.calls.find((c) => c.fn === 'profiles.setGrants');

describe('profile list / create / rename / delete', () => {
  it('list shows id, name, grants, tokens and bindings; --json is the array alone', async () => {
    const w = makeWorld();
    const c = capture();
    await runMcp(['profile', 'list'], {}, c.injected(w));
    expect(c.stdout()).toContain('dev');
    expect(c.stdout()).toContain('Developers');
    vi.restoreAllMocks();
    const c2 = capture();
    await runMcp(['profile', 'list'], { json: true }, c2.injected(makeWorld()));
    expect(c2.out).toHaveLength(1);
    expect(JSON.parse(c2.out[0]!)).toHaveLength(1);
  });

  it('create sends { id, name }; --name is required', async () => {
    const w = makeWorld();
    const c = capture();
    await runMcp(['profile', 'create', 'ops'], { name: 'Operations' }, c.injected(w));
    expect(w.calls).toEqual([{ fn: 'profiles.create', args: [{ id: 'ops', name: 'Operations' }] }]);
    const w2 = makeWorld();
    await runMcp(['profile', 'create', 'ops'], {}, capture().injected(w2));
    expect(w2.calls).toEqual([]);
    expect(process.exitCode).toBe(1);
  });

  it('rename sends the new name', async () => {
    const w = makeWorld();
    await runMcp(['profile', 'rename', 'dev'], { name: 'Devs' }, capture().injected(w));
    expect(w.calls).toEqual([{ fn: 'profiles.rename', args: ['dev', 'Devs'] }]);
  });

  it('delete without a terminal and without --yes → CONFIRMATION_REQUIRED, no request; --yes proceeds and says what goes with it', async () => {
    const w = makeWorld();
    const c = capture();
    await runMcp(['profile', 'delete', 'dev'], { json: true }, c.injected(w));
    expect(w.calls).toEqual([]);
    expect(JSON.parse(c.err[0]!).error.code).toBe('CONFIRMATION_REQUIRED');
    expect(process.exitCode).toBe(1);
    process.exitCode = 0;
    const c2 = capture();
    await runMcp(['profile', 'delete', 'dev'], { yes: true }, c2.injected(w));
    expect(w.calls).toEqual([{ fn: 'profiles.remove', args: ['dev'] }]);
    expect(c2.stdout()).toMatch(/tokens.*revoked/i);
    expect(c2.stdout()).toMatch(/bindings/i);
  });

  it('the confirmation question on a terminal says tokens are revoked and bindings dropped', async () => {
    const w = makeWorld();
    const prompter = { prompt: vi.fn(async (q: { message: string }) => (q ? 'false' : 'false')) };
    await runMcp(['profile', 'delete', 'dev'], {}, capture().injected(w, { isTTY: true, prompter: prompter as never }));
    expect(prompter.prompt.mock.calls[0]![0].message).toMatch(/token/i);
    expect(prompter.prompt.mock.calls[0]![0].message).toMatch(/binding/i);
    expect(w.calls).toEqual([]);
  });
});

describe('profile grant', () => {
  it('--tools sends the exact list, replacing only that target, and prints the result', async () => {
    const w = makeWorld();
    const c = capture();
    await runMcp(['profile', 'grant', 'dev', 'gitea-ab12cd34/api'], { tools: 'read,write' }, c.injected(w, { now: () => NOW }));
    expect(w.names()).toEqual(['profiles.list', 'targets', 'profiles.setGrants']);
    expect(grantCall(w)!.args).toEqual([
      'dev',
      [{ deploymentId: 'gitea-ab12cd34', endpointId: 'api', targetId: 'abcdefghij', tools: { kind: 'tools', names: ['read', 'write'] } }],
    ]);
    expect(process.exitCode).toBe(0);
  });

  it('keeps the other current grants of the profile', async () => {
    const other = { deploymentId: 'wiki-1', endpointId: 'mcp', targetId: 'klmnopqrst', tools: { kind: 'tools', names: ['a'] }, state: 'current' };
    const w = makeWorld({ mcp: { ...makeWorld().raw.mcp, profiles: { ...makeWorld().raw.mcp.profiles, list: vi.fn(async () => [{ ...PROFILE, grants: [...PROFILE.grants, other] }]), setGrants: vi.fn(async (id, grants) => ({ ...PROFILE, id, grants })) } } });
    await runMcp(['profile', 'grant', 'dev', 'gitea-ab12cd34/api'], { tools: 'x' }, capture().injected(w));
    const calls = (w.raw.mcp.profiles.setGrants as unknown as { mock: { calls: unknown[][] } }).mock.calls;
    expect((calls[0]![1] as Array<{ deploymentId: string; tools: unknown }>).map((g) => [g.deploymentId, g.tools])).toEqual([
      ['wiki-1', { kind: 'tools', names: ['a'] }],
      ['gitea-ab12cd34', { kind: 'tools', names: ['x'] }],
    ]);
  });

  it('a stale grant is dropped from the write with a note on stderr, never silently', async () => {
    const w = makeWorld();
    const c = capture();
    await runMcp(['profile', 'grant', 'dev', 'gitea-ab12cd34/api'], { tools: 'read' }, c.injected(w));
    const sent = grantCall(w)!.args[1] as Array<{ deploymentId: string }>;
    expect(sent.map((g) => g.deploymentId)).toEqual(['gitea-ab12cd34']);
    expect(c.stderr()).toContain('old-dep/gone');
    expect(c.stderr()).toMatch(/stale/i);
  });

  it('neither --tools nor --all-tools → USAGE, no request at all', async () => {
    const w = makeWorld();
    const c = capture();
    await runMcp(['profile', 'grant', 'dev', 'gitea-ab12cd34/api'], { json: true }, c.injected(w));
    expect(w.calls).toEqual([]);
    expect(JSON.parse(c.out[0]!).error.code).toBe('USAGE');
    expect(process.exitCode).toBe(1);
  });

  it('both --tools and --all-tools → USAGE', async () => {
    const w = makeWorld();
    await runMcp(['profile', 'grant', 'dev', 'gitea-ab12cd34/api'], { tools: 'a', allTools: true, acceptAllToolsRisk: true }, capture().injected(w));
    expect(w.calls).toEqual([]);
    expect(process.exitCode).toBe(1);
  });

  it('--all-tools without --accept-all-tools-risk → exit 1, no request', async () => {
    const w = makeWorld();
    const c = capture();
    await runMcp(['profile', 'grant', 'dev', 'gitea-ab12cd34/api'], { allTools: true, json: true }, c.injected(w));
    expect(w.calls).toEqual([]);
    expect(JSON.parse(c.out[0]!).error.code).toBe('MCP_ALL_TOOLS_UNACKNOWLEDGED');
    expect(process.exitCode).toBe(1);
  });

  it('--yes never satisfies a widening flag, on a terminal or off one', async () => {
    for (const isTTY of [false, true]) {
      const w = makeWorld();
      await runMcp(['profile', 'grant', 'dev', 'gitea-ab12cd34/api'], { allTools: true, yes: true }, capture().injected(w, { isTTY }));
      expect(w.calls).toEqual([]);
      expect(process.exitCode).toBe(1);
      vi.restoreAllMocks();
      process.exitCode = 0;
    }
  });

  it('--all-tools with the risk flag sends the acknowledgement time and prints the risk notice on stderr', async () => {
    const w = makeWorld();
    const c = capture();
    await runMcp(['profile', 'grant', 'dev', 'gitea-ab12cd34/api'], { allTools: true, acceptAllToolsRisk: true }, c.injected(w, { now: () => NOW }));
    const sent = grantCall(w)!.args[1] as Array<{ tools: unknown }>;
    expect(sent[0]!.tools).toEqual({ kind: 'all', acknowledgedAt: NOW.toISOString() });
    expect(c.stderr()).toMatch(/all tools/i);
    expect(c.stderr()).toMatch(/review/i);
  });

  it('tool names are checked against the grammar before anything is sent', async () => {
    for (const tools of ['ok,bad name', 'a;b', '', ',', `x${'y'.repeat(128)}`]) {
      const w = makeWorld();
      const c = capture();
      await runMcp(['profile', 'grant', 'dev', 'gitea-ab12cd34/api'], { tools, json: true }, c.injected(w));
      expect(w.calls, tools).toEqual([]);
      expect(process.exitCode).toBe(1);
      vi.restoreAllMocks();
      process.exitCode = 0;
    }
  });

  it('duplicate tool names are USAGE', async () => {
    const w = makeWorld();
    await runMcp(['profile', 'grant', 'dev', 'gitea-ab12cd34/api'], { tools: 'a,a' }, capture().injected(w));
    expect(w.calls).toEqual([]);
    expect(process.exitCode).toBe(1);
  });

  it('a target that is not a deployment/endpoint pair is USAGE', async () => {
    const w = makeWorld();
    await runMcp(['profile', 'grant', 'dev', 'gitea-ab12cd34'], { tools: 'a' }, capture().injected(w));
    expect(w.calls).toEqual([]);
    expect(process.exitCode).toBe(1);
  });

  it('an endpoint with no target id (not consented) is refused naming the step', async () => {
    const w = makeWorld();
    const c = capture();
    await runMcp(['profile', 'grant', 'dev', 'gitea-ab12cd34/admin'], { tools: 'a' }, c.injected(w));
    expect(w.calls.find((x) => x.fn === 'profiles.setGrants')).toBeUndefined();
    expect(c.stderr()).toContain('hola mcp target enable');
    expect(process.exitCode).toBe(1);
  });

  it('an unknown profile is MCP_PROFILE_NOT_FOUND', async () => {
    const w = makeWorld();
    const c = capture();
    await runMcp(['profile', 'grant', 'nope', 'gitea-ab12cd34/api'], { tools: 'a' }, c.injected(w));
    expect(c.stderr()).toContain('MCP_PROFILE_NOT_FOUND');
    expect(process.exitCode).toBe(1);
  });
});

describe('profile revoke', () => {
  it('removes that one grant and keeps the rest, with no confirmation (narrowing)', async () => {
    const other = { deploymentId: 'wiki-1', endpointId: 'mcp', targetId: 'klmnopqrst', tools: { kind: 'tools', names: ['a'] }, state: 'current' };
    const w = makeWorld({ mcp: { ...makeWorld().raw.mcp, profiles: { ...makeWorld().raw.mcp.profiles, list: vi.fn(async () => [{ ...PROFILE, grants: [...PROFILE.grants, other] }]), setGrants: vi.fn(async (id, grants) => ({ ...PROFILE, id, grants })) } } });
    await runMcp(['profile', 'revoke', 'dev', 'gitea-ab12cd34/api'], {}, capture().injected(w));
    const sdk = w.raw.mcp.profiles.setGrants as unknown as { mock: { calls: unknown[][] } };
    expect(sdk.mock.calls[0]![1]).toEqual([{ deploymentId: 'wiki-1', endpointId: 'mcp', targetId: 'klmnopqrst', tools: { kind: 'tools', names: ['a'] } }]);
    expect(process.exitCode).toBe(0);
  });

  it('a grant the profile does not hold is an error, nothing is written', async () => {
    const w = makeWorld();
    const c = capture();
    await runMcp(['profile', 'revoke', 'dev', 'gitea-ab12cd34/admin'], {}, c.injected(w));
    expect(w.calls.find((x) => x.fn === 'profiles.setGrants')).toBeUndefined();
    expect(c.stderr()).toContain('MCP_GRANT_NOT_FOUND');
    expect(process.exitCode).toBe(1);
  });
});

describe('token create / rotate: the one-time output', () => {
  const create = ['token', 'create', 'laptop'];

  it('text, no file: the token alone on stdout, the rest on stderr, and "shown once"', async () => {
    const w = makeWorld();
    const c = capture();
    await runMcp(create, { profile: 'dev' }, c.injected(w));
    expect(w.calls).toEqual([{ fn: 'tokens.create', args: [{ name: 'laptop', profile: 'dev' }] }]);
    expect(c.token).toEqual([`${TOKEN}\n`]);
    expect(c.out).toEqual([]);
    expect(c.stderr()).toContain('laptop');
    expect(c.stderr()).toContain('dev');
    expect(c.stderr()).toContain(TOKEN_META.id);
    expect(c.stderr()).toContain(TOKEN_META.expiresAt);
    expect(c.stderr()).toMatch(/shown once/i);
    expect(c.stderr()).not.toContain(TOKEN);
  });

  it('--json, no file: one document, McpTokenCreated with the token, nothing on stderr', async () => {
    const w = makeWorld();
    const c = capture();
    await runMcp(create, { profile: 'dev', json: true }, c.injected(w));
    expect(c.token).toHaveLength(1);
    expect(JSON.parse(c.token[0]!)).toEqual(TOKEN_CREATED);
    expect(c.out).toEqual([]);
    expect(c.err).toEqual([]);
  });

  it('--token-file: the file holds the token (0600), stdout the metadata without it, stderr the path', async () => {
    const path = join(dir, 'tok');
    const w = makeWorld();
    const c = capture();
    await runMcp(create, { profile: 'dev', tokenFile: path }, c.injected(w));
    expect(readFileSync(path, 'utf8')).toBe(`${TOKEN}\n`);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(c.token).toEqual([]);
    expect(c.stdout()).toContain('laptop');
    expect(c.stdout()).not.toContain(TOKEN);
    expect(c.stderr()).toContain(path);
    expect(c.stderr()).not.toContain(TOKEN);
  });

  it('--token-file with --json: the metadata document without a token', async () => {
    const path = join(dir, 'tok');
    const c = capture();
    await runMcp(create, { profile: 'dev', tokenFile: path, json: true }, c.injected(makeWorld()));
    expect(c.out).toHaveLength(1);
    expect(JSON.parse(c.out[0]!)).toEqual(TOKEN_META);
    expect(c.stdout()).not.toContain(TOKEN);
  });

  it('an existing path → TOKEN_FILE_EXISTS, exit 1, no request, the file untouched', async () => {
    const path = join(dir, 'tok');
    writeFileSync(path, 'keep');
    const w = makeWorld();
    const c = capture();
    await runMcp(create, { profile: 'dev', tokenFile: path, json: true }, c.injected(w));
    expect(w.calls).toEqual([]);
    expect(JSON.parse(c.out[0]!).error.code).toBe('TOKEN_FILE_EXISTS');
    expect(readFileSync(path, 'utf8')).toBe('keep');
    expect(process.exitCode).toBe(1);
  });

  it('the file exists before the request is made', async () => {
    const path = join(dir, 'tok');
    let existedAtRequest = false;
    const w = makeWorld({ mcp: { ...makeWorld().raw.mcp, tokens: { ...makeWorld().raw.mcp.tokens, create: vi.fn(async () => { existedAtRequest = existsSync(path); return TOKEN_CREATED; }) } } });
    await runMcp(create, { profile: 'dev', tokenFile: path }, capture().injected(w));
    expect(existedAtRequest).toBe(true);
  });

  it('a failed request removes the empty file and exits 1', async () => {
    const path = join(dir, 'tok');
    const w = makeWorld({ mcp: { ...makeWorld().raw.mcp, tokens: { ...makeWorld().raw.mcp.tokens, create: vi.fn(async () => { throw apiError(409, 'MCP_TOKEN_LIMIT', 'too many'); }) } } });
    const c = capture();
    await runMcp(create, { profile: 'dev', tokenFile: path }, c.injected(w));
    expect(existsSync(path)).toBe(false);
    expect(c.stderr()).toContain('MCP_TOKEN_LIMIT');
    expect(process.exitCode).toBe(1);
  });

  it('a write failure after the token was created revokes it and exits 1, never printing it', async () => {
    const w = makeWorld();
    const c = capture();
    const failing = { write: async () => { throw new Error('EPIPE'); } };
    await runMcp(create, { profile: 'dev' }, c.injected(w, { stdout: failing }));
    expect(w.calls.map((x) => x.fn)).toEqual(['tokens.create', 'tokens.revoke']);
    expect(w.calls[1]!.args).toEqual([TOKEN_META.id]);
    expect(process.exitCode).toBe(1);
    expect(c.stderr()).not.toContain(TOKEN);
    expect(c.stdout()).not.toContain(TOKEN);
  });

  it('--expires-in-days is sent as a number and validated', async () => {
    const w = makeWorld();
    await runMcp(create, { profile: 'dev', expiresInDays: 30 }, capture().injected(w));
    expect(w.calls[0]!.args).toEqual([{ name: 'laptop', profile: 'dev', expiresInDays: 30 }]);
    for (const bad of [0, -1, 1.5, 'abc']) {
      const w2 = makeWorld();
      await runMcp(create, { profile: 'dev', expiresInDays: bad as never }, capture().injected(w2));
      expect(w2.calls, String(bad)).toEqual([]);
      expect(process.exitCode).toBe(1);
      vi.restoreAllMocks();
      process.exitCode = 0;
    }
  });

  it('--token-file with no path is USAGE: the token is never silently printed instead', async () => {
    const w = makeWorld();
    const c = capture();
    await runMcp(create, { profile: 'dev', tokenFile: true }, c.injected(w));
    expect(w.calls).toEqual([]);
    expect(c.token).toEqual([]);
    expect(process.exitCode).toBe(1);
  });

  it('--profile is required', async () => {
    const w = makeWorld();
    await runMcp(create, {}, capture().injected(w));
    expect(w.calls).toEqual([]);
    expect(process.exitCode).toBe(1);
  });

  it('rotate prints the new token the same three ways and says the old one stops at once', async () => {
    const w = makeWorld();
    const c = capture();
    await runMcp(['token', 'rotate', TOKEN_META.id], {}, c.injected(w));
    expect(w.calls).toEqual([{ fn: 'tokens.rotate', args: [TOKEN_META.id] }]);
    expect(c.token).toEqual([`${TOKEN}\n`]);
    expect(c.stderr()).toMatch(/old token.*stopped|stops/i);
    const path = join(dir, 'rot');
    const c2 = capture();
    await runMcp(['token', 'rotate', TOKEN_META.id], { tokenFile: path }, c2.injected(makeWorld()));
    expect(readFileSync(path, 'utf8')).toBe(`${TOKEN}\n`);
  });

  it('the token is on no stream but the deliberate one, in every mode and on a failure', async () => {
    const path = join(dir, 'tok');
    for (const opts of [{ profile: 'dev' }, { profile: 'dev', json: true }, { profile: 'dev', tokenFile: path }]) {
      const c = capture();
      await runMcp(create, opts, c.injected(makeWorld()));
      expect(c.stdout() + c.stderr()).not.toContain(TOKEN);
      vi.restoreAllMocks();
    }
  });
});

describe('token list / revoke', () => {
  it('list shows metadata only and labels last-used lag; no token anywhere', async () => {
    const w = makeWorld();
    const c = capture();
    await runMcp(['token', 'list'], {}, c.injected(w));
    expect(c.stdout()).toContain(TOKEN_META.id);
    expect(c.stdout()).toContain('laptop');
    expect(c.stdout()).toMatch(/two minutes/);
    expect(c.stdout()).not.toMatch(/hola_mcp_/);
  });

  it('list --json is the array alone', async () => {
    const c = capture();
    await runMcp(['token', 'list'], { json: true }, c.injected(makeWorld()));
    expect(c.out).toHaveLength(1);
    expect(JSON.parse(c.out[0]!)).toEqual([TOKEN_META]);
  });

  it('revoke needs --yes without a terminal; with it sends one DELETE', async () => {
    const w = makeWorld();
    await runMcp(['token', 'revoke', TOKEN_META.id], {}, capture().injected(w));
    expect(w.calls).toEqual([]);
    expect(process.exitCode).toBe(1);
    process.exitCode = 0;
    await runMcp(['token', 'revoke', TOKEN_META.id], { yes: true }, capture().injected(w));
    expect(w.calls).toEqual([{ fn: 'tokens.revoke', args: [TOKEN_META.id] }]);
    expect(process.exitCode).toBe(0);
  });
});

describe('binding list / add / remove', () => {
  const UUID = '11111111-2222-3333-4444-555555555555';
  it('list shows the user and profile; --json is the array alone', async () => {
    const c = capture();
    await runMcp(['binding', 'list'], {}, c.injected(makeWorld()));
    expect(c.stdout()).toContain(UUID);
    expect(c.stdout()).toContain('alice');
    vi.restoreAllMocks();
    const c3 = capture();
    await runMcp(['binding', 'list'], { json: true }, c3.injected(makeWorld()));
    expect(c3.out).toHaveLength(1);
  });

  it('add binds a user to a profile; --profile is required', async () => {
    const w = makeWorld();
    await runMcp(['binding', 'add', UUID], { profile: 'dev' }, capture().injected(w));
    expect(w.calls).toEqual([{ fn: 'bindings.bind', args: [UUID, 'dev'] }]);
    const w2 = makeWorld();
    await runMcp(['binding', 'add', UUID], {}, capture().injected(w2));
    expect(w2.calls).toEqual([]);
    expect(process.exitCode).toBe(1);
  });

  it('remove confirms: no terminal, no --yes → CONFIRMATION_REQUIRED', async () => {
    const w = makeWorld();
    await runMcp(['binding', 'remove', UUID], {}, capture().injected(w));
    expect(w.calls).toEqual([]);
    expect(process.exitCode).toBe(1);
    process.exitCode = 0;
    await runMcp(['binding', 'remove', UUID], { yes: true }, capture().injected(w));
    expect(w.calls).toEqual([{ fn: 'bindings.unbind', args: [UUID] }]);
  });

  it('MCP_OAUTH_UNAVAILABLE from add is exit 1 with the code', async () => {
    const w = makeWorld({ mcp: { ...makeWorld().raw.mcp, bindings: { ...makeWorld().raw.mcp.bindings, bind: vi.fn(async () => { throw apiError(409, 'MCP_OAUTH_UNAVAILABLE', 'no oauth'); }) } } });
    const c = capture();
    await runMcp(['binding', 'add', UUID], { profile: 'dev' }, c.injected(w));
    expect(c.stderr()).toContain('MCP_OAUTH_UNAVAILABLE');
    expect(process.exitCode).toBe(1);
  });
});
