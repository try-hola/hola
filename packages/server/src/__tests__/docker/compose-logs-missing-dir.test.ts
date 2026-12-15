/**
 * Spec 016 (#618): logs for a deployment whose runtime directory was never
 * created. A fake `docker` on PATH records whether it was spawned at all.
 */
import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { RealDockerService } from '../../services/core/docker';

let root: string;
let origPath: string | undefined;
let errors: string[];
let spies: Array<{ mockRestore: () => void }>;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'hola-logs-'));
  const bin = join(root, 'bin');
  mkdirSync(bin);
  writeFileSync(
    join(bin, 'docker'),
    `#!/bin/sh\ntouch '${join(root, 'spawned')}'\necho '2026-12-15T00:00:00.000000000Z app-1  | hello'\n`,
    { mode: 0o755 },
  );
  origPath = process.env.PATH;
  process.env.PATH = `${bin}:${origPath}`;
  errors = [];
  spies = (['error', 'warn'] as const).map((m) =>
    spyOn(console, m).mockImplementation((...a: unknown[]) => { errors.push(a.map(String).join(' ')); }),
  );
});

afterEach(() => {
  for (const s of spies) s.mockRestore();
  if (origPath !== undefined) process.env.PATH = origPath;
  rmSync(root, { recursive: true, force: true });
});

describe('RealDockerService.composeLogs with no runtime directory (#618)', () => {
  test('returns an empty snapshot without spawning docker or logging an error', async () => {
    const r = await new RealDockerService().composeLogs(join(root, 'never-created'), 'hola-dep1');
    expect(r).toEqual({ entries: [], hasMore: false });
    expect(existsSync(join(root, 'spawned'))).toBe(false);
    expect(errors.join('\n')).not.toContain('Failed to get compose project logs');
  });

  test('still reads logs when the project exists', async () => {
    const project = join(root, 'p');
    mkdirSync(project);
    writeFileSync(join(project, 'docker-compose.yml'), 'services: {}\n');
    const r = await new RealDockerService().composeLogs(project, 'hola-dep1');
    expect(existsSync(join(root, 'spawned'))).toBe(true);
    expect(r.entries.length).toBe(1);
  });
});
