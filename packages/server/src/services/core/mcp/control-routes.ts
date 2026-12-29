/**
 * The MCP control-plane routes (spec 002, slice 05; contracts/mcp-control-api.md).
 *
 * `server.ts` hands every `/api/mcp/*` request here. The capability each route needs is decided
 * earlier, in `getRequiredCapability`; this file only validates the request, calls the services and
 * answers. Nothing is built from upstream text, nothing sent by the client is echoed back, and a
 * token or credential value appears only in the two token responses and never in a log, an audit
 * line, an event or an error.
 */
import type {
  McpAuditAction,
  McpProfileGrant,
  McpProviderUpdate,
  McpProviderUpdateResponse,
  McpReconcileResponse,
  McpStatusResponse,
  McpTargetRow,
  McpToolScope,
} from '@hola/shared';

import { decodePathSegment } from '../../../middleware/error-mapping';
import type { DeploymentService } from '../deployment';
import type { McpAggregationService } from '../mcp-aggregation';
import { McpAccessError } from './access-store';
import { composeMcpStatus, composeMcpTargets, EMPTY_TOOL_SUMMARY, type McpEndpointRow } from './status';
import { readDecisionPage } from './audit-log';
import { buildClientSetup } from './client-setup';
import {
  MCP_PROFILE_ID,
  MCP_TOKEN_ID,
  MCP_TOOL_NAME,
  resolveMcpAuthContainer,
  type McpRuntime,
  type McpSetEnabledResult,
} from './types';

export interface McpControlServices {
  mcpRuntime: McpRuntime;
  mcp: McpAggregationService;
  deployments: DeploymentService;
}

export interface McpControlContext {
  req: Request;
  url: URL;
  services: McpControlServices;
  env: NodeJS.ProcessEnv;
  /** The control-plane principal as grant history records it. */
  actor: string | undefined;
  json: (data: unknown, init?: ResponseInit) => Response;
  fail: (error: unknown) => Response;
  now?: () => Date;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NOT_INSTALLED_ACTION = 'Set HOLA_MCP_ENABLED=true, add `mcp` to COMPOSE_PROFILES, run `hola update`';

const bad = (message: string): McpAccessError => new McpAccessError('VALIDATION_ERROR', message, 400);

/** Machine reason for an audit line from a coded error: `MCP_PUBLIC_REFUSED` → `mcp-public-refused`. */
const reasonOf = (error: unknown): string | undefined => {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' ? code.toLowerCase().replace(/_/g, '-') : undefined;
};

async function readObject(req: Request): Promise<Record<string, unknown>> {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    throw bad('The request body must be a JSON object.');
  }
  if (typeof body !== 'object' || body === null || Array.isArray(body))
    throw bad('The request body must be a JSON object.');
  return body as Record<string, unknown>;
}

const profileIdOf = (raw: string): string => {
  const id = decodePathSegment(raw, 'profile id');
  if (!MCP_PROFILE_ID.test(id)) throw bad('The profile id in the path is not a valid profile id.');
  return id;
};
const tokenIdOf = (raw: string): string => {
  const id = decodePathSegment(raw, 'token id');
  if (!MCP_TOKEN_ID.test(id)) throw bad('The token id in the path is not a valid token id.');
  return id;
};
const userUuidOf = (raw: string): string => {
  const id = decodePathSegment(raw, 'user id');
  if (!UUID.test(id)) throw bad('The user id in the path is not a valid UUID.');
  return id.toLowerCase();
};

/** `MCP_NOT_INSTALLED` for routes that cannot work while the host gate is off. */
function requireInstalled(rt: McpRuntime): void {
  if (!rt.providerSwitch.hostGate().enabled) {
    throw new McpAccessError(
      'MCP_NOT_INSTALLED',
      'MCP aggregation is not installed on this host: the host gate (HOLA_MCP_ENABLED) is not true.',
      409,
      undefined,
      { action: NOT_INSTALLED_ACTION },
    );
  }
}

function requireEnabled(rt: McpRuntime): void {
  if (!rt.providerSwitch.effective().on) {
    throw new McpAccessError('MCP_DISABLED', 'MCP aggregation is switched off.', 409, undefined, {
      action: 'Enable MCP first',
    });
  }
}

// ---------------------------------------------------------------------------
// Status
// ---------------------------------------------------------------------------

