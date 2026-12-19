/**
 * The negative tests the CLI owes (spec 002, slice 05, contracts/mcp-cli.md § Negative tests).
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

import { runMcp } from '../commands/mcp';
import { apiError, capture, makeWorld, TOKEN } from './mcp-world';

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

const U = '11111111-2222-3333-4444-555555555555';
const forbidden = () => {
  throw apiError(403, 'FORBIDDEN', 'You need an administrator.', { requestId: 'req-403' });
};

/** Every command that needs `manage:*`, with the words and options that make it reach the server. */
const MANAGE: Array<{ name: string; words: string[]; opts: Record<string, unknown> }> = [
  { name: 'enable', words: ['enable'], opts: {} },
  { name: 'disable', words: ['disable'], opts: { yes: true } },
  { name: 'exposure private', words: ['exposure', 'private'], opts: {} },
  { name: 'reconcile', words: ['reconcile'], opts: {} },
  { name: 'target enable', words: ['target', 'enable', 'gitea-ab12cd34', 'api'], opts: { noStream: true } },
  { name: 'target disable', words: ['target', 'disable', 'gitea-ab12cd34'], opts: { yes: true, noStream: true } },
  { name: 'profile list', words: ['profile', 'list'], opts: {} },
  { name: 'profile create', words: ['profile', 'create', 'ops'], opts: { name: 'Ops' } },
  { name: 'profile rename', words: ['profile', 'rename', 'dev'], opts: { name: 'Devs' } },
  { name: 'profile grant', words: ['profile', 'grant', 'dev', 'gitea-ab12cd34/api'], opts: { tools: 'read' } },
  { name: 'profile revoke', words: ['profile', 'revoke', 'dev', 'gitea-ab12cd34/api'], opts: {} },
  { name: 'profile delete', words: ['profile', 'delete', 'dev'], opts: { yes: true } },
  { name: 'token list', words: ['token', 'list'], opts: {} },
  { name: 'token create', words: ['token', 'create', 'laptop'], opts: { profile: 'dev' } },
  { name: 'token rotate', words: ['token', 'rotate', 'abcdefghijkl'], opts: {} },
  { name: 'token revoke', words: ['token', 'revoke', 'abcdefghijkl'], opts: { yes: true } },
  { name: 'binding list', words: ['binding', 'list'], opts: {} },
  { name: 'binding add', words: ['binding', 'add', U], opts: { profile: 'dev' } },
  { name: 'binding remove', words: ['binding', 'remove', U], opts: { yes: true } },
  { name: 'tools list', words: ['tools', 'list'], opts: { tokenFile: '-' } },
  { name: 'tools show', words: ['tools', 'show'], opts: {} },
  { name: 'audit', words: ['audit'], opts: {} },
  { name: 'client-setup', words: ['client-setup'], opts: {} },
];

/** A world where every route the CLI could call answers 403. */
function forbiddenWorld() {
  const w = makeWorld();
  const deny = (obj: Record<string, unknown>): Record<string, unknown> =>
    Object.fromEntries(Object.entries(obj).map(([k, v]) => [k, typeof v === 'function' ? vi.fn(async () => forbidden()) : deny(v as Record<string, unknown>)]));
  const raw = w.raw as unknown as Record<string, Record<string, unknown>>;
  const denied = { mcp: deny(raw.mcp!), deployments: deny(raw.deployments!) };
  return makeWorld({ ...denied, jobs: raw.jobs });
}

