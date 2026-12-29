import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HolaSdk } from '@hola/sdk';

import { runInstall } from '../commands/install/install';

// A refused preflight says why in every output mode. `--json` silences the per-check lines that
// text mode prints, so the error document has to carry the reasons itself.
const INSTANCE = "'fixture-a' is already installed as 'fixture-a' and follows 'stable'. This app is single-instance.";
const CHECKS = [
  { name: 'disk', status: 'warn', detail: '1.9GB free' },
  { name: 'instance', status: 'fail', detail: INSTANCE },
];

function makeSdk() {
  return {
    drafts: {
      create: vi.fn(async () => ({ draftId: 'd1' })),
      byId: vi.fn(async () => ({ draftId: 'd1', appEnv: [] })),
      update: vi.fn(async () => ({ ok: true })),
      validate: vi.fn(async () => ({ ok: true, errors: [], warnings: [] })),
      preflight: vi.fn(async () => ({ ok: false, checks: CHECKS })),
      finalize: vi.fn(async () => ({ spec: {}, checksum: 'x' })),
    },
    deployments: { create: vi.fn(async () => ({ deploymentId: 'dep1', releaseId: 'r1', jobId: 'j1' })) },
    jobs: { byId: vi.fn(async () => ({ status: 'completed' })) },
  };
}

async function install(opts: { json?: boolean; strict?: boolean }) {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const log = vi.spyOn(console, 'log').mockImplementation((m: unknown) => void stdout.push(String(m)));
  const err = vi.spyOn(console, 'error').mockImplementation((m: unknown) => void stderr.push(String(m)));
  const sdk = makeSdk();
  try {
    expect(
      await runInstall('fixture-a', { noStream: true, ...opts }, { sdk: sdk as unknown as HolaSdk }),
    ).toBeUndefined();
  } finally {
    log.mockRestore();
    err.mockRestore();
  }
  expect(sdk.drafts.finalize).not.toHaveBeenCalled();
  expect(sdk.deployments.create).not.toHaveBeenCalled();
  expect(process.exitCode).toBe(1);
  return { stdout, stderr };
}

describe('install: a failed preflight', () => {
  beforeEach(() => {
    process.exitCode = 0;
  });
  afterEach(() => {
    process.exitCode = 0;
  });

  it('names the blocking checks in the --json error document', async () => {
    const { stdout } = await install({ json: true });
    expect(stdout).toHaveLength(1);
    expect(JSON.parse(stdout[0]!)).toEqual({
      error: {
        code: 'PREFLIGHT_FAILED',
        message: `Preflight failed: instance: ${INSTANCE}`,
        // A warning does not block a non-strict install, so it is not a reason.
        details: { checks: [CHECKS[1]] },
      },
    });
  });

  it('names them on stderr in text mode, after the check lines on stdout', async () => {
    const { stdout, stderr } = await install({});
    expect(stdout).toContain(`  fail: instance — ${INSTANCE}`);
    expect(stderr).toEqual([`Preflight failed: instance: ${INSTANCE}`]);
  });

  it('counts a warning as a reason under --strict', async () => {
    const { stdout } = await install({ json: true, strict: true });
    const doc = JSON.parse(stdout[0]!) as { error: { message: string; details: { checks: unknown[] } } };
    expect(doc.error.details.checks).toEqual(CHECKS);
    expect(doc.error.message).toBe(`Preflight failed: disk: 1.9GB free; instance: ${INSTANCE}`);
  });
});
