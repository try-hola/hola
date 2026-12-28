/**
 * `hola mcp status|enable|disable|exposure|reconcile` (spec 002, slice 05, contracts/mcp-cli.md).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

import { runMcp } from '../commands/mcp';
import { apiError, capture, makeWorld, STATUS } from './mcp-world';

beforeEach(() => {
  process.exitCode = 0;
});
afterEach(() => {
  vi.restoreAllMocks();
  process.exitCode = 0;
});

describe('hola mcp status', () => {
  it('prints the state in text, one line per fact, exit 0', async () => {
    const w = makeWorld();
    const c = capture();
    await runMcp(['status'], {}, c.injected(w));
    expect(w.names()).toEqual(['status']);
    const text = c.stdout();
    for (const needle of ['on', 'private', 'healthy', 'https://mcp.example.test/mcp', '4', 'complete'])
      expect(text).toContain(needle);
    expect(text).toMatch(/host gate/i);
    expect(text).toMatch(/operator switch/i);
    expect(text).toMatch(/checked/i);
    expect(process.exitCode).toBe(0);
  });

  it('states the limits, including the in-flight cap at the ingress', async () => {
    const w = makeWorld();
    const c = capture();
    await runMcp(['status'], {}, c.injected(w));
    const g = STATUS.gateway!;
    expect(c.stdout()).toContain(
      `${g.limits.rateLimitPerMinute} requests a minute, ${g.limits.responseIdleTimeoutSeconds} s idle timeout, ${g.limits.maxInFlightRequests} in flight at the ingress`,
    );
  });

  it('--json prints exactly one document on stdout and nothing else', async () => {
    const w = makeWorld();
    const c = capture();
    await runMcp(['status'], { json: true }, c.injected(w));
    expect(c.out).toHaveLength(1);
    expect(JSON.parse(c.out[0]!)).toEqual(STATUS);
    expect(c.err).toEqual([]);
  });

  it('a degraded gateway is still exit 0 (a read)', async () => {
    const w = makeWorld({
      mcp: {
        ...makeWorld().raw.mcp,
        status: vi.fn(async () => ({
          ...STATUS,
          gateway: { ...STATUS.gateway!, state: 'degraded', lastError: 'apply failed' },
        })),
      },
    });
    const c = capture();
    await runMcp(['status'], {}, c.injected(w));
    expect(c.stdout()).toContain('degraded');
    expect(process.exitCode).toBe(0);
  });

  it('names settings problems without values and does not claim health it was not told', async () => {
    const w = makeWorld({
      mcp: {
        ...makeWorld().raw.mcp,
        status: vi.fn(async () => ({
          ...STATUS,
          gateway: undefined,
          effective: 'off',
          settingsProblems: ['HOLA_MCP_RATE_LIMIT_PER_MINUTE'],
        })),
      },
    });
    const c = capture();
    await runMcp(['status'], {}, c.injected(w));
    expect(c.stdout()).toContain('HOLA_MCP_RATE_LIMIT_PER_MINUTE');
    expect(c.stdout()).not.toMatch(/healthy/);
  });
});

describe('hola mcp enable', () => {
  it('sends { enabled: true } and prints the new state', async () => {
    const w = makeWorld();
    const c = capture();
    await runMcp(['enable'], {}, c.injected(w));
    expect(w.calls).toEqual([{ fn: 'setProvider', args: [{ enabled: true }] }]);
    expect(c.stdout()).toMatch(/on/);
    expect(process.exitCode).toBe(0);
  });

  it('--json is the status document alone', async () => {
    const w = makeWorld();
    const c = capture();
    await runMcp(['enable'], { json: true }, c.injected(w));
    expect(c.out).toHaveLength(1);
    expect(JSON.parse(c.out[0]!).effective).toBe('on');
    expect(c.err).toEqual([]);
  });

  it('MCP_NOT_INSTALLED prints the host step on stderr, nothing on stdout, exit 1', async () => {
    const action = 'Set HOLA_MCP_ENABLED=true, add `mcp` to COMPOSE_PROFILES, run `hola update`';
    const w = makeWorld({
      mcp: {
        ...makeWorld().raw.mcp,
        setProvider: vi.fn(async () => {
          throw apiError(409, 'MCP_NOT_INSTALLED', 'not installed', { action });
        }),
      },
    });
    const c = capture();
    await runMcp(['enable'], {}, c.injected(w));
    expect(c.out).toEqual([]);
    expect(c.stderr()).toContain('MCP_NOT_INSTALLED');
    expect(c.stderr()).toContain(action);
    expect(process.exitCode).toBe(1);
  });

  it('MCP_NOT_INSTALLED under --json is one error document on stdout with the action', async () => {
    const action = 'Set HOLA_MCP_ENABLED=true';
    const w = makeWorld({
      mcp: {
        ...makeWorld().raw.mcp,
        setProvider: vi.fn(async () => {
          throw apiError(409, 'MCP_NOT_INSTALLED', 'not installed', { action, requestId: 'req-7' });
        }),
      },
    });
    const c = capture();
    await runMcp(['enable'], { json: true }, c.injected(w));
    expect(c.out).toHaveLength(1);
    expect(JSON.parse(c.out[0]!).error).toMatchObject({
      code: 'MCP_NOT_INSTALLED',
      status: 409,
      action,
      requestId: 'req-7',
    });
    expect(process.exitCode).toBe(1);
  });
});

describe('hola mcp disable', () => {
  it('without a terminal and without --yes → CONFIRMATION_REQUIRED, no request', async () => {
    const w = makeWorld();
    const c = capture();
    await runMcp(['disable'], { json: true }, c.injected(w));
    expect(w.calls).toEqual([]);
    expect(JSON.parse(c.err[0]!).error.code).toBe('CONFIRMATION_REQUIRED');
    expect(process.exitCode).toBe(1);
  });

  it('text mode: the refusal is on stderr, stdout is empty', async () => {
    const w = makeWorld();
    const c = capture();
    await runMcp(['disable'], {}, c.injected(w));
    expect(w.calls).toEqual([]);
    expect(c.out).toEqual([]);
    expect(c.stderr()).toContain('--yes');
    expect(process.exitCode).toBe(1);
  });

  it('--yes sends { enabled: false }', async () => {
    const w = makeWorld();
    const c = capture();
    await runMcp(['disable'], { yes: true }, c.injected(w));
    expect(w.calls).toEqual([{ fn: 'setProvider', args: [{ enabled: false }] }]);
    expect(process.exitCode).toBe(0);
  });

  it('on a terminal it asks, and a no changes nothing and exits 1', async () => {
    const w = makeWorld();
    const c = capture();
    const prompter = { prompt: vi.fn(async () => 'false') };
    await runMcp(['disable'], {}, c.injected(w, { isTTY: true, prompter: prompter as never }));
    expect(prompter.prompt).toHaveBeenCalledOnce();
    expect(w.calls).toEqual([]);
    expect(process.exitCode).toBe(1);
  });
});

describe('hola mcp exposure', () => {
  it('private sends { exposure: "private" }', async () => {
    const w = makeWorld();
    const c = capture();
    await runMcp(['exposure', 'private'], {}, c.injected(w));
    expect(w.calls).toEqual([{ fn: 'setProvider', args: [{ exposure: 'private' }] }]);
  });

  it('public without --accept-public-exposure → exit 1, MCP_PUBLIC_UNACKNOWLEDGED, no request', async () => {
    const w = makeWorld();
    const c = capture();
    await runMcp(['exposure', 'public'], { json: true }, c.injected(w));
    expect(w.calls).toEqual([]);
    expect(JSON.parse(c.out[0]!).error.code).toBe('MCP_PUBLIC_UNACKNOWLEDGED');
    expect(process.exitCode).toBe(1);
  });

  it('--yes does not stand in for --accept-public-exposure', async () => {
    const w = makeWorld();
    const c = capture();
    await runMcp(['exposure', 'public'], { yes: true }, c.injected(w, { isTTY: true }));
    expect(w.calls).toEqual([]);
    expect(c.stderr()).toContain('--accept-public-exposure');
    expect(process.exitCode).toBe(1);
  });

  it('public with the flag sends the acknowledgement', async () => {
    const w = makeWorld();
    const c = capture();
    await runMcp(['exposure', 'public'], { acceptPublicExposure: true }, c.injected(w));
    expect(w.calls).toEqual([{ fn: 'setProvider', args: [{ exposure: 'public', acknowledgePublicExposure: true }] }]);
  });

  it('anything else is USAGE with no request', async () => {
    for (const words of [['exposure'], ['exposure', 'open']]) {
      const w = makeWorld();
      const c = capture();
      await runMcp(words, { json: true }, c.injected(w));
      expect(w.calls).toEqual([]);
      expect(JSON.parse(c.out[0]!).error.code).toBe('USAGE');
      expect(process.exitCode).toBe(1);
      vi.restoreAllMocks();
      process.exitCode = 0;
    }
  });

  it('a server refusal keeps its code and action', async () => {
    const w = makeWorld({
      mcp: {
        ...makeWorld().raw.mcp,
        setProvider: vi.fn(async () => {
          throw apiError(409, 'MCP_PUBLIC_REFUSED', 'no', { action: 'Public exposure needs Authentik' });
        }),
      },
    });
    const c = capture();
    await runMcp(['exposure', 'public'], { acceptPublicExposure: true }, c.injected(w));
    expect(c.stderr()).toContain('MCP_PUBLIC_REFUSED');
    expect(c.stderr()).toContain('Public exposure needs Authentik');
    expect(c.out).toEqual([]);
    expect(process.exitCode).toBe(1);
  });
});

describe('hola mcp reconcile', () => {
  it('prints the generation it will apply', async () => {
    const w = makeWorld();
    const c = capture();
    await runMcp(['reconcile'], {}, c.injected(w));
    expect(w.names()).toEqual(['reconcile']);
    expect(c.stdout()).toContain('5');
  });

  it('--json is the response alone', async () => {
    const w = makeWorld();
    const c = capture();
    await runMcp(['reconcile'], { json: true }, c.injected(w));
    expect(c.out).toHaveLength(1);
    expect(JSON.parse(c.out[0]!)).toEqual({ requestedAt: '2026-12-19T00:00:00Z', desiredGeneration: 5 });
  });

  it('MCP_DISABLED is exit 1 with the server action', async () => {
    const w = makeWorld({
      mcp: {
        ...makeWorld().raw.mcp,
        reconcile: vi.fn(async () => {
          throw apiError(409, 'MCP_DISABLED', 'off', { action: 'Enable MCP first' });
        }),
      },
    });
    const c = capture();
    await runMcp(['reconcile'], {}, c.injected(w));
    expect(c.stderr()).toContain('Enable MCP first');
    expect(process.exitCode).toBe(1);
  });
});

describe('dispatch', () => {
  it('an unknown group or action is USAGE', async () => {
    for (const words of [[], ['frobnicate'], ['profile', 'frobnicate'], ['token']]) {
      const w = makeWorld();
      const c = capture();
      await runMcp(words, {}, c.injected(w));
      expect(w.calls).toEqual([]);
      expect(c.stderr()).toMatch(/usage/i);
      expect(process.exitCode).toBe(1);
      vi.restoreAllMocks();
      process.exitCode = 0;
    }
  });
});
