/**
 * `hola mcp target|tools|audit|client-setup` (spec 002, slice 05, contracts/mcp-cli.md).
 */
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

import { runMcp } from '../commands/mcp';
import { apiError, capture, DETAIL, makeWorld, TOKEN } from './mcp-world';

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

describe('target list', () => {
  it('shows the app state and the target state in separate columns', async () => {
    const c = capture();
    await runMcp(['target', 'list'], {}, c.injected(makeWorld()));
    const [header, first, second] = c.stdout().split('\n');
    expect(header).toMatch(/APP STATE\s+TARGET STATE/);
    expect(first).toMatch(/running\s+active/);
    expect(second).toMatch(/running\s+-/);
    expect(c.stdout()).toContain('gitea-ab12cd34');
    expect(c.stdout()).toContain('pending-consent');
  });

  it('--json is the rows alone', async () => {
    const c = capture();
    await runMcp(['target', 'list'], { json: true }, c.injected(makeWorld()));
    expect(c.out).toHaveLength(1);
    expect(JSON.parse(c.out[0]!)).toHaveLength(2);
  });
});

describe('target enable', () => {
  it('naming endpoints is the consent: POST grants { mcpConsents } with exactly those', async () => {
    const w = makeWorld();
    const c = capture();
    await runMcp(['target', 'enable', 'gitea-ab12cd34', 'api'], { noStream: true }, c.injected(w));
    expect(w.calls.find((x) => x.fn === 'grants.add')!.args).toEqual(['gitea-ab12cd34', { mcpConsents: ['api'] }]);
    expect(process.exitCode).toBe(0);
  });

  it('--all-declared names every consentable endpoint explicitly (not the active one)', async () => {
    const w = makeWorld();
    await runMcp(['target', 'enable', 'gitea-ab12cd34'], { allDeclared: true, noStream: true }, capture().injected(w));
    expect(w.calls.find((x) => x.fn === 'grants.add')!.args).toEqual([
      'gitea-ab12cd34',
      { mcpConsents: ['api', 'admin'] },
    ]);
  });

  it('neither endpoints nor --all-declared, or both, is USAGE with no request', async () => {
    for (const [words, opts] of [
      [['target', 'enable', 'gitea-ab12cd34'], {}],
      [['target', 'enable', 'gitea-ab12cd34', 'api'], { allDeclared: true }],
    ] as const) {
      const w = makeWorld();
      const c = capture();
      await runMcp([...words], { ...opts, json: true }, c.injected(w));
      expect(w.calls).toEqual([]);
      expect(JSON.parse(c.out[0]!).error.code).toBe('USAGE');
      expect(process.exitCode).toBe(1);
      vi.restoreAllMocks();
      process.exitCode = 0;
    }
  });

  it('an endpoint the app does not declare is refused before any grant request', async () => {
    const w = makeWorld();
    const c = capture();
    await runMcp(['target', 'enable', 'gitea-ab12cd34', 'nope'], { noStream: true }, c.injected(w));
    expect(w.calls.find((x) => x.fn === 'grants.add')).toBeUndefined();
    expect(c.stderr()).toContain('nope');
    expect(process.exitCode).toBe(1);
  });

  it('a bearer endpoint prints the upstream-credential disclosure on stderr; a keyless one does not', async () => {
    const c = capture();
    await runMcp(['target', 'enable', 'gitea-ab12cd34', 'admin'], { noStream: true }, c.injected(makeWorld()));
    expect(c.stderr()).toMatch(/upstream credential/i);
    expect(c.stderr()).toContain('admin');
    vi.restoreAllMocks();
    const c2 = capture();
    await runMcp(['target', 'enable', 'gitea-ab12cd34', 'api'], { noStream: true }, c2.injected(makeWorld()));
    expect(c2.stderr()).not.toMatch(/upstream credential/i);
  });

  it('--json is one document (the change response) and the disclosure still goes to stderr', async () => {
    const c = capture();
    await runMcp(
      ['target', 'enable', 'gitea-ab12cd34', 'admin'],
      { noStream: true, json: true },
      c.injected(makeWorld()),
    );
    expect(c.out).toHaveLength(1);
    expect(JSON.parse(c.out[0]!).deploymentId).toBe('gitea-ab12cd34');
    expect(c.stderr()).toMatch(/upstream credential/i);
  });

  // #780: a response with no job is not "the app is not running". The server's outcome decides.
  const enableWith = async (
    response: Record<string, unknown>,
    opts: Record<string, unknown> = {},
    deploymentStatus = 'running',
  ) => {
    const w = makeWorld({
      deployments: {
        ...makeWorld().raw.deployments,
        byId: vi.fn(async () => ({ ...(DETAIL as object), status: deploymentStatus })),
        grants: { add: vi.fn(async () => ({ deploymentId: 'gitea-ab12cd34', ...response })), revoke: vi.fn() },
      },
    });
    const c = capture();
    await runMcp(['target', 'enable', 'gitea-ab12cd34', 'api'], { noStream: true, ...opts }, c.injected(w));
    return c;
  };

  it('a running app with a queued restart says the restart was queued', async () => {
    const c = await enableWith({ jobId: 'job-1', outcome: 'restart-queued' });
    expect(c.stdout()).toBe('Done (restart queued).');
    expect(process.exitCode).toBe(0);
  });

  it('a running app applied without a job says it applied, never that the app is not running', async () => {
    const c = await enableWith({ outcome: 'applied' });
    expect(c.stdout()).toBe('Done (applied without a restart).');
    expect(c.stdout()).not.toContain('not running');
  });

  it('a consent already held says nothing changed', async () => {
    const c = await enableWith({ outcome: 'unchanged' });
    expect(c.stdout()).toBe('Nothing changed (already held).');
  });

  it('a stopped app says it applies at the next start', async () => {
    const c = await enableWith({ outcome: 'next-start' }, {}, 'stopped');
    expect(c.stdout()).toBe('Done (the app is not running; it applies at the next start).');
  });

  it('a server without an outcome: the deployment status decides, not the missing job', async () => {
    const running = await enableWith({});
    expect(running.stdout()).toBe('Done (no restart was needed).');
    vi.restoreAllMocks();
    const stopped = await enableWith({}, {}, 'stopped');
    expect(stopped.stdout()).toBe('Done (the app is not running; it applies at the next start).');
  });

  it('--json stays one document carrying the response fields, outcome included', async () => {
    const c = await enableWith({ outcome: 'applied' }, { json: true });
    expect(c.out).toHaveLength(1);
    expect(JSON.parse(c.out[0]!)).toEqual({ deploymentId: 'gitea-ab12cd34', outcome: 'applied' });
  });

  it('a server refusal is exit 1 with its code', async () => {
    const w = makeWorld({
      deployments: {
        ...makeWorld().raw.deployments,
        grants: {
          add: vi.fn(async () => {
            throw apiError(409, 'MCP_DISABLED', 'off', { action: 'Enable MCP first' });
          }),
          revoke: vi.fn(),
        },
      },
    });
    const c = capture();
    await runMcp(['target', 'enable', 'gitea-ab12cd34', 'api'], { noStream: true }, c.injected(w));
    expect(c.stderr()).toContain('MCP_DISABLED');
    expect(process.exitCode).toBe(1);
  });
});