async function endpointRows(deployments: DeploymentService): Promise<McpEndpointRow[]> {
  try {
    return (await deployments.mcpEndpointRows?.()) ?? [];
  } catch {
    return [];
  }
}

/** Everything `GET /api/mcp/status` and `PUT /api/mcp/provider` answer. */
export async function readMcpStatus(
  services: McpControlServices,
  env: NodeJS.ProcessEnv,
  now: Date,
): Promise<McpStatusResponse> {
  const rt = services.mcpRuntime;
  const hostOn = rt.providerSwitch.hostGate().enabled;
  let accessCounts: { profiles: number; activeTokens: number; bindings: number } | undefined;
  if (hostOn) {
    try {
      const [profiles, tokens, bindings] = await Promise.all([
        rt.access.listProfiles(),
        rt.access.listTokens(),
        rt.access.listBindings(),
      ]);
      accessCounts = {
        profiles: profiles.length,
        activeTokens: tokens.filter((t) => t.state === 'active').length,
        bindings: bindings.length,
      };
    } catch {
      accessCounts = undefined; // reported through `access.state`, never as zero-means-healthy
    }
  }
  const runtime = hostOn ? rt.status() : undefined;
  const access = runtime
    ? accessCounts || runtime.access.state !== 'ready'
      ? runtime.access
      : { state: 'unavailable' as const, reason: 'access-store-unavailable' as const }
    : undefined;
  const oauth = hostOn ? rt.access.oauthInfo() : undefined;
  return composeMcpStatus({
    env,
    now,
    providerSwitch: rt.providerSwitch,
    provider: services.mcp.providerStatus(),
    ...(runtime ? { gateway: runtime.gateway } : {}),
    ...(access ? { access } : {}),
    ...(oauth ? { oauth } : {}),
    ...(accessCounts ? { accessCounts } : {}),
    rows: await endpointRows(services.deployments),
    tools:
      rt.observations?.summary(
        runtime?.gateway.targets.filter((t) => t.state === 'active').map((t) => t.targetId) ?? [],
        runtime?.gateway.appliedGeneration || undefined,
      ) ?? EMPTY_TOOL_SUMMARY,
  });
}

async function readMcpTargets(services: McpControlServices): Promise<McpTargetRow[]> {
  const rt = services.mcpRuntime;
  const hostOn = rt.providerSwitch.hostGate().enabled;
  const gateway = hostOn ? rt.status().gateway : undefined;
  const rows = await endpointRows(services.deployments);
  const active = gateway?.targets.filter((t) => t.state === 'active').map((t) => t.targetId) ?? [];
  const tools = rt.observations?.summary(active, gateway?.appliedGeneration || undefined) ?? EMPTY_TOOL_SUMMARY;
  const granted = new Map<string, number>();
  if (hostOn) {
    try {
      for (const profile of await rt.access.listProfiles()) {
        for (const g of profile.grants)
          if (g.state === 'current') granted.set(g.targetId, (granted.get(g.targetId) ?? 0) + 1);
      }
    } catch {
      // A count the access store could not give stays zero; status already says it is unavailable.
    }
  }
  return composeMcpTargets(rows, gateway, tools, (targetId) => granted.get(targetId) ?? 0);
}

// ---------------------------------------------------------------------------
// Provider switch
// ---------------------------------------------------------------------------

function parseProviderUpdate(body: Record<string, unknown>): McpProviderUpdate {
  const out: McpProviderUpdate = {};
  for (const key of Object.keys(body)) {
    if (key !== 'enabled' && key !== 'exposure' && key !== 'acknowledgePublicExposure')
      throw bad(`Unknown field '${key.slice(0, 40)}' in the provider update.`);
  }
  if (body.enabled !== undefined) {
    if (typeof body.enabled !== 'boolean') throw bad('enabled must be true or false.');
    out.enabled = body.enabled;
  }
  if (body.exposure !== undefined) {
    if (body.exposure !== 'private' && body.exposure !== 'public') throw bad("exposure must be 'private' or 'public'.");
    out.exposure = body.exposure;
  }
  if (body.acknowledgePublicExposure !== undefined) {
    if (typeof body.acknowledgePublicExposure !== 'boolean')
      throw bad('acknowledgePublicExposure must be true or false.');
    out.acknowledgePublicExposure = body.acknowledgePublicExposure;
  }
  if (out.enabled === undefined && out.exposure === undefined) throw bad('Give enabled, exposure or both.');
  return out;
}