describe('a read-only principal (403)', () => {
  for (const row of MANAGE) {
    it(`${row.name}: exit 1 with the server code, nothing on stdout in text mode`, async () => {
      const c = capture();
      await runMcp(row.words, row.opts, c.injected(forbiddenWorld(), { readStdin: async () => TOKEN }));
      expect(c.out).toEqual([]);
      expect(c.token).toEqual([]);
      expect(c.stderr()).toContain('FORBIDDEN');
      expect(process.exitCode).toBe(1);
    });
  }

  it('under --json the refusal is one error document with the server code and status', async () => {
    const c = capture();
    await runMcp(['profile', 'list'], { json: true }, c.injected(forbiddenWorld()));
    expect(c.out).toHaveLength(1);
    expect(JSON.parse(c.out[0]!).error).toMatchObject({ code: 'FORBIDDEN', status: 403, requestId: 'req-403' });
  });

  it('no command retries a refusal', async () => {
    const w = forbiddenWorld();
    await runMcp(['profile', 'list'], {}, capture().injected(w));
    expect((w.raw.mcp as { profiles: { list: { mock: { calls: unknown[] } } } }).profiles.list.mock.calls).toHaveLength(1);
  });

  it('a token-file for create is removed after the refusal', async () => {
    const path = join(dir, 'tok');
    await runMcp(['token', 'create', 'laptop'], { profile: 'dev', tokenFile: path }, capture().injected(forbiddenWorld()));
    const { existsSync } = await import('node:fs');
    expect(existsSync(path)).toBe(false);
  });
});

describe('widening commands refuse before any request', () => {
  const grant = ['profile', 'grant', 'dev', 'gitea-ab12cd34/api'];
  it.each([
    ['exposure public', ['exposure', 'public'], {}],
    ['exposure public with --yes', ['exposure', 'public'], { yes: true }],
    ['grant --all-tools', grant, { allTools: true }],
    ['grant --all-tools with --yes', grant, { allTools: true, yes: true }],
    ['grant with neither flag', grant, {}],
  ])('%s sends nothing', async (_name, words, opts) => {
    const w = makeWorld();
    await runMcp(words as string[], opts, capture().injected(w, { isTTY: true }));
    expect(w.calls).toEqual([]);
    expect(process.exitCode).toBe(1);
  });
});

describe('destructive commands without a terminal and without --yes', () => {
  it.each([
    ['disable', ['disable']],
    ['target disable', ['target', 'disable', 'gitea-ab12cd34']],
    ['profile delete', ['profile', 'delete', 'dev']],
    ['token revoke', ['token', 'revoke', 'abcdefghijkl']],
    ['binding remove', ['binding', 'remove', U]],
  ])('%s → CONFIRMATION_REQUIRED, no request', async (_name, words) => {
    const w = makeWorld();
    const c = capture();
    await runMcp(words, { json: true, noStream: true }, c.injected(w));
    expect(w.calls).toEqual([]);
    expect(JSON.parse(c.err[0]!).error.code).toBe('CONFIRMATION_REQUIRED');
    expect(process.exitCode).toBe(1);
  });
});

describe('a token never appears where it must not', () => {
  it('not in --json output of any command but create and rotate, nor in an error', async () => {
    const path = join(dir, 'cred');
    writeFileSync(path, TOKEN, { mode: 0o600 });
    const rows: Array<[string[], Record<string, unknown>]> = [
      [['status'], {}],
      [['profile', 'list'], {}],
      [['token', 'list'], {}],
      [['tools', 'list'], { tokenFile: path }],
      [['tools', 'show'], {}],
      [['audit'], {}],
      [['client-setup'], {}],
      [['binding', 'list'], {}],
      [['target', 'list'], {}],
    ];
    for (const [words, opts] of rows) {
      const c = capture();
      await runMcp(words, { ...opts, json: true }, c.injected(makeWorld()));
      expect(c.stdout() + c.stderr() + c.token.join(''), words.join(' ')).not.toContain(TOKEN);
      vi.restoreAllMocks();
    }
  });

  it('an error whose message carries the credential is redacted in text and JSON', async () => {
    const path = join(dir, 'cred');
    writeFileSync(path, TOKEN, { mode: 0o600 });
    const w = makeWorld({ mcp: { ...makeWorld().raw.mcp, tools: { ...makeWorld().raw.mcp.tools, list: vi.fn(async () => { throw apiError(422, 'MCP_LISTING_UNAUTHORIZED', `bad credential ${TOKEN}`); }) } } });
    for (const json of [false, true]) {
      const c = capture();
      await runMcp(['tools', 'list'], { tokenFile: path, json }, c.injected(w));
      expect(c.stdout() + c.stderr()).not.toContain(TOKEN);
      expect(c.stdout() + c.stderr()).toContain('[REDACTED:mcp-token]');
      vi.restoreAllMocks();
      process.exitCode = 0;
    }
  });
});
