import { describe, expect, it } from 'vitest';

import { sshNonInteractiveArgs, systemRunner } from '../lib/runner';

describe('runner timeout (spec 016, #617)', () => {
  it('kills a command that outlives timeoutMs and reports code 124', async () => {
    const started = Date.now();
    const r = await systemRunner().local('sleep', ['5'], { timeoutMs: 200 });
    expect(r.timedOut).toBe(true);
    expect(r.code).toBe(124);
    expect(Date.now() - started).toBeLessThan(4000);
  });

  it('leaves a command that finishes in time alone', async () => {
    const r = await systemRunner().local('sh', ['-c', 'echo ok'], { timeoutMs: 5000 });
    expect(r.timedOut).toBeUndefined();
    expect(r.code).toBe(0);
    expect(r.stdout.trim()).toBe('ok');
  });

  it('runs ssh in batch mode without a terminal', () => {
    expect(sshNonInteractiveArgs(false)).toEqual(['-o', 'BatchMode=yes']);
    expect(sshNonInteractiveArgs(true)).toEqual([]);
  });
});
