import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { HolaSdk } from '@hola/sdk';
import type { DeploymentWaitingOn } from '@hola/shared';

import { runShow } from '../commands/deployments/show';
import { runDeploymentsList } from '../commands/deployments/deployments';
import { ageText, waitingOnLine } from '../lib/waiting-on-text';

// #774: queued work waiting on SSO (Authentik) carries `waitingOn` on the
// deployment detail and list items. `hola show` and `hola deployments` say so
// in text mode; `--json` passes the API's field through untouched.

const MESSAGE = 'The restart stays queued and retries every 60 s until SSO (Authentik) answers.';
const SINCE_MS = Date.parse('2026-12-21T10:00:00.000Z');

function waitingOn(): DeploymentWaitingOn {
  return { dependency: 'sso', since: new Date(SINCE_MS).toISOString(), message: MESSAGE };
}

function sdkWith(extra: { waitingOn?: DeploymentWaitingOn }) {
  const d = {
    id: 'gitea-1',
    name: 'gitea',
    app: 'gitea',
    icon: '',
    status: 'installing',
    version: '1.0.0',
    ports: [],
    lastUpdated: 'now',
    ...extra,
  };
  return {
    deployments: {
      byId: vi.fn(async () => d),
      list: vi.fn(async () => ({ items: [d], page: 1, limit: 100, total: 1 })),
    },
  } as unknown as HolaSdk;
}

describe('waiting on SSO in the CLI (#774)', () => {
  let logs: string[];
  beforeEach(() => {
    process.exitCode = 0;
    logs = [];
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(SINCE_MS + 4 * 60_000);
    vi.spyOn(console, 'log').mockImplementation((m?: unknown) => {
      logs.push(String(m));
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    process.exitCode = 0;
  });

  it('show prints a Waiting line with since when and the server message', async () => {
    await runShow('gitea-1', {}, { sdk: sdkWith({ waitingOn: waitingOn() }) });
    expect(logs).toContain(`Waiting:     for SSO since 2026-12-21T10:00:00.000Z (4 min ago): ${MESSAGE}`);
    expect(logs).toContain('Status:      installing');
    expect(process.exitCode).toBe(0);
  });

  it('show prints no Waiting line when waitingOn is absent', async () => {
    await runShow('gitea-1', {}, { sdk: sdkWith({}) });
    expect(logs.some((l) => l.startsWith('Waiting:'))).toBe(false);
    expect(logs.join('\n')).not.toMatch(/waiting/i);
  });

  it('deployments prints an indented "waiting for SSO since …" line under the row', async () => {
    await runDeploymentsList({}, { sdk: sdkWith({ waitingOn: waitingOn() }) });
    const row = logs.findIndex((l) => l.startsWith('gitea-1 '));
    expect(row).toBeGreaterThanOrEqual(0);
    expect(logs[row]).toMatch(/installing/);
    expect(logs[row + 1]).toBe(`         waiting for SSO since 2026-12-21T10:00:00.000Z (4 min ago): ${MESSAGE}`);
  });

  it('deployments prints no waiting line when waitingOn is absent', async () => {
    await runDeploymentsList({}, { sdk: sdkWith({}) });
    expect(logs.join('\n')).not.toMatch(/waiting/i);
  });

  it('--json passes waitingOn through on show and deployments', async () => {
    await runShow('gitea-1', { json: true }, { sdk: sdkWith({ waitingOn: waitingOn() }) });
    expect(logs).toHaveLength(1);
    expect(JSON.parse(logs[0]).waitingOn).toEqual(waitingOn());

    logs = [];
    await runDeploymentsList({ json: true }, { sdk: sdkWith({ waitingOn: waitingOn() }) });
    expect(logs).toHaveLength(1);
    expect(JSON.parse(logs[0]).items[0].waitingOn).toEqual(waitingOn());
  });

  it('--json carries no waitingOn when the API sent none', async () => {
    await runShow('gitea-1', { json: true }, { sdk: sdkWith({}) });
    expect(JSON.parse(logs[0])).not.toHaveProperty('waitingOn');
  });
});

describe('waiting-on wording', () => {
  const now = new Date(SINCE_MS);
  const at = (ms: number) => new Date(SINCE_MS - ms).toISOString();

  it('ages read just now, minutes, hours, days', () => {
    expect(ageText(at(30_000), now)).toBe('just now');
    expect(ageText(at(4 * 60_000), now)).toBe('4 min ago');
    expect(ageText(at(3 * 3_600_000), now)).toBe('3 h ago');
    expect(ageText(at(2 * 86_400_000), now)).toBe('2 d ago');
  });

  it('an unparsable since drops the age but keeps the timestamp and message', () => {
    expect(ageText('not a date', now)).toBeUndefined();
    expect(waitingOnLine({ dependency: 'sso', since: 'not a date', message: 'm' }, now)).toBe(
      'waiting for SSO since not a date: m',
    );
  });
});
