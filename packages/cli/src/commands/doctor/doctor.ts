// `hola doctor [--host <ssh>] [--dir <path>] [--json] [--export <file> [--yes] [--force]]`
// (spec 016, US3; contracts/cli-commands.md).
//
// One report, three sources, merged:
//   - client checks from this machine (config, DNS, trusted reachability);
//   - the server's measured diagnostics (`GET /api/system/diagnostics`);
//   - with --host, the host's requirements read over SSH (the same probe
//     bootstrap uses) plus the stack's container states.
// Everything printed or exported is redacted. Exit 1 when any check fails.

import { lookup as dnsLookup } from 'dns/promises';

import { HolaSdk } from '@hola/sdk';
import {
  isSecretKey,
  newRedactionContext,
  overallStatus,
  redactDeep,
  type DiagnosticCheck,
  type DiagnosticsReport,
  type Job,
  type McpStatusResponse,
} from '@hola/shared';

import type { Prompter } from '../../install/prompter';
import { ConfirmationDeclined, ConfirmationRefused } from '../../lib/confirm';
import { evaluateHostPreflight, hostRequirementsProbe, parseHostProbe } from '../../lib/host-preflight';
import { systemRunner, type Runner } from '../../lib/runner';
import { shq } from '../../lib/shell-quote';
import { colors } from '../../lib/ui';
import { CLI_VERSION } from '../../version';
import { clientChecks, hostChecksFrom, serverReportFailure } from './client-checks';
import { buildSupportBundle, ExportRefused, writeSupportBundle } from './export';

export const DEFAULT_DIR = '/opt/hola';
const HOST_STEP_TIMEOUT_MS = 30_000;

export interface DoctorOptions {
  host?: string;
  dir?: string;
  json?: boolean;
  export?: string;
  yes?: boolean;
  force?: boolean;
}

export interface DoctorDeps {
  sdk?: HolaSdk;
  runner?: Runner;
  env?: NodeJS.ProcessEnv;
  lookup?: (host: string) => Promise<string[]>;
  prompter?: Prompter;
  isTTY?: boolean;
  out?: (line: string) => void;
  err?: (line: string) => void;
  now?: () => Date;
}

/** The remote probe: tools, permissions, requirements, install presence, container states. */
export function doctorHostProbe(dir: string): string {
  const q = shq(dir);
  return [
    'for c in docker curl tar; do command -v "$c" >/dev/null 2>&1 && echo "$c=ok" || echo "$c=missing"; done',
    'docker compose version >/dev/null 2>&1 && echo compose=ok || echo compose=missing',
    'docker ps >/dev/null 2>&1 && echo dockerperm=ok || echo dockerperm=fail',
    `[ -f ${q}/.env ] && echo install=present || echo install=absent`,
    hostRequirementsProbe(q),
    `(cd ${q} 2>/dev/null && docker compose ps -a --format '{{.Service}} {{.State}}' 2>/dev/null | sed 's/^/svc /')`,
  ].join('; ');
}

/** Container states from the probe's `svc <service> <state>` lines. */
export function stackCheck(stdout: string, host: string, dir: string, installPresent: boolean): DiagnosticCheck {
  if (!installPresent) {
    return {
      id: 'host-stack', area: 'health', status: 'fail', summary: `${host}: no Hola install in ${dir}`,
      action: `Install with: hola bootstrap --host ${host}${dir === DEFAULT_DIR ? '' : ` --dir ${dir}`}`,
    };
  }
  const svcs = stdout.split('\n').map((l) => l.trim()).filter((l) => l.startsWith('svc ')).map((l) => {
    const [, name, state] = l.split(/\s+/);
    return { name: name ?? '?', state: state ?? 'unknown' };
  });
  if (svcs.length === 0) {
    return {
      id: 'host-stack', area: 'health', status: 'fail', summary: `${host}: the Hola stack has no containers`,
      action: `Start it on the host: cd ${dir} && docker compose up -d`,
    };
  }
  // One-shot init containers exit by design.
  const down = svcs.filter((s) => s.state !== 'running' && !s.name.endsWith('-init'));
  if (down.length) {
    return {
      id: 'host-stack', area: 'health', status: 'fail',
      summary: `${host}: ${down.length} platform container${down.length === 1 ? ' is' : 's are'} not running`,
      evidence: down.map((s) => `${s.name}=${s.state}`).join(', '),
      action: `Inspect on the host: cd ${dir} && docker compose logs ${down[0]!.name}`,
    };
  }
  return { id: 'host-stack', area: 'health', status: 'pass', summary: `${host}: ${svcs.length} platform containers running` };
}

