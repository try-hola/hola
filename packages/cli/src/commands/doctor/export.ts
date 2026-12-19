// `hola doctor --export <file>` (spec 016, US3, FR-021): a support bundle the
// operator reviews before it is written. Local file only — nothing is uploaded.
//
// The bundle is built from already-measured data (the doctor report, the
// host's `.env` when --host was given, recent failed jobs), then redacted as a
// whole: secret-named config keys lose their values, every secret value learned
// from the config is removed wherever else it appears, and format rules catch
// tokens that were never seen (see @hola/shared redact). Host and container
// logs are deliberately NOT included (spec 016 clarification).

import { promises as fs } from 'fs';

import {
  newRedactionContext,
  redactConfig,
  redactDeep,
  type DiagnosticsReport,
  type McpStatusResponse,
  type RedactionCounts,
} from '@hola/shared';
import type { Prompter } from '../../install/prompter';
import { requireConfirmation } from '../../lib/confirm';

/**
 * What a support file says about MCP: states, counts and reasons only. No URL, issuer, client id, user,
 * actor, target, endpoint or tool name, and no free text from the gateway.
 */
export interface McpBundleSection {
  hostGate: boolean;
  effective: 'on' | 'off';
  operatorSwitch: { state: 'absent' | 'on' | 'off' | 'unreadable'; reason?: 'operator' | 'restore' };
  provider: { state: string; reason?: string };
  exposure: 'private' | 'public';
  route: 'emitted' | 'withheld';
  routeReason?: string;
  settingsProblems: number;
  oauth: 'ready' | 'unavailable' | 'not-offered';
  access?: { state: string; reason?: string };
  gateway?: { state: string; reason?: string; desiredGeneration: number; appliedGeneration: number; route: 'emitted' | 'withheld' };
  counts: McpStatusResponse['counts'];
  tools: { observed: string; longNames: number; reviewsPending: number };
}

/** Pure: copies the whitelisted fields of a status view. */
export function mcpBundleSection(s: McpStatusResponse): McpBundleSection {
  const sw = s.operatorSwitch;
  return {
    hostGate: s.hostGate.enabled,
    effective: s.effective,
    operatorSwitch: sw.state === 'on' || sw.state === 'off' ? { state: sw.state, reason: sw.reason } : { state: sw.state },
    provider: { state: s.provider.state, ...(s.provider.reason ? { reason: s.provider.reason } : {}) },
    exposure: s.exposure.mode,
    route: s.endpoint.route,
    ...(s.endpoint.routeReason ? { routeReason: s.endpoint.routeReason } : {}),
    settingsProblems: s.settingsProblems.length,
    oauth: s.auth.oauth.state,
    ...(s.access ? { access: { state: s.access.state, ...(s.access.reason ? { reason: s.access.reason } : {}) } } : {}),
    ...(s.gateway
      ? { gateway: { state: s.gateway.state, ...(s.gateway.reason ? { reason: s.gateway.reason } : {}), desiredGeneration: s.gateway.desiredGeneration, appliedGeneration: s.gateway.appliedGeneration, route: s.gateway.route } }
      : {}),
    counts: s.counts,
    tools: { observed: s.tools.observed, longNames: s.tools.longNames, reviewsPending: s.tools.reviewsPending },
  };
}

export interface SupportBundle {
  kind: 'hola-support-bundle';
  schemaVersion: 1;
  generatedAt: string;
  cli: { version: string };
  server?: { version: string };
  doctor: DiagnosticsReport;
  config: { keys: string[]; values: Record<string, string> } | null;
  failedJobs: Array<{ id: string; type: string; deploymentId?: string; error?: string; at: string }>;
  /** Present only when the server answered `GET /api/mcp/status`. */
  mcp?: McpBundleSection;
  redactions: RedactionCounts;
}

export interface BundleInput {
  cliVersion: string;
  serverVersion?: string;
  doctor: DiagnosticsReport;
  /** Parsed host `.env`, when read. */
  config?: Record<string, string>;
  failedJobs?: SupportBundle['failedJobs'];
  mcp?: McpStatusResponse;
  /** Secret values known to this process (e.g. HOLA_TOKEN) to remove everywhere. */
  knownSecrets?: string[];
  now?: Date;
}

/** Build and redact a bundle. Pure. */
export function buildSupportBundle(input: BundleInput): SupportBundle {
  let ctx = newRedactionContext(input.knownSecrets ?? []);
  let config: SupportBundle['config'] = null;
  if (input.config) {
    const r = redactConfig(input.config, ctx);
    ctx = r.ctx;
    config = { keys: Object.keys(input.config).sort(), values: r.values };
  }
  const rest = redactDeep(
    {
      doctor: input.doctor,
      failedJobs: input.failedJobs ?? [],
      server: input.serverVersion ? { version: input.serverVersion } : undefined,
      mcp: input.mcp ? mcpBundleSection(input.mcp) : undefined,
    },
    ctx,
  );
  return {
    kind: 'hola-support-bundle',
    schemaVersion: 1,
    generatedAt: (input.now ?? new Date()).toISOString(),
    cli: { version: input.cliVersion },
    ...(rest.server ? { server: rest.server } : {}),
    doctor: rest.doctor,
    config,
    failedJobs: rest.failedJobs,
    ...(rest.mcp ? { mcp: rest.mcp } : {}),
    redactions: { ...ctx.counts },
  };
}

export class ExportRefused extends Error {}

export interface WriteBundleOptions {
  file: string;
  yes?: boolean;
  force?: boolean;
  prompter?: Prompter;
  isTTY?: boolean;
  out?: (line: string) => void;
}

/**
 * Show the bundle, confirm, then write it 0600. Throws `ExportRefused` for an
 * existing file without --force, and the confirmation errors from `confirm.ts`.
 */
export async function writeSupportBundle(bundle: SupportBundle, opts: WriteBundleOptions): Promise<void> {
  const out = opts.out ?? ((l: string) => console.error(l));
  // lstat: a dangling symlink still occupies the name.
  const exists = await fs.lstat(opts.file).then(() => true, () => false);
  if (exists && !opts.force) {
    throw new ExportRefused(`${opts.file} already exists; pass --force to overwrite it`);
  }
  const text = `${JSON.stringify(bundle, null, 2)}\n`;
  out('----- support bundle (review before sharing) -----');
  out(text.trimEnd());
  out('----- end of support bundle -----');
  const total = Object.values(bundle.redactions).reduce((a, b) => a + (b ?? 0), 0);
  out(`${total} value${total === 1 ? '' : 's'} redacted. Nothing is uploaded; you decide whether to share the file.`);
  await requireConfirmation({
    yes: opts.yes,
    action: 'write a support bundle',
    message: `Write this to ${opts.file}?`,
    prompter: opts.prompter,
    isTTY: opts.isTTY,
  });
  // A forced overwrite removes the old entry first: writing into an existing
  // file keeps its mode (often 0644) while the bundle is written, and would
  // follow a symlink to wherever it points. Then always create exclusively, so
  // a file that appeared after the check is never clobbered.
  if (exists) await fs.rm(opts.file, { force: true });
  await fs.writeFile(opts.file, text, { mode: 0o600, flag: 'wx' });
  await fs.chmod(opts.file, 0o600);
  out(`Wrote ${opts.file} (mode 600).`);
}
