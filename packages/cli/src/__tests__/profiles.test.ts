import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

import { HolaApiError } from '@hola/sdk';
import type { HolaSdk } from '@hola/sdk';

import { runProfiles } from '../commands/deployments/profiles';
import type { Prompter } from '../install/prompter';

const DECLARED = [
  { key: 'ollama', label: 'Bundled Ollama', description: 'Run a local model server' },
  { key: 'gpu', label: 'GPU' },
];

function makeSdk(o: { selected?: string[]; running?: boolean; status?: string; set?: unknown; setErr?: unknown; jobStatus?: string } = {}) {
  return {
    deployments: {
      byId: vi.fn(async () => ({ id: 'dep-1', name: 'open-webui', status: o.status ?? (o.running === false ? 'stopped' : 'running') })),
      profiles: {
        get: vi.fn(async () => ({ declared: DECLARED, selected: o.selected ?? [] })),
        set: vi.fn(async (_id: string, body: { profiles: string[] }) => {
          if (o.setErr) throw o.setErr;
          return o.set ?? { ok: true, changed: true, selected: body.profiles, enabled: [], disabled: [], jobId: 'job-1' };
        }),
      },
    },
    jobs: { byId: vi.fn(async () => ({ status: o.jobStatus ?? 'completed', error: o.jobStatus === 'failed' ? 'Could not stop and remove ollama' : undefined })) },
  };
}

const asSdk = (s: unknown) => s as unknown as HolaSdk;
const prompter = (answer: 'true' | 'false'): Prompter & { prompt: ReturnType<typeof vi.fn> } => ({
  prompt: vi.fn(async () => answer),
  note: vi.fn(),
});