async function putProvider(ctx: McpControlContext): Promise<Response> {
  const { services, actor } = ctx;
  const rt = services.mcpRuntime;
  const update = parseProviderUpdate(await readObject(ctx.req));
  const audit = (action: McpAuditAction, outcome: 'ok' | 'refused' | 'failed', reason?: string) =>
    rt.audit.append({ action, ...(actor ? { by: actor } : {}), outcome, ...(reason ? { reason } : {}) });

  const setEnabled = async (enabled: boolean, recordOnly = false): Promise<McpSetEnabledResult> => {
    const action: McpAuditAction = enabled ? 'provider.enable' : 'provider.disable';
    let done: McpSetEnabledResult;
    try {
      done = await rt.setEnabled(enabled, actor, { recordOnly });
    } catch (error) {
      await audit(
        action,
        error instanceof McpAccessError && error.status >= 500 ? 'failed' : 'refused',
        reasonOf(error),
      );
      throw error;
    }
    // One entry per write of the switch, including an enable that only records what the host gate
    // already turned on (#820); a request that wrote nothing is not audited.
    if (done.recorded) await audit(action, 'ok');
    return done;
  };
  // An enable that only records the switch (#820) goes before an exposure change in the same request:
  // that write would otherwise record the absent switch as on itself, unaudited, and leave the enable
  // nothing to record. `recordOnly` never runs the enable sequence, so nothing is exposed earlier; if
  // the state moved meanwhile it does nothing and the enable below runs after the exposure as before.
  const recordFirst =
    update.enabled === true && rt.providerSwitch.effective().on && rt.providerSwitch.operator().state === 'absent';
  let result: McpSetEnabledResult | undefined = recordFirst ? await setEnabled(true, true) : undefined;
  const recordedFirst = result?.recorded === true;

  if (update.exposure !== undefined) {
    try {
      await rt.providerSwitch.set(
        {
          exposure: update.exposure,
          ...(update.acknowledgePublicExposure !== undefined
            ? { acknowledgePublicExposure: update.acknowledgePublicExposure }
            : {}),
        },
        actor,
      );
    } catch (error) {
      await audit(
        'exposure.set',
        error instanceof McpAccessError && error.status >= 500 ? 'failed' : 'refused',
        reasonOf(error),
      );
      throw error;
    }
    await audit('exposure.set', 'ok', update.exposure);
    // The route file follows the effective exposure; ask for the pass that rewrites it.
    void services.deployments.requestMcpReconcile?.();
  }
  if (update.enabled !== undefined && !recordedFirst) result = await setEnabled(update.enabled);
  rt.notifyChange();
  const status = await readMcpStatus(services, ctx.env, (ctx.now ?? (() => new Date()))());
  const body: McpProviderUpdateResponse = result
    ? { ...status, changed: result.changed, recorded: result.recorded }
    : status;
  return ctx.json(body);
}

async function postReconcile(ctx: McpControlContext): Promise<Response> {
  const rt = ctx.services.mcpRuntime;
  requireEnabled(rt);
  rt.gateway.requestApply('operator');
  void ctx.services.deployments.requestMcpReconcile?.();
  const desiredGeneration = rt.gateway.status().desiredGeneration;
  await rt.audit.append({
    action: 'reconcile.request',
    ...(ctx.actor ? { by: ctx.actor } : {}),
    generation: desiredGeneration,
    outcome: 'ok',
  });
  const body: McpReconcileResponse = {
    requestedAt: (ctx.now ?? (() => new Date()))().toISOString(),
    desiredGeneration,
  };
  return ctx.json(body, { status: 202 });
}

// ---------------------------------------------------------------------------
// Tool listing
// ---------------------------------------------------------------------------