async function hostChecks(host: string, dir: string, runner: Runner): Promise<{ checks: DiagnosticCheck[]; config?: Record<string, string> }> {
  const r = await runner.ssh(host, doctorHostProbe(dir), { timeoutMs: HOST_STEP_TIMEOUT_MS });
  if (r.timedOut || r.code === 255) {
    return {
      checks: [{
        id: 'host-ssh', area: 'host', status: 'fail', summary: `Could not reach ${host} over SSH`,
        evidence: r.timedOut ? `timed out after ${HOST_STEP_TIMEOUT_MS / 1000}s` : r.stderr.trim().split('\n').pop(),
        action: `Check you can run: ssh ${host} true`,
      }],
    };
  }
  const p = parseHostProbe(r.stdout);
  const installPresent = p.install === 'present';
  // Read the install's own .env for the auth mode (and, for --export, the
  // config section — redacted before anything leaves this function's caller).
  let config: Record<string, string> | undefined;
  if (installPresent) {
    const env = await runner.ssh(host, `cat ${shq(dir)}/.env`, { timeoutMs: HOST_STEP_TIMEOUT_MS });
    if (env.code === 0) config = parseDotenv(env.stdout);
  }
  const results = evaluateHostPreflight(p, {
    authMode: (config?.HOLA_AUTH_MODE ?? 'authentik') === 'authentik' ? 'sso' : 'none',
    freshInstall: false,
    dir,
  });
  return { checks: [...hostChecksFrom(results, host), stackCheck(r.stdout, host, dir, installPresent)], config };
}

export function parseDotenv(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of text.split('\n')) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(raw);
    if (!m) continue;
    let v = m[2]!.trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    out[m[1]!] = v;
  }
  return out;
}

const LABEL: Record<DiagnosticCheck['status'], string> = { pass: 'PASS', warn: 'WARN', fail: 'FAIL', unknown: 'UNKNOWN' };

export function renderReport(report: DiagnosticsReport): string[] {
  const color = { pass: colors.green, warn: colors.yellow, fail: colors.red, unknown: colors.dim };
  const lines: string[] = [];
  const areas = [...new Set(report.checks.map((c) => c.area))];
  for (const area of areas) {
    lines.push(colors.bold(area));
    for (const c of report.checks.filter((x) => x.area === area)) {
      lines.push(`  ${color[c.status](LABEL[c.status].padEnd(7))} ${c.summary}`);
      if (c.evidence) lines.push(`          ${colors.dim(c.evidence)}`);
      if (c.action && c.status !== 'pass') lines.push(`          → ${c.action}`);
    }
  }
  const n = (s: DiagnosticCheck['status']) => report.checks.filter((c) => c.status === s).length;
  lines.push('');
  lines.push(`Overall: ${LABEL[report.overall]} (${n('pass')} pass, ${n('warn')} warn, ${n('fail')} fail, ${n('unknown')} unknown)`);
  return lines;
}

