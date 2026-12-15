import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HolaSdk } from '@hola/sdk';

import { runRefresh } from '../commands/refresh/refresh';

const sdkWith = (sources: Array<{ id: string; name: string; ok: boolean; error?: string }>) => ({
  catalog: { refresh: vi.fn(async () => ({ success: true, timestamp: 't', sources })) },
});

describe('hola refresh (spec 016, #615)', () => {
  let logs: string[];
  let errs: string[];
  beforeEach(() => {
    process.exitCode = 0;
    logs = [];
    errs = [];
    vi.spyOn(console, 'log').mockImplementation((m?: unknown) => { logs.push(String(m)); });
    vi.spyOn(console, 'error').mockImplementation((m?: unknown) => { errs.push(String(m)); });
  });
  afterEach(() => { vi.restoreAllMocks(); process.exitCode = 0; });

  it('force-refreshes and lists every source', async () => {
    const sdk = sdkWith([{ id: 'hola', name: 'Hola', ok: true }, { id: 'myorg', name: 'My org', ok: true }]);
    await runRefresh({}, { sdk: sdk as unknown as HolaSdk });
    expect(sdk.catalog.refresh).toHaveBeenCalledWith(true);
    expect(logs).toEqual(['✔ hola (Hola)', '✔ myorg (My org)']);
    expect(process.exitCode).toBe(0);
  });

  it('exits 1 and names the error when a source fails', async () => {
    const sdk = sdkWith([{ id: 'hola', name: 'Hola', ok: true }, { id: 'myorg', name: 'My org', ok: false, error: 'HTTP 503' }]);
    await runRefresh({}, { sdk: sdk as unknown as HolaSdk });
    expect(errs[0]).toBe('✖ myorg (My org): HTTP 503');
    expect(process.exitCode).toBe(1);
  });

  it('--source judges only that source', async () => {
    const sdk = sdkWith([{ id: 'hola', name: 'Hola', ok: true }, { id: 'myorg', name: 'My org', ok: false, error: 'x' }]);
    await runRefresh({ source: 'hola' }, { sdk: sdk as unknown as HolaSdk });
    expect(logs).toEqual(['✔ hola (Hola)']);
    expect(process.exitCode).toBe(0);
  });

  it('--source with an unknown id exits 1 and lists the known ones', async () => {
    const sdk = sdkWith([{ id: 'hola', name: 'Hola', ok: true }]);
    await runRefresh({ source: 'nope' }, { sdk: sdk as unknown as HolaSdk });
    expect(errs[0]).toBe("Unknown catalog source 'nope'. Known: hola");
    expect(process.exitCode).toBe(1);
  });

  it('--json prints one document', async () => {
    const sdk = sdkWith([{ id: 'hola', name: 'Hola', ok: true }]);
    await runRefresh({ json: true }, { sdk: sdk as unknown as HolaSdk });
    expect(JSON.parse(logs.join('\n')).sources).toEqual([{ id: 'hola', name: 'Hola', ok: true }]);
  });

  it('never prints credentials a source error echoed, in text or JSON (review of spec 016)', async () => {
    const error = 'GET https://robot:s3cr3t-pa55word@git.example.test/catalog.json failed: HTTP 401';
    for (const json of [false, true]) {
      logs = []; errs = [];
      await runRefresh({ json }, { sdk: sdkWith([{ id: 'private', name: 'Private', ok: false, error }]) as unknown as HolaSdk });
      const all = [...logs, ...errs].join('\n');
      expect(all).not.toContain('s3cr3t-pa55word');
      expect(all).toContain('git.example.test');
      expect(process.exitCode).toBe(1);
    }
  });
});