async function postToolListing(ctx: McpControlContext): Promise<Response> {
  const rt = ctx.services.mcpRuntime;
  requireEnabled(rt);
  const body = await readObject(ctx.req);
  for (const key of Object.keys(body))
    if (key !== 'credential') throw bad('The request body may carry only a credential.');
  if (typeof body.credential !== 'string') throw bad('credential must be a string.');
  if (!rt.toolListing)
    throw new McpAccessError('MCP_NOT_INSTALLED', 'MCP aggregation is not installed on this host.', 409, undefined, {
      action: NOT_INSTALLED_ACTION,
    });

  const targets = rt.gateway
    .status()
    .targets.filter((t) => t.state === 'active')
    .map((t) => ({ targetId: t.targetId, deploymentId: t.deploymentId, endpointId: t.endpointId }));
  const audit = (
    outcome: 'ok' | 'refused' | 'failed',
    extra: { reason?: string; counts?: { targets: number; tools: number } } = {},
  ) => rt.audit.append({ action: 'tools.list', ...(ctx.actor ? { by: ctx.actor } : {}), outcome, ...extra });
  try {
    const listing = await rt.toolListing.list({ credential: body.credential, targets });
    await audit('ok', {
      counts: { targets: listing.targets.length, tools: listing.targets.reduce((n, t) => n + t.tools.length, 0) },
    });
    return ctx.json(listing);
  } catch (error) {
    if (error instanceof McpAccessError) {
      const reason = error.reason ?? reasonOf(error);
      await audit(error.status >= 500 ? 'failed' : 'refused', reason ? { reason } : {});
      throw error;
    }
    // Anything else could carry the credential in its text: it is replaced, not forwarded.
    await audit('failed');
    // eslint-disable-next-line preserve-caught-error -- the cause may carry the credential, so it is deliberately not attached
    throw new Error('The tool listing failed.');
  }
}

// ---------------------------------------------------------------------------
// Audit
// ---------------------------------------------------------------------------

async function getAudit(ctx: McpControlContext): Promise<Response> {
  const rt = ctx.services.mcpRuntime;
  const params = ctx.url.searchParams;
  for (const key of params.keys())
    if (key !== 'source' && key !== 'limit' && key !== 'before')
      throw bad('The audit view takes source, limit and before only.');
  const source = params.get('source') ?? 'control';
  if (source !== 'control' && source !== 'decisions') throw bad("source must be 'control' or 'decisions'.");
  const limitRaw = params.get('limit');
  let limit = 100;
  if (limitRaw !== null) {
    if (!/^\d{1,3}$/.test(limitRaw) || Number(limitRaw) < 1 || Number(limitRaw) > 500)
      throw bad('limit must be a whole number from 1 to 500.');
    limit = Number(limitRaw);
  }
  const before = params.get('before') ?? undefined;
  if (before !== undefined && (before.length > 40 || Number.isNaN(Date.parse(before))))
    throw bad('before must be an RFC 3339 time.');
  const query = { limit, ...(before ? { before } : {}) };
  if (source === 'control') {
    const page = await rt.audit.page(query);
    return ctx.json({ source: 'control', events: page.events, truncated: page.truncated });
  }
  return ctx.json(await readDecisionPage(rt.deps.docker, resolveMcpAuthContainer(), query));
}

// ---------------------------------------------------------------------------
// Client setup
// ---------------------------------------------------------------------------

function getClientSetup(ctx: McpControlContext): Response {
  const rt = ctx.services.mcpRuntime;
  requireEnabled(rt);
  const oauth = rt.access.oauthInfo();
  return ctx.json(
    buildClientSetup({ env: ctx.env, exposure: rt.providerSwitch.exposure().mode, ...(oauth ? { oauth } : {}) }),
  );
}

// ---------------------------------------------------------------------------
// Profiles, grants, bindings, tokens
// ---------------------------------------------------------------------------

const NAME_MAX = 64;
function nameOf(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim().length === 0 || value.length > NAME_MAX)
    throw bad(`${field} must be 1 to ${NAME_MAX} characters.`);
  return value;
}