describe('target disable', () => {
  it('without a terminal and without --yes → CONFIRMATION_REQUIRED, no request', async () => {
    const w = makeWorld();
    await runMcp(['target', 'disable', 'gitea-ab12cd34', 'api'], { noStream: true }, capture().injected(w));
    expect(w.calls).toEqual([]);
    expect(process.exitCode).toBe(1);
  });

  it('named endpoints revoke mcp:<id> each; none revokes mcp:*', async () => {
    const w = makeWorld();
    await runMcp(
      ['target', 'disable', 'gitea-ab12cd34', 'api', 'admin'],
      { yes: true, noStream: true },
      capture().injected(w),
    );
    expect(w.calls.filter((x) => x.fn === 'grants.revoke').map((x) => x.args)).toEqual([
      ['gitea-ab12cd34', 'mcp:api'],
      ['gitea-ab12cd34', 'mcp:admin'],
    ]);
    const w2 = makeWorld();
    await runMcp(['target', 'disable', 'gitea-ab12cd34'], { yes: true, noStream: true }, capture().injected(w2));
    expect(w2.calls.filter((x) => x.fn === 'grants.revoke').map((x) => x.args)).toEqual([['gitea-ab12cd34', 'mcp:*']]);
    expect(process.exitCode).toBe(0);
  });

  // #780 follow-up: each --json result carries the server's outcome, and an older server's
  // missing outcome is left out rather than guessed.
  const disableWith = async (responses: Array<Record<string, unknown>>, opts: Record<string, unknown> = {}) => {
    const queue = [...responses];
    const w = makeWorld({
      deployments: {
        ...makeWorld().raw.deployments,
        grants: {
          add: vi.fn(),
          revoke: vi.fn(async () => ({ deploymentId: 'gitea-ab12cd34', ...queue.shift() })),
        },
      },
    });
    const c = capture();
    await runMcp(
      ['target', 'disable', 'gitea-ab12cd34', 'api', 'admin'],
      { yes: true, noStream: true, ...opts },
      c.injected(w),
    );
    return c;
  };

  it('--json is one document whose results carry each outcome the server sent', async () => {
    const c = await disableWith([{ outcome: 'applied' }, { outcome: 'unchanged' }], { json: true });
    expect(c.out).toHaveLength(1);
    expect(JSON.parse(c.out[0]!)).toEqual({
      deploymentId: 'gitea-ab12cd34',
      results: [
        { grant: 'mcp:api', outcome: 'applied' },
        { grant: 'mcp:admin', outcome: 'unchanged' },
      ],
    });
    expect(process.exitCode).toBe(0);
  });

  it('--json against a server without an outcome leaves it out of the results', async () => {
    const c = await disableWith([{}, {}], { json: true });
    expect(c.out).toHaveLength(1);
    expect(JSON.parse(c.out[0]!)).toEqual({
      deploymentId: 'gitea-ab12cd34',
      results: [{ grant: 'mcp:api' }, { grant: 'mcp:admin' }],
    });
  });

  it('text output stays a single line that claims no restart', async () => {
    const c = await disableWith([{ outcome: 'applied' }, { outcome: 'applied' }]);
    expect(c.stdout()).toBe('Done.');
  });
});

