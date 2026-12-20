import { parse as parseYAML } from 'yaml';

import type { AppEnvVar, AppMcpEndpoint, McpEndpointResolution, McpInvalidReason, McpSnapshot } from '@hola/shared';
import {
  MCP_CONTRACT_REF,
  MCP_MAX_ENDPOINTS,
  MCP_PARAM_VALUE_PATTERN,
  checkMcpEndpoint,
  isUnusedMcpParamValue,
  mcpEndpoints,
} from '@hola/shared/contracts';
import type { Logger } from '../../lib/logger';

/**
 * The bundle manifest's plural `mcp` block (spec 002, slice 02; D02-1/D02-2/D02-5).
 *
 * Two halves, one per moment:
 *
 * - {@link coerceManifestMcp} runs at publish/catalog time and drops shape
 *   faults with ONE warning each (the agreement's fail-open contract: an
 *   optional, default-off capability never blocks an ordinary install). It
 *   also enforces the rules that need the bundle's own `defaultEnv`: a bearer
 *   `secretEnv` names an `isSecret` entry, a param's `env` names a non-secret
 *   one. It reads only the `isSecret` flag, never a value.
 * - {@link resolveMcpEndpoints} runs at finalize against the compose file and
 *   the app's env, and marks an endpoint `invalid` (never consentable) rather
 *   than failing the finalize.
 *
 * Pure of I/O; the only reader of a stored block is `mcpEndpoints()` in
 * `@hola/shared/contracts`.
 */

type CoerceCtx = { appId?: string; version?: string };

/**
 * Coerce the raw `mcp` block. `undefined` when absent or when nothing
 * survives; never throws. A singular object is not normalized (D02-1).
 */
export function coerceManifestMcp(
  raw: unknown,
  defaultEnv: readonly AppEnvVar[],
  logger?: Logger,
  ctx: CoerceCtx = {},
): AppMcpEndpoint[] | undefined {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw)) {
    logger?.warn('Dropping mcp block: not an array', { ...ctx });
    return undefined;
  }
  if (raw.length > MCP_MAX_ENDPOINTS) {
    logger?.warn('Dropping mcp block: too many endpoints', { ...ctx, count: raw.length, max: MCP_MAX_ENDPOINTS });
    return undefined;
  }

  const env = new Map(defaultEnv.map((e) => [e.key, e]));
  const out: AppMcpEndpoint[] = [];
  const seen = new Set<string>();
  raw.forEach((entry, index) => {
    const checked = checkMcpEndpoint(entry);
    if (!checked.ok) {
      logger?.warn('Dropping mcp endpoint', { ...ctx, index, reason: checked.reason });
      return;
    }
    const endpoint = checked.endpoint;
    if (seen.has(endpoint.id)) {
      logger?.warn('Dropping mcp endpoint: duplicate id, keeping the first', { ...ctx, index, id: endpoint.id });
      return;
    }
    if (endpoint.auth.mode === 'bearer' && env.get(endpoint.auth.secretEnv)?.isSecret !== true) {
      logger?.warn('Dropping mcp endpoint: auth.secretEnv does not name a secret defaultEnv entry', {
        ...ctx,
        index,
        id: endpoint.id,
      });
      return;
    }
    for (const [name, param] of Object.entries(endpoint.params ?? {})) {
      const named = env.get(param.env);
      if (!named || named.isSecret) {
        logger?.warn('Dropping mcp endpoint: a param does not name a non-secret defaultEnv entry', {
          ...ctx,
          index,
          id: endpoint.id,
          param: name,
        });
        return;
      }
    }
    seen.add(endpoint.id);
    out.push(endpoint);
  });
  return out.length > 0 ? out : undefined;
}

/**
 * The endpoints a manifest or draft actually registers: its `mcp` block read
 * through `mcpEndpoints()`, and only when `mcp@1` is accepted. Both halves are
 * required (contracts/mcp-contract.md): a block without `accepts` registers
 * nothing, and neither is repaired.
 */