/** The grants of `PUT …/grants`, checked field by field; nothing the client sent is echoed in an error. */
export function parseGrants(raw: unknown, actor: string | undefined): McpProfileGrant[] {
  if (typeof raw !== 'object' || raw === null || !Array.isArray((raw as { grants?: unknown }).grants))
    throw bad('grants must be a list.');
  const list = (raw as { grants: unknown[] }).grants;
  if (list.length > 500) throw bad('grants has too many entries.');
  return list.map((entry, index): McpProfileGrant => {
    const at = `grants[${index}]`;
    if (typeof entry !== 'object' || entry === null) throw bad(`${at} must be an object.`);
    const g = entry as Record<string, unknown>;
    for (const field of ['deploymentId', 'endpointId', 'targetId'] as const) {
      if (typeof g[field] !== 'string' || (g[field] as string).length === 0 || (g[field] as string).length > 128)
        throw bad(`${at}.${field} must be a non-empty string.`);
    }
    const tools = g.tools as Record<string, unknown> | null | undefined;
    if (typeof tools !== 'object' || tools === null) throw bad(`${at}.tools must be an object.`);
    let scope: McpToolScope;
    if (tools.kind === 'all') {
      if (typeof tools.acknowledgedAt !== 'string' || Number.isNaN(Date.parse(tools.acknowledgedAt))) {
        throw new McpAccessError(
          'MCP_ALL_TOOLS_UNACKNOWLEDGED',
          'Granting all tools requires an acknowledgement.',
          400,
          undefined,
          { action: 'Acknowledge the all-tools risk explicitly' },
        );
      }
      scope = { kind: 'all', acknowledgedAt: tools.acknowledgedAt, ...(actor ? { acknowledgedBy: actor } : {}) };
    } else if (tools.kind === 'tools') {
      const names = tools.names;
      if (!Array.isArray(names) || names.length > 2000) throw bad(`${at}.tools.names must be a list.`);
      for (const n of names)
        if (typeof n !== 'string' || !MCP_TOOL_NAME.test(n))
          throw bad(`${at}.tools.names contains a name outside the tool-name grammar.`);
      if (new Set(names).size !== names.length) throw bad(`${at}.tools.names must be unique.`);
      scope = { kind: 'tools', names: [...(names as string[])] };
    } else {
      throw bad(`${at}.tools.kind must be 'tools' or 'all'.`);
    }
    return {
      deploymentId: g.deploymentId as string,
      endpointId: g.endpointId as string,
      targetId: g.targetId as string,
      tools: scope,
    };
  });
}

const noContent = (): Response => new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } });

