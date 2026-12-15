import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { ArchRow, AuditSummary, Dependencies, Unverified } from './types';

/** CLI targets (`for t in …`) and image platforms (`platforms:`) from cli-release.yml. */
export function parseArchitectures(workflow: string, testedArchs: readonly string[] = []): ArchRow[] {
  const rows: ArchRow[] = [];
  const m = /for t in ([a-z0-9 -]+); do/.exec(workflow);
  if (!m) throw new Error('cli-release.yml: no "for t in …" CLI target list found');
  const tested = (a: string) => testedArchs.includes(a);
  for (const t of m[1]!.trim().split(/\s+/)) rows.push({ artifact: 'cli', target: t, built: true, tested: tested(t) });
  const platforms: string[][] = [];
  for (const pm of workflow.matchAll(/platforms:\s*([a-z0-9/,]+)/g)) platforms.push(pm[1]!.split(','));
  if (platforms.length < 2) throw new Error('cli-release.yml: expected server and web image platforms');
  const [server, web] = platforms;
  for (const p of server!) rows.push({ artifact: 'server-image', target: p, built: true, tested: tested(p) });
  for (const p of web!) rows.push({ artifact: 'web-image', target: p, built: true, tested: tested(p) });
  return rows;
}

export async function runAudit(cwd: string, now: string): Promise<AuditSummary | Unverified> {
  try {
    const proc = Bun.spawn(['bun', 'audit'], { cwd, stdout: 'pipe', stderr: 'pipe' });
    const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
    // eslint-disable-next-line no-control-regex
    const text = (out + '\n' + err).replace(/\u001b\[[0-9;]*m/g, '').trim();
    const total = text.split('\n').filter((l) => /vulnerabilit/.test(l)).at(-1);
    const last = total ?? text.split('\n').filter(Boolean).slice(-1).join(' | ');
    return { exitCode: code, summary: last || '(no output)', ranAt: now };
  } catch (e) {
    return { status: 'unverified', error: (e as Error).message, at: now };
  }
}

function lineOf(file: string, needle: RegExp): number {
  const lines = readFileSync(file, 'utf8').split('\n');
  const i = lines.findIndex((l) => needle.test(l));
  return i < 0 ? 0 : i + 1;
}

export async function readDependencies(root: string, bunVersion: string, now: string, auditFn = runAudit): Promise<Dependencies> {
  void bunVersion;
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { packageManager?: string };
  const pinned = readFileSync(join(root, '.bun-version'), 'utf8').trim();
  const ops = join(root, 'docs/OPERATIONS.md');
  const opsLine = lineOf(ops, /Docker Compose v2/);
  const workspace: Dependencies['workspace'] = [];
  const { readdirSync } = await import('node:fs');
  for (const d of readdirSync(join(root, 'packages')).sort()) {
    try {
      const p = JSON.parse(readFileSync(join(root, 'packages', d, 'package.json'), 'utf8')) as { name: string; version: string; private?: boolean };
      workspace.push({ name: p.name, version: p.version, private: p.private === true });
    } catch {
      /* not a package directory */
    }
  }
  return {
    bun: { pinned, packageManager: pkg.packageManager ?? 'unspecified' },
    node: 'not pinned (test:web and test:cli run via npx vitest on the host Node)',
    docker: { documented: 'Docker Engine required; no minimum version documented', source: `docs/OPERATIONS.md:${opsLine}` },
    compose: { documented: 'Docker Compose v2 plugin required; no minimum version documented', source: `docs/OPERATIONS.md:${opsLine}` },
    workspace,
    audit: await auditFn(root, now),
  };
}