export function declaredMcpEndpoints(source: { accepts?: readonly string[]; mcp?: unknown }): AppMcpEndpoint[] {
  return source.accepts?.includes(MCP_CONTRACT_REF) ? mcpEndpoints(source.mcp) : [];
}

type ComposeServiceLike = Record<string, unknown>;

function composeServices(compose: string): Record<string, ComposeServiceLike | null> {
  let doc: unknown;
  try {
    // Merge keys resolved, as Compose resolves them (and as every other compose reader here
    // does): a `deploy`, `scale`, `network_mode` or `networks` inherited through `<<: *base`
    // is as real as one written inline.
    doc = parseYAML(compose, { merge: true });
  } catch {
    return {};
  }
  const services = (doc as { services?: unknown } | null)?.services;
  return services && typeof services === 'object' && !Array.isArray(services)
    ? (services as Record<string, ComposeServiceLike | null>)
    : {};
}

/** True unless the service provably runs a single replica. An interpolated count cannot be proven, so it fails closed. */
function mayBeScaled(service: ComposeServiceLike): boolean {
  const deploy = service.deploy;
  const counts: unknown[] = [service.scale];
  if (deploy && typeof deploy === 'object' && !Array.isArray(deploy))
    counts.push((deploy as Record<string, unknown>).replicas);
  return counts.some((c) => {
    if (c === undefined || c === null) return false;
    const n = typeof c === 'number' ? c : typeof c === 'string' && /^\d+$/.test(c.trim()) ? Number(c) : Number.NaN;
    return !(n <= 1);
  });
}

function onDefaultNetwork(service: ComposeServiceLike): boolean {
  const nets = service.networks;
  if (nets === undefined || nets === null) return true;
  if (Array.isArray(nets)) return nets.includes('default');
  if (typeof nets === 'object') return Object.prototype.hasOwnProperty.call(nets, 'default');
  return false;
}

/**
 * Judge every declared endpoint against the compose file and the app's env.
 * Pure. An endpoint is `ok` with its concrete path (placeholders substituted)
 * or `invalid` with the first rule it breaks; nothing is thrown and no value
 * of a secret is read (only whether it is flagged secret and non-empty).
 */
export function resolveMcpEndpoints(
  endpoints: readonly AppMcpEndpoint[],
  compose: string | undefined,
  appEnv: readonly AppEnvVar[],
): Record<string, McpEndpointResolution> {
  const services = compose ? composeServices(compose) : {};
  const env = new Map(appEnv.map((e) => [e.key, e]));
  const out: Record<string, McpEndpointResolution> = {};

  for (const endpoint of endpoints) {
    const invalid = (reason: McpInvalidReason): McpEndpointResolution => ({ status: 'invalid', reason });
    const service = Object.prototype.hasOwnProperty.call(services, endpoint.service)
      ? services[endpoint.service]
      : undefined;
    if (!service || typeof service !== 'object') {
      out[endpoint.id] = invalid('service-missing');
      continue;
    }
    if (mayBeScaled(service)) {
      out[endpoint.id] = invalid('multi-replica');
      continue;
    }
    if (service.network_mode !== undefined && service.network_mode !== null) {
      out[endpoint.id] = invalid('network-mode');
      continue;
    }
    if (!onDefaultNetwork(service)) {
      out[endpoint.id] = invalid('not-on-default-network');
      continue;
    }
    if (endpoint.auth.mode === 'bearer') {
      const secret = env.get(endpoint.auth.secretEnv);
      if (!secret || !secret.isSecret) {
        out[endpoint.id] = invalid('secret-not-declared');
        continue;
      }
      if (secret.value.trim() === '') {
        out[endpoint.id] = invalid('secret-empty');
        continue;
      }
    }
    let path = endpoint.path;
    let reason: McpInvalidReason | undefined;
    let unusedSetting: string | undefined;
    for (const [name, param] of Object.entries(endpoint.params ?? {})) {
      const named = env.get(param.env);
      if (!named || named.isSecret) {
        reason = 'param-not-declared';
        break;
      }
      if (isUnusedMcpParamValue(named)) {
        unusedSetting ??= param.env;
        continue;
      }
      if (!MCP_PARAM_VALUE_PATTERN.test(named.value)) {
        reason = 'param-value-invalid';
        break;
      }
      path = path.split(`{${name}}`).join(named.value);
    }
    // A fault in any param wins over an unused one: only an endpoint with nothing wrong reads `unused`.
    out[endpoint.id] = reason
      ? invalid(reason)
      : unusedSetting
        ? { status: 'unused', setting: unusedSetting }
        : { status: 'ok', path };
  }
  return out;
}