export async function runDoctor(opts: DoctorOptions, deps: DoctorDeps = {}): Promise<DiagnosticsReport | undefined> {
  const env = deps.env ?? process.env;
  const out = deps.out ?? ((l: string) => console.log(l));
  const err = deps.err ?? ((l: string) => console.error(l));
  const now = deps.now ? deps.now() : new Date();
  const sdk = deps.sdk ?? new HolaSdk();
  const lookup = deps.lookup ?? (async (h: string) => (await dnsLookup(h, { all: true })).map((a) => a.address));

  const checks: DiagnosticCheck[] = [{ id: 'cli-version', area: 'cli', status: 'pass', summary: `hola CLI ${CLI_VERSION}` }];
  const client = await clientChecks({ env, lookup, ping: async () => { await sdk.system.status(); return { ok: true }; } });
  checks.push(...client);

  let serverVersion: string | undefined;
  let failedJobs: Job[] = [];
  let mcp: McpStatusResponse | undefined;
  const reachable = !client.some((c) => (c.id === 'cli-api' || c.id === 'cli-dns' || c.id === 'cli-config') && c.status === 'fail');
  if (reachable) {
    try {
      const server = (await sdk.system.diagnostics()) as DiagnosticsReport;
      serverVersion = server.version;
      checks.push(...server.checks);
    } catch (e) {
      checks.push(serverReportFailure(e));
    }
    if (opts.export) {
      try {
        const jobs = await sdk.jobs.list({ status: 'failed', limit: 20 });
        failedJobs = jobs.items ?? [];
      } catch {
        // The doctor report already says whether the API answered.
      }
      try {
        mcp = await sdk.mcp.status();
      } catch {
        // Not signed in as a manager, or MCP not installed: the bundle simply has no MCP section.
      }
    }
  }

  let config: Record<string, string> | undefined;
  if (opts.host) {
    const runner = deps.runner ?? systemRunner();
    const h = await hostChecks(opts.host, opts.dir ?? DEFAULT_DIR, runner);
    checks.push(...h.checks);
    config = h.config;
  }

  // The token in use is a known secret everywhere in the output.
  // Same key rule as the support bundle, so a value the export would remove is
  // never printed either (e.g. AUTHENTIK_PG_PASS).
  const ctx = newRedactionContext([env.HOLA_TOKEN ?? '', ...Object.entries(config ?? {}).filter(([k]) => isSecretKey(k)).map(([, v]) => v)]);
  const redacted = redactDeep(checks, ctx);
  const report: DiagnosticsReport = { generatedAt: now.toISOString(), version: CLI_VERSION, checks: redacted, overall: overallStatus(redacted) };

  if (opts.json && !opts.export) out(JSON.stringify(report, null, 2));
  else if (!opts.json) for (const l of renderReport(report)) out(l);

  if (report.overall === 'fail') process.exitCode = 1;

  if (opts.export) {
    const bundle = buildSupportBundle({
      cliVersion: CLI_VERSION,
      serverVersion,
      doctor: report,
      config,
      ...(mcp ? { mcp } : {}),
      failedJobs: failedJobs.map((j) => ({ id: j.id, type: j.type, deploymentId: j.deploymentId, error: j.error, at: j.finishedAt ?? j.startedAt })),
      knownSecrets: [env.HOLA_TOKEN ?? ''],
      now,
    });
    try {
      await writeSupportBundle(bundle, { file: opts.export, yes: opts.yes, force: opts.force, prompter: deps.prompter, isTTY: deps.isTTY, out: err });
      if (opts.json) out(JSON.stringify({ written: opts.export, overall: report.overall }, null, 2));
    } catch (e) {
      if (e instanceof ExportRefused || e instanceof ConfirmationRefused || e instanceof ConfirmationDeclined) {
        const code = e instanceof ExportRefused ? 'FILE_EXISTS' : e instanceof ConfirmationRefused ? 'CONFIRMATION_REQUIRED' : 'ABORTED';
        err(opts.json ? JSON.stringify({ error: { code, message: e.message } }) : e.message);
        process.exitCode = 1;
      } else {
        throw e;
      }
    }
  }
  return report;
}