describe('hola profiles (#702)', () => {
  let logs: string[];
  beforeEach(() => {
    process.exitCode = 0;
    logs = [];
    vi.spyOn(console, 'log').mockImplementation((m?: unknown) => { logs.push(String(m)); });
    vi.spyOn(console, 'error').mockImplementation((m?: unknown) => { logs.push(String(m)); });
  });
  afterEach(() => { vi.restoreAllMocks(); process.exitCode = 0; });

  it('show: lists every declared profile and marks the selected ones', async () => {
    const sdk = makeSdk({ selected: ['gpu'] });
    await runProfiles('dep-1', {}, { sdk: asSdk(sdk) });
    expect(logs).toEqual(['[ ] ollama - Bundled Ollama: Run a local model server', '[x] gpu - GPU']);
    expect(sdk.deployments.profiles.set).not.toHaveBeenCalled();
  });

  it('show: says so when the app declares none', async () => {
    const sdk = makeSdk();
    sdk.deployments.profiles.get = vi.fn(async () => ({ declared: [], selected: [] }));
    await runProfiles('dep-1', {}, { sdk: asSdk(sdk) });
    expect(logs).toEqual(['This app declares no optional profiles.']);
  });

  it('show --json prints the raw response', async () => {
    const sdk = makeSdk({ selected: ['gpu'] });
    await runProfiles('dep-1', { json: true }, { sdk: asSdk(sdk) });
    expect(JSON.parse(logs[0])).toEqual({ declared: DECLARED, selected: ['gpu'] });
  });

  it('--enable sends the complete new set (current + enabled) and needs no confirmation', async () => {
    const sdk = makeSdk({
      selected: ['gpu'],
      set: { ok: true, changed: true, selected: ['ollama', 'gpu'], enabled: ['ollama'], disabled: [], jobId: 'job-1' },
    });
    const p = prompter('false');
    await runProfiles('dep-1', { enable: 'ollama', noStream: true }, { sdk: asSdk(sdk), prompter: p, isTTY: true });
    expect(sdk.deployments.profiles.set).toHaveBeenCalledWith('dep-1', { profiles: ['gpu', 'ollama'] });
    expect(p.prompt).not.toHaveBeenCalled();
    expect(logs).toContain('Enabled: ollama');
    expect(logs).toContain('Now running: ollama, gpu');
    expect(logs).toContain('Done (completed).');
    expect(process.exitCode).toBe(0);
  });

  it('--disable on a running app confirms, then sends the set without it', async () => {
    const sdk = makeSdk({
      selected: ['ollama', 'gpu'],
      set: { ok: true, changed: true, selected: ['gpu'], enabled: [], disabled: ['ollama'], jobId: 'job-1' },
    });
    const p = prompter('true');
    await runProfiles('dep-1', { disable: ['ollama'], noStream: true }, { sdk: asSdk(sdk), prompter: p, isTTY: true });
    expect(p.prompt).toHaveBeenCalledTimes(1);
    expect(logs).toContain('Turning off ollama stops and removes its services on open-webui. Their data is kept.');
    expect(sdk.deployments.profiles.set).toHaveBeenCalledWith('dep-1', { profiles: ['gpu'] });
    expect(logs).toContain('Disabled: ollama');
  });

  it.each(['error', 'degraded', 'unhealthy'])('--disable on an app that is %s (not stopped) still confirms', async (status) => {
    // The server applies the change at once on any app that is not stopped.
    const sdk = makeSdk({ selected: ['ollama'], status });
    const p = prompter('false');
    await runProfiles('dep-1', { disable: 'ollama' }, { sdk: asSdk(sdk), prompter: p, isTTY: true });
    expect(p.prompt).toHaveBeenCalledTimes(1);
    expect(sdk.deployments.profiles.set).not.toHaveBeenCalled();
    expect(logs).toContain('Aborted.');
  });

  it('an unchanged set re-applied on an errored app follows the job', async () => {
    const sdk = makeSdk({ selected: ['gpu'], set: { ok: true, changed: false, selected: ['gpu'], enabled: [], disabled: [], jobId: 'job-2' } });
    await runProfiles('dep-1', { enable: 'gpu', noStream: true }, { sdk: asSdk(sdk) });
    expect(sdk.jobs.byId).toHaveBeenCalledWith('job-2');
    expect(logs).toEqual(['Re-applied: gpu', 'Done (completed).']);
  });

  it('--disable declined: nothing is sent', async () => {
    const sdk = makeSdk({ selected: ['ollama'] });
    await runProfiles('dep-1', { disable: 'ollama' }, { sdk: asSdk(sdk), prompter: prompter('false'), isTTY: true });
    expect(sdk.deployments.profiles.set).not.toHaveBeenCalled();
    expect(logs).toContain('Aborted.');
  });

  it('--disable with no terminal and no --yes refuses before sending anything', async () => {
    const sdk = makeSdk({ selected: ['ollama'] });
    await runProfiles('dep-1', { disable: 'ollama' }, { sdk: asSdk(sdk), isTTY: false });
    expect(sdk.deployments.profiles.set).not.toHaveBeenCalled();
    expect(logs.join('\n')).toContain('Re-run with --yes');
    expect(process.exitCode).toBe(1);
  });

  it('--disable --yes, or on a stopped app, needs no confirmation', async () => {
    const p = prompter('false');
    const sdk = makeSdk({ selected: ['ollama'] });
    await runProfiles('dep-1', { disable: 'ollama', yes: true, noStream: true }, { sdk: asSdk(sdk), prompter: p, isTTY: true });
    const stopped = makeSdk({
      selected: ['ollama'],
      running: false,
      set: { ok: true, changed: true, selected: [], enabled: [], disabled: ['ollama'], warnings: ['The app is stopped; the new profiles take effect the next time it starts.'] },
    });
    await runProfiles('dep-1', { disable: 'ollama' }, { sdk: asSdk(stopped), prompter: p, isTTY: true });
    expect(p.prompt).not.toHaveBeenCalled();
    expect(sdk.deployments.profiles.set).toHaveBeenCalledWith('dep-1', { profiles: [] });
    expect(logs).toContain('Now running: no optional profiles');
    expect(logs).toContain('Warning: The app is stopped; the new profiles take effect the next time it starts.');
  });

  it('a key in both --enable and --disable is refused locally', async () => {
    const sdk = makeSdk();
    await runProfiles('dep-1', { enable: 'ollama,gpu', disable: 'gpu' }, { sdk: asSdk(sdk) });
    expect(sdk.deployments.profiles.get).not.toHaveBeenCalled();
    expect(logs.join('\n')).toContain('Cannot both enable and disable: gpu.');
    expect(process.exitCode).toBe(1);
  });

  it('an unchanged set says so', async () => {
    const sdk = makeSdk({ selected: ['gpu'], set: { ok: true, changed: false, selected: ['gpu'], enabled: [], disabled: [] } });
    await runProfiles('dep-1', { enable: 'gpu' }, { sdk: asSdk(sdk) });
    expect(logs).toEqual(['No change: gpu already selected.']);
  });

  it("the server's refusal of an unknown key is reported, exit 1", async () => {
    const err = new HolaApiError("Unknown profile 'ollma'. Declared profiles: ollama, gpu.", 400, { code: 'UNKNOWN_PROFILE' });
    const sdk = makeSdk({ setErr: err });
    await runProfiles('dep-1', { enable: 'ollma' }, { sdk: asSdk(sdk) });
    expect(logs.join('\n')).toContain("Unknown profile 'ollma'");
    expect(process.exitCode).toBe(1);
  });

  it('a failed apply job exits 1 and names the job error', async () => {
    const sdk = makeSdk({ selected: ['ollama'], jobStatus: 'failed' });
    await runProfiles('dep-1', { disable: 'ollama', yes: true, noStream: true }, { sdk: asSdk(sdk) });
    expect(logs.join('\n')).toContain('Job job-1 failed: Could not stop and remove ollama');
    expect(process.exitCode).toBe(1);
  });
});