/** What a consent freezes, or `undefined` for an endpoint whose resolution is not `ok`. Names and numbers only. */
export function mcpSnapshot(
  endpoint: AppMcpEndpoint,
  resolution: McpEndpointResolution | undefined,
): McpSnapshot | undefined {
  if (resolution?.status !== 'ok') return undefined;
  const snapshot: McpSnapshot = {
    service: endpoint.service,
    port: endpoint.port,
    path: resolution.path,
    authMode: endpoint.auth.mode,
  };
  if (endpoint.auth.mode === 'bearer') snapshot.secretEnv = endpoint.auth.secretEnv;
  return snapshot;
}

/** Two snapshots are equal iff every field is equal; anything else is a widening (D02-3). Absent never equals anything. */
export function sameMcpSnapshot(a: McpSnapshot | undefined, b: McpSnapshot | undefined): boolean {
  if (!a || !b) return false;
  return (
    a.service === b.service &&
    a.port === b.port &&
    a.path === b.path &&
    a.authMode === b.authMode &&
    (a.secretEnv ?? null) === (b.secretEnv ?? null)
  );
}

/**
 * The endpoints a spec declares and how each is judged against its compose and env: the one rule behind
 * finalize and behind a later edit of a bound setting, so the two cannot drift. `resolution` is absent
 * when nothing is declared.
 */
export function resolveSpecMcp(spec: {
  accepts?: readonly string[];
  mcp?: unknown;
  composeOverride?: string;
  appEnv: readonly AppEnvVar[];
}): { declared: AppMcpEndpoint[]; resolution?: Record<string, McpEndpointResolution> } {
  const declared = declaredMcpEndpoints(spec);
  return declared.length
    ? { declared, resolution: resolveMcpEndpoints(declared, spec.composeOverride, spec.appEnv) }
    : { declared };
}

/** The env keys an endpoint's judgement reads: each param's env and a bearer endpoint's secret. */
export function mcpBoundEnvKeys(endpoints: readonly AppMcpEndpoint[]): Set<string> {
  const keys = new Set<string>();
  for (const endpoint of endpoints) {
    for (const param of Object.values(endpoint.params ?? {})) keys.add(param.env);
    if (endpoint.auth.mode === 'bearer') keys.add(endpoint.auth.secretEnv);
  }
  return keys;
}

/** The param-bound env keys among `keys` whose value in `env` is outside the placeholder grammar. Keys only, never values. */
export function invalidMcpParamKeys(
  endpoints: readonly AppMcpEndpoint[],
  env: readonly AppEnvVar[],
  keys: ReadonlySet<string>,
): string[] {
  const byKey = new Map(env.map((e) => [e.key, e]));
  const bad = new Set<string>();
  for (const endpoint of endpoints) {
    for (const param of Object.values(endpoint.params ?? {})) {
      if (!keys.has(param.env)) continue;
      const row = byKey.get(param.env);
      if (row && !row.isSecret && !isUnusedMcpParamValue(row) && !MCP_PARAM_VALUE_PATTERN.test(row.value))
        bad.add(param.env);
    }
  }
  return [...bad].sort();
}

/** Two resolutions are the same judgement when every endpoint resolves to the same status, path and reason. */
export function sameMcpResolution(
  a: Record<string, McpEndpointResolution> | undefined,
  b: Record<string, McpEndpointResolution> | undefined,
): boolean {
  return JSON.stringify(a ?? {}) === JSON.stringify(b ?? {});
}
