import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');

interface CaptureLib {
  buildMasks(o: { ip?: string; alias?: string; secrets?: string[] }): [string, string][];
  maskText(t: string, m: [string, string][]): string;
  parseTranscript(t: string): { t: number; line: string }[];
  replaySchedule(e: { t: number; line: string }[], seconds?: number): { at: number; line: string }[];
  replayHtml(s: { at: number; line: string }[], title?: string): string;
  demoLengthProblem(s: number, min?: number, max?: number): string | null;
  SCENES: readonly [string, number][];
  GIF_MAX_SECONDS: number;
}
// bin/lib/capture.mjs is plain JavaScript outside this package; load it without type resolution.
const libPath = join(root, 'bin/lib/capture.mjs');
const cap = (await import(libPath)) as CaptureLib;

describe('capture library (bin/lib/capture.mjs)', () => {
  const ip = ['10', '20', '30', '40'].join('.');

  test('masks the VM address, its sslip.io names (dotted and dashed), the alias and known secrets', () => {
    const m = cap.buildMasks({ ip, alias: 'hola-vm-4242', secrets: ['Zk3pQ9vL2mXa'] });
    const text = `https://apps.${ip}.sslip.io and https://auth.10-20-30-40.sslip.io from ${ip} via hola-vm-4242 key Zk3pQ9vL2mXa`;
    expect(cap.maskText(text, m)).toBe('https://apps.hola.example and https://auth.hola.example from 192.0.2.10 via hola-host key [redacted]');
  });

  test('short secrets are not used as masks (they would rewrite ordinary words)', () => {
    expect(cap.buildMasks({ secrets: ['abc'] })).toEqual([]);
  });

  test('the transcript replay keeps order and compresses the timeline', () => {
    const ev = cap.parseTranscript('0\tstart\n10\tmiddle\ncontinued\n40\tdone\n');
    expect(ev).toEqual([
      { t: 0, line: 'start' },
      { t: 10, line: 'middle' },
      { t: 10, line: 'continued' },
      { t: 40, line: 'done' },
    ]);
    const s = cap.replaySchedule(ev, 20);
    expect(s.map((x) => x.at)).toEqual([0, 5000, 5000, 20000]);
    expect(cap.replayHtml(s)).toContain('[20000,"done"]');
    // A transcript line can never close the replay's own script element or inject markup.
    const html = cap.replayHtml([{ at: 0, line: '</script><img src=x>' }]);
    expect(html).toContain('&lt;/script&gt;&lt;img src=x&gt;');
    expect(html.match(/<\/script>/g)?.length).toBe(1);
  });

  test('the demo plan fits 2–3 minutes and the length check fails closed', () => {
    const planned = cap.SCENES.reduce((a, [, s]) => a + s, 0);
    expect(planned).toBeGreaterThanOrEqual(120);
    expect(planned).toBeLessThanOrEqual(180);
    expect(cap.SCENES.map(([n]) => n)).toEqual(['install', 'sign-in', 'apps', 'catalog', 'homepage', 'dozzle', 'backrest']);
    expect(cap.demoLengthProblem(150)).toBeNull();
    expect(cap.demoLengthProblem(90)).toContain('shorter');
    expect(cap.demoLengthProblem(200)).toContain('longer');
    expect(cap.demoLengthProblem(Number.NaN)).toContain('shorter');
    expect(cap.GIF_MAX_SECONDS).toBe(30);
  });
});

describe('bin/vm-capture --dry-run with the real sanitization check', () => {
  test('writes the full output, passes sanitization, and says it is not evidence', () => {
    const out = join(mkdtempSync(join(tmpdir(), 'capture-')), 'out');
    const priv = mkdtempSync(join(tmpdir(), 'capture-env-'));
    const r = spawnSync('bash', [join(root, 'bin/vm-capture'), '--release', 'cli-v0.11.0-rc.18', '--dry-run', '--out', out], {
      encoding: 'utf8',
      env: { ...process.env, TMPDIR: priv, VM_AUDIT_LOG: join(priv, 'audit.log'), VM_STATE_FILE: join(priv, 'state'), MCP_ENV_FILE: join(priv, 'none.env') },
    });
    expect({ status: r.status, stdout: r.stdout }).toEqual({ status: 0, stdout: expect.stringContaining('dry run, not evidence of a capture') });
    expect(readFileSync(join(out, 'SANITIZE.txt'), 'utf8')).toContain('PASS: 0 finding(s)');
    expect(JSON.parse(readFileSync(join(out, 'manifest.json'), 'utf8')).dryRun).toBe(true);
    expect(existsSync(join(out, 'UNSANITIZED'))).toBe(false);
  });
});