describe('tools list', () => {
  it('reads the credential from a 0600 file, sends it once, prints the tools, never the credential', async () => {
    const path = join(dir, 'cred');
    writeFileSync(path, `${TOKEN}\n`, { mode: 0o600 });
    chmodSync(path, 0o600);
    const w = makeWorld();
    const c = capture();
    await runMcp(['tools', 'list'], { tokenFile: path }, c.injected(w));
    expect(w.calls).toEqual([{ fn: 'tools.list', args: [TOKEN] }]);
    expect(c.stdout()).toContain('read');
    expect(c.stdout()).toContain('gitea-ab12cd34/api');
    expect(c.stdout() + c.stderr()).not.toContain(TOKEN);
  });

  it('--json prints the listing alone', async () => {
    const path = join(dir, 'cred');
    writeFileSync(path, TOKEN, { mode: 0o600 });
    const c = capture();
    await runMcp(['tools', 'list'], { tokenFile: path, json: true }, c.injected(makeWorld()));
    expect(c.out).toHaveLength(1);
    expect(JSON.parse(c.out[0]!).targets).toHaveLength(1);
    expect(c.stdout()).not.toContain(TOKEN);
  });

  it('`-` reads the credential from standard input', async () => {
    const w = makeWorld();
    const c = capture();
    await runMcp(['tools', 'list'], { tokenFile: '-' }, c.injected(w, { readStdin: async () => `${TOKEN}\n` }));
    expect(w.calls).toEqual([{ fn: 'tools.list', args: [TOKEN] }]);
    expect(c.stdout() + c.stderr()).not.toContain(TOKEN);
  });

  it('a bare --token-file (the parser drops a lone `-`) also reads standard input', async () => {
    const w = makeWorld();
    await runMcp(['tools', 'list'], { tokenFile: true }, capture().injected(w, { readStdin: async () => TOKEN }));
    expect(w.calls).toEqual([{ fn: 'tools.list', args: [TOKEN] }]);
  });

  it('refuses a file readable by group or others (CREDENTIAL_FILE_MODE), no request, no echo', async () => {
    for (const mode of [0o640, 0o604, 0o644, 0o660]) {
      const path = join(dir, `cred-${mode.toString(8)}`);
      writeFileSync(path, TOKEN);
      chmodSync(path, mode);
      const w = makeWorld();
      const c = capture();
      await runMcp(['tools', 'list'], { tokenFile: path, json: true }, c.injected(w));
      expect(w.calls, mode.toString(8)).toEqual([]);
      expect(JSON.parse(c.out[0]!).error.code).toBe('CREDENTIAL_FILE_MODE');
      expect(c.stdout() + c.stderr()).not.toContain(TOKEN);
      expect(process.exitCode).toBe(1);
      vi.restoreAllMocks();
      process.exitCode = 0;
    }
  });

  it('no credential source, an empty file or an unreadable path is CREDENTIAL_MISSING with no request', async () => {
    const empty = join(dir, 'empty');
    writeFileSync(empty, '  \n', { mode: 0o600 });
    for (const opts of [{}, { tokenFile: empty }, { tokenFile: join(dir, 'absent') }]) {
      const w = makeWorld();
      const c = capture();
      await runMcp(['tools', 'list'], { ...opts, json: true }, c.injected(w));
      expect(w.calls).toEqual([]);
      expect(JSON.parse(c.out[0]!).error.code).toBe('CREDENTIAL_MISSING');
      expect(process.exitCode).toBe(1);
      vi.restoreAllMocks();
      process.exitCode = 0;
    }
  });

  it('a credential given as a flag value is not a thing: --token is USAGE-free and ignored, never sent', async () => {
    const w = makeWorld();
    await runMcp(['tools', 'list'], { token: TOKEN } as never, capture().injected(w));
    expect(w.calls).toEqual([]);
    expect(process.exitCode).toBe(1);
  });

  it('a refused listing is exit 1 with the reason and no credential', async () => {
    const path = join(dir, 'cred');
    writeFileSync(path, TOKEN, { mode: 0o600 });
    const w = makeWorld({
      mcp: {
        ...makeWorld().raw.mcp,
        tools: {
          ...makeWorld().raw.mcp.tools,
          list: vi.fn(async () => {
            throw apiError(422, 'MCP_LISTING_UNAUTHORIZED', 'refused', {
              reason: 'token-revoked',
              action: 'Use a current token',
            });
          }),
        },
      },
    });
    const c = capture();
    await runMcp(['tools', 'list'], { tokenFile: path }, c.injected(w));
    expect(c.stderr()).toContain('MCP_LISTING_UNAUTHORIZED');
    expect(c.stderr()).toContain('token-revoked');
    expect(c.stderr()).not.toContain(TOKEN);
    expect(c.out).toEqual([]);
    expect(process.exitCode).toBe(1);
  });
});