async function handleAccess(ctx: McpControlContext, pathname: string): Promise<Response | undefined> {
  const { req, services, actor } = ctx;
  const method = req.method;
  const rt = services.mcpRuntime;
  const access = rt.access;

  if (pathname === '/api/mcp/profiles') {
    if (method === 'GET') {
      requireInstalled(rt);
      return ctx.json(await access.listProfiles());
    }
    if (method === 'POST') {
      requireInstalled(rt);
      const body = await readObject(req);
      if (typeof body.id !== 'string') throw bad('id must be a string.');
      return ctx.json(await access.createProfile({ id: body.id, name: nameOf(body.name, 'name') }, actor), {
        status: 201,
      });
    }
    return undefined;
  }

  const profile = /^\/api\/mcp\/profiles\/([^/]+)$/.exec(pathname);
  if (profile) {
    if (method === 'PATCH') {
      requireInstalled(rt);
      const id = profileIdOf(profile[1]!);
      const body = await readObject(req);
      return ctx.json(await access.renameProfile(id, nameOf(body.name, 'name'), actor));
    }
    if (method === 'DELETE') {
      requireInstalled(rt);
      const id = profileIdOf(profile[1]!);
      await access.deleteProfile(id, actor);
      await rt.observations?.forget(id);
      return noContent();
    }
    return undefined;
  }

  const grants = /^\/api\/mcp\/profiles\/([^/]+)\/grants$/.exec(pathname);
  if (grants && method === 'PUT') {
    requireInstalled(rt);
    const id = profileIdOf(grants[1]!);
    const parsed = parseGrants(await readObject(req), actor);
    // The editors send every grant of the profile back on each change. An all-tools grant sent back with the
    // acknowledgement it already holds is unchanged: it keeps who acknowledged it and its review baseline, so
    // editing another grant does not clear the names awaiting review. Only a new or re-acknowledged one does.
    const before = (await access.listProfiles()).find((p) => p.id === id)?.grants ?? [];
    const heldAll = (g: McpProfileGrant) =>
      g.tools.kind === 'all'
        ? before.find(
            (b) =>
              b.deploymentId === g.deploymentId &&
              b.endpointId === g.endpointId &&
              b.targetId === g.targetId &&
              b.tools.kind === 'all' &&
              b.tools.acknowledgedAt === (g.tools as { acknowledgedAt: string }).acknowledgedAt,
          )
        : undefined;
    const next = parsed.map((g): McpProfileGrant => {
      const held = heldAll(g);
      return held ? { ...g, tools: held.tools } : g;
    });
    const result = await access.setGrants(id, next, actor);
    const all = next.filter((g) => g.tools.kind === 'all');
    // A review belongs to an all-tools grant: one removed or narrowed to an exact list takes its review with it.
    await rt.observations?.forget(id, new Set(all.map((g) => g.targetId)));
    // A new or re-acknowledged all-tools grant snapshots the names observed so far (D05-7).
    await rt.observations?.acknowledge(
      id,
      all
        .filter((g) => !heldAll(g))
        .map((g) => ({
          targetId: g.targetId,
          acknowledgedAt: (g.tools as { acknowledgedAt: string }).acknowledgedAt,
          ...(actor ? { acknowledgedBy: actor } : {}),
        })),
    );
    return ctx.json(result);
  }

  if (pathname === '/api/mcp/bindings' && method === 'GET') {
    requireInstalled(rt);
    return ctx.json(await access.listBindings());
  }
  const binding = /^\/api\/mcp\/bindings\/([^/]+)$/.exec(pathname);
  if (binding) {
    if (method === 'PUT') {
      requireInstalled(rt);
      const userUuid = userUuidOf(binding[1]!);
      const body = await readObject(req);
      if (typeof body.profile !== 'string' || !MCP_PROFILE_ID.test(body.profile))
        throw bad('profile must be a profile id.');
      return ctx.json(await access.bind(userUuid, body.profile, actor));
    }
    if (method === 'DELETE') {
      requireInstalled(rt);
      await access.unbind(userUuidOf(binding[1]!), actor);
      return noContent();
    }
    return undefined;
  }

  if (pathname === '/api/mcp/tokens') {
    if (method === 'GET') {
      requireInstalled(rt);
      return ctx.json(await access.listTokens());
    }
    if (method === 'POST') {
      requireInstalled(rt);
      const body = await readObject(req);
      if (typeof body.profile !== 'string' || !MCP_PROFILE_ID.test(body.profile))
        throw bad('profile must be a profile id.');
      let expiresInDays: number | undefined;
      if (body.expiresInDays !== undefined) {
        if (
          typeof body.expiresInDays !== 'number' ||
          !Number.isInteger(body.expiresInDays) ||
          body.expiresInDays < 1 ||
          body.expiresInDays > 365
        )
          throw bad('expiresInDays must be a whole number from 1 to 365.');
        expiresInDays = body.expiresInDays;
      }
      const created = await access.createToken(
        {
          name: nameOf(body.name, 'name'),
          profile: body.profile,
          ...(expiresInDays !== undefined ? { expiresInDays } : {}),
        },
        actor,
      );
      return ctx.json(created, { status: 201 }); // `json()` answers cache-control: no-store
    }
    return undefined;
  }
  const rotate = /^\/api\/mcp\/tokens\/([^/]+)\/rotate$/.exec(pathname);
  if (rotate && method === 'POST') {
    requireInstalled(rt);
    return ctx.json(await access.rotateToken(tokenIdOf(rotate[1]!), actor), { status: 201 });
  }
  const token = /^\/api\/mcp\/tokens\/([^/]+)$/.exec(pathname);
  if (token && method === 'DELETE') {
    requireInstalled(rt);
    await access.revokeToken(tokenIdOf(token[1]!), actor);
    return noContent();
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

/** `undefined` when the path is not an MCP control route this file knows (the caller answers 404). */
export async function handleMcpControlRoute(ctx: McpControlContext): Promise<Response | undefined> {
  const pathname = ctx.url.pathname;
  if (!pathname.startsWith('/api/mcp/')) return undefined;
  const method = ctx.req.method;
  try {
    if (pathname === '/api/mcp/status' && method === 'GET')
      return ctx.json(await readMcpStatus(ctx.services, ctx.env, (ctx.now ?? (() => new Date()))()));
    if (pathname === '/api/mcp/targets' && method === 'GET') return ctx.json(await readMcpTargets(ctx.services));
    if (pathname === '/api/mcp/tool-listings' && method === 'POST') return await postToolListing(ctx);
    if (pathname === '/api/mcp/tool-listings' && method === 'GET')
      return ctx.json(ctx.services.mcpRuntime.observations?.observations() ?? { targets: [], reviews: [] });
    if (pathname === '/api/mcp/audit' && method === 'GET') return await getAudit(ctx);
    if (pathname === '/api/mcp/client-setup' && method === 'GET') return getClientSetup(ctx);
    if (pathname === '/api/mcp/provider' && method === 'PUT') return await putProvider(ctx);
    if (pathname === '/api/mcp/reconcile' && method === 'POST') return await postReconcile(ctx);
    return await handleAccess(ctx, pathname);
  } catch (error) {
    return ctx.fail(error);
  }
}