describe('tools show / audit / client-setup', () => {
  it('tools show prints the observations and pending reviews', async () => {
    const w = makeWorld();
    const c = capture();
    await runMcp(['tools', 'show'], {}, c.injected(w));
    expect(w.names()).toEqual(['tools.observations']);
    expect(c.stdout()).toContain('abcdefghij');
    expect(c.stdout()).toContain('write');
    expect(c.stdout()).toMatch(/review/i);
  });

  it('audit passes source, limit and before through; default is the control log', async () => {
    const w = makeWorld();
    await runMcp(['audit'], {}, capture().injected(w));
    expect(w.calls[0]!.args).toEqual([{}]);
    const w2 = makeWorld();
    await runMcp(['audit'], { source: 'decisions', limit: 20, before: '2026-12-19T00:00:00Z' }, capture().injected(w2));
    expect(w2.calls[0]!.args).toEqual([{ source: 'decisions', limit: 20, before: '2026-12-19T00:00:00Z' }]);
  });

  it('audit prints one line per event; --json is the page alone', async () => {
    const c = capture();
    await runMcp(['audit'], {}, c.injected(makeWorld()));
    expect(c.stdout()).toContain('token.create');
    vi.restoreAllMocks();
    const c2 = capture();
    await runMcp(['audit'], { json: true }, c2.injected(makeWorld()));
    expect(c2.out).toHaveLength(1);
    expect(JSON.parse(c2.out[0]!).source).toBe('control');
  });

  it('audit rejects a source or limit outside the contract before any request', async () => {
    for (const opts of [{ source: 'elsewhere' }, { limit: 0 }, { limit: 501 }, { limit: 'abc' }] as never[]) {
      const w = makeWorld();
      await runMcp(['audit'], opts, capture().injected(w));
      expect(w.calls).toEqual([]);
      expect(process.exitCode).toBe(1);
      vi.restoreAllMocks();
      process.exitCode = 0;
    }
  });

  it('client-setup prints the snippets with the placeholder only, and names clients NOT RUN', async () => {
    const c = capture();
    await runMcp(['client-setup'], {}, c.injected(makeWorld()));
    expect(c.stdout()).toContain('<HOLA_MCP_TOKEN>');
    expect(c.stdout()).toContain('NOT RUN');
    // #763: the harness row comes from the structured field.
    expect(c.stdout()).toContain('Streamable HTTP, Authorization: Bearer header [proof: harness row J1]');
    expect(c.stdout()).not.toMatch(/hola_mcp_[A-Za-z0-9]/);
  });

  it('client-setup --json is the document alone', async () => {
    const c = capture();
    await runMcp(['client-setup'], { json: true }, c.injected(makeWorld()));
    expect(c.out).toHaveLength(1);
    expect(JSON.parse(c.out[0]!).configurations).toHaveLength(1);
  });
});
