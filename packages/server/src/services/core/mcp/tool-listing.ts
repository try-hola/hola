/**
 * The operator's tool listing (spec 002, slice 05, D05-6): one bounded MCP `initialize` + paginated
 * `tools/list` against the gateway, with a credential the operator pastes. The credential is used in
 * memory for these requests and dropped: it is never logged, stored, audited, put in an error or
 * returned. What comes back is names per target, from which the observation store keeps the latest.
 *
 * The gateway names a tool `<targetId>_<name>`; a name that carries no known target prefix is counted
 * and nothing more. Upstream text (a response body, an error message) never reaches an error: the
 * only upstream-derived value forwarded is the adapter's closed reason code.
 */
import type { McpToolListing } from '@hola/shared';

import { getLogger } from '../../../lib/logger';
import type { DockerService } from '../docker';
import { McpAccessError } from './access-store';
import { readGatewayUrl } from './platform-address';
import { MCP_TOKEN, type McpObservationStore } from './types';

export const MCP_LISTING_PROTOCOL = '2025-11-25';

export interface McpListingBounds {
  timeoutMs: number;
  maxPages: number;
  maxTools: number;
  maxBytes: number;
}

export const DEFAULT_LISTING_BOUNDS: McpListingBounds = {
  timeoutMs: 10_000,
  maxPages: 20,
  maxTools: 2000,
  maxBytes: 4 * 1024 * 1024,
};

export interface McpListingTarget {
  targetId: string;
  deploymentId: string;
  endpointId: string;
}

export interface McpToolListingService {
  /** Throws `McpAccessError` (`VALIDATION_ERROR`, `MCP_LISTING_*`); never keeps or reveals the credential. */
  list(input: { credential: string; targets: McpListingTarget[] }): Promise<McpToolListing>;
}

export type McpListingEndpoint = { ok: true; url: string } | { ok: false; reason: string };

const JWT_SHAPE = /^[A-Za-z0-9_-]{4,4096}\.[A-Za-z0-9_-]{1,4096}\.[A-Za-z0-9_-]{1,4096}$/;
const REASON_CODE = /^[a-z0-9][a-z0-9-]{0,39}$/;
const PUBLIC_NAME_LIMIT = 64;

const validation = (): McpAccessError =>
  new McpAccessError('VALIDATION_ERROR', 'credential must be a Hola MCP token or an access token.', 400, undefined, {
    action: 'Paste a token created with `hola mcp token create`, or an MCP access token',
  });
const unavailable = (reason: string): McpAccessError =>
  new McpAccessError('MCP_LISTING_UNAVAILABLE', 'The MCP gateway could not be asked for its tools.', 503, undefined, {
    action: 'Check the mcp-gateway result of `hola doctor`',
    reason,
  });
const tooLarge = (): McpAccessError =>
  new McpAccessError(
    'MCP_LISTING_TOO_LARGE',
    'The MCP gateway answered with more than the listing allows.',
    502,
    undefined,
    { action: 'Grant tools by exact name; the listing is bounded', reason: 'listing-too-large' },
  );

export function isListingCredential(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 8192 && (MCP_TOKEN.test(value) || JWT_SHAPE.test(value));
}

/** The gateway's own address on the platform network, read the way the gateway reads the adapter's. */
export function gatewayEndpointResolver(
  docker: Pick<DockerService, 'networkEndpoints'>,
  container: string,
): () => Promise<McpListingEndpoint> {
  return async () => {
    const gateway = await readGatewayUrl(docker, container);
    return gateway.ok ? { ok: true, url: `${gateway.url}/mcp` } : { ok: false, reason: gateway.reason };
  };
}

interface RpcResult {
  result?: Record<string, unknown>;
  headers: Headers;
}

export interface RealMcpToolListingOptions {
  endpoint: () => Promise<McpListingEndpoint>;
  observations: McpObservationStore;
  /** The profile a credential belongs to, when it can be told; never throws into the listing. */
  profileOf: (credential: string) => Promise<string | undefined>;
  /**
   * The target ids a profile holds all tools on: only there does its listing see every tool, so only there may
   * it replace what an earlier listing saw. Absent, or failing, no view counts as complete.
   */
  allToolsTargetsOf?: (profile: string) => Promise<ReadonlySet<string>>;
  /**
   * The exact tool names a profile holds per target (`tools` grants only). On a target where its listing saw
   * something, a granted name it did not see is no longer offered by the app and leaves the observation (#763).
   * Absent, or failing, nothing is removed.
   */
  grantedToolsOf?: (profile: string) => Promise<ReadonlyMap<string, readonly string[]>>;
  /** The desired generation the listing is taken at. */
  generation: () => number;
  now?: () => Date;
  bounds?: Partial<McpListingBounds>;
  /** The HTTP client (default: the global `fetch`, read at call time); a test names the real network explicitly. */
  fetchImpl?: typeof fetch;
}

export class RealMcpToolListing implements McpToolListingService {
  readonly bounds: McpListingBounds;
  private readonly log = getLogger().child({ service: 'mcp-tool-listing' });
  private readonly now: () => Date;

  constructor(private readonly options: RealMcpToolListingOptions) {
    this.bounds = { ...DEFAULT_LISTING_BOUNDS, ...options.bounds };
    this.now = options.now ?? (() => new Date());
  }

  async list(input: { credential: string; targets: McpListingTarget[] }): Promise<McpToolListing> {
    const { credential } = input;
    if (!isListingCredential(credential)) throw validation();
    const endpoint = await this.options.endpoint();
    if (!endpoint.ok) throw unavailable(endpoint.reason);

    const budget = { bytes: 0 };
    const deadline = AbortSignal.timeout(this.bounds.timeoutMs);
    const session: Record<string, string> = {};

    const init = await this.rpc(endpoint.url, credential, deadline, budget, session, {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: MCP_LISTING_PROTOCOL,
        capabilities: {},
        clientInfo: { name: 'hola-tool-listing', version: '1' },
      },
    });
    const negotiated =
      typeof init.result?.protocolVersion === 'string' && /^[0-9-]{10}$/.test(init.result.protocolVersion)
        ? init.result.protocolVersion
        : MCP_LISTING_PROTOCOL;
    const sessionId = init.headers.get('mcp-session-id');
    if (sessionId && /^[\x21-\x7e]{1,256}$/.test(sessionId)) session['mcp-session-id'] = sessionId;
    session['mcp-protocol-version'] = negotiated;
    await this.rpc(endpoint.url, credential, deadline, budget, session, {
      jsonrpc: '2.0',
      method: 'notifications/initialized',
    });

    const names: string[] = [];
    let truncated = false;
    let cursor: string | undefined;
    for (let page = 0; ; page += 1) {
      if (page >= this.bounds.maxPages) {
        truncated = true;
        break;
      }
      const answer = await this.rpc(endpoint.url, credential, deadline, budget, session, {
        jsonrpc: '2.0',
        id: page + 2,
        method: 'tools/list',
        ...(cursor ? { params: { cursor } } : {}),
      });
      const tools = answer.result?.tools;
      if (!Array.isArray(tools)) throw unavailable('protocol-error');
      for (const tool of tools) {
        const name = (tool as { name?: unknown } | null)?.name;
        if (typeof name !== 'string') continue;
        if (names.length >= this.bounds.maxTools) {
          truncated = true;
          break;
        }
        names.push(name);
      }
      const next = answer.result?.nextCursor;
      if (truncated || typeof next !== 'string' || next.length === 0) break;
      cursor = next;
    }

    const byTarget = new Map<string, string[]>();
    let unmatched = 0;
    for (const publicName of names) {
      const owner = input.targets.find((t) => publicName.startsWith(`${t.targetId}_`));
      if (!owner) {
        unmatched += 1;
        continue;
      }
      const list = byTarget.get(owner.targetId) ?? [];
      list.push(publicName.slice(owner.targetId.length + 1));
      byTarget.set(owner.targetId, list);
    }

    const profile = await this.options.profileOf(credential).catch(() => undefined);
    const generation = this.options.generation();
    const listedAt = this.now().toISOString();
    const seen = input.targets.filter((t) => (byTarget.get(t.targetId) ?? []).length > 0);
    const allTools =
      profile && !truncated
        ? await (this.options.allToolsTargetsOf?.(profile) ?? Promise.resolve(new Set<string>())).catch(
            () => new Set<string>(),
          )
        : new Set<string>();
    // A truncated listing may simply not have reached a granted name: it removes nothing.
    const granted =
      profile && !truncated
        ? await (this.options.grantedToolsOf?.(profile) ?? Promise.resolve(new Map<string, readonly string[]>())).catch(
            () => new Map<string, readonly string[]>(),
          )
        : new Map<string, readonly string[]>();
    await this.options.observations.record({
      generation,
      ...(profile ? { profile } : {}),
      observedAt: listedAt,
      targets: seen.map((t) => {
        const exact = granted.get(t.targetId);
        return {
          targetId: t.targetId,
          names: byTarget.get(t.targetId)!,
          complete: allTools.has(t.targetId),
          ...(exact && exact.length > 0 ? { granted: [...exact] } : {}),
        };
      }),
    });

    return {
      listedAt,
      ...(profile ? { profile } : {}),
      generation,
      protocolVersion: negotiated,
      targets: seen.map((t) => ({
        targetId: t.targetId,
        deploymentId: t.deploymentId,
        endpointId: t.endpointId,
        tools: byTarget.get(t.targetId)!.map((name) => ({
          name,
          publicName: `${t.targetId}_${name}`,
          long: t.targetId.length + 1 + name.length > PUBLIC_NAME_LIMIT,
        })),
      })),
      unmatched,
      notCovered: input.targets.filter((t) => !byTarget.has(t.targetId)).map((t) => t.targetId),
      truncated,
      reviews: pendingReviews(this.options.observations),
    };
  }

  /** One JSON-RPC POST. Never throws anything that carries upstream text or the credential. */
  private async rpc(
    url: string,
    credential: string,
    signal: AbortSignal,
    budget: { bytes: number },
    session: Record<string, string>,
    body: object,
  ): Promise<RpcResult> {
    let response: Response;
    try {
      response = await (this.options.fetchImpl ?? fetch)(url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          authorization: `Bearer ${credential}`,
          ...session,
        },
        body: JSON.stringify(body),
        signal,
        redirect: 'manual',
      });
    } catch (error) {
      this.log.warn('The MCP gateway could not be reached for a tool listing', {
        reason: signal.aborted ? 'timeout' : 'unreachable',
        name: error instanceof Error ? error.name : 'Error',
      });
      throw unavailable(signal.aborted ? 'timeout' : 'unreachable');
    }

    const text = await this.readBounded(response, signal, budget);
    if (response.status === 401 || response.status === 403) {
      let reason: string | undefined;
      try {
        const description = (JSON.parse(text) as { error_description?: unknown }).error_description;
        if (typeof description === 'string' && REASON_CODE.test(description)) reason = description;
      } catch {
        // No machine-readable reason: none is reported.
      }
      this.log.warn('The MCP gateway refused the listing credential', {
        status: response.status,
        ...(reason ? { reason } : {}),
      });
      throw new McpAccessError(
        'MCP_LISTING_UNAUTHORIZED',
        'The MCP gateway did not accept that credential.',
        422,
        undefined,
        {
          action: 'Use a current token, or sign in again, and list once more',
          ...(reason ? { reason } : {}),
        },
      );
    }
    if (response.status === 202 && (body as { id?: unknown }).id === undefined) return { headers: response.headers };
    if (!response.ok) {
      this.log.warn('The MCP gateway answered a tool listing with an error', { status: response.status });
      throw unavailable('gateway-error');
    }
    const message = parseRpc(text, response.headers.get('content-type') ?? '', (body as { id?: number }).id);
    if (!message || message.error !== undefined || typeof message.result !== 'object' || message.result === null)
      throw unavailable('protocol-error');
    return { result: message.result as Record<string, unknown>, headers: response.headers };
  }

  private async readBounded(response: Response, signal: AbortSignal, budget: { bytes: number }): Promise<string> {
    if (!response.body) return '';
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        budget.bytes += value.byteLength;
        if (budget.bytes > this.bounds.maxBytes) {
          await reader.cancel().catch(() => undefined);
          throw tooLarge();
        }
        chunks.push(value);
      }
    } catch (error) {
      if (error instanceof McpAccessError) throw error;
      throw unavailable(signal.aborted ? 'timeout' : 'unreachable');
    }
    return Buffer.concat(chunks).toString('utf8');
  }
}

/** The all-tools reviews that have names added since their acknowledgement. */
function pendingReviews(observations: McpObservationStore): McpToolListing['reviews'] {
  return observations
    .observations()
    .reviews.filter((r) => r.added.length > 0)
    .map((r) => ({ profile: r.profile, targetId: r.targetId, added: [...r.added] }));
}

interface RpcMessage {
  id?: unknown;
  result?: unknown;
  error?: unknown;
}

function parseRpc(text: string, contentType: string, id: number | undefined): RpcMessage | undefined {
  try {
    if (!contentType.includes('text/event-stream')) return JSON.parse(text) as RpcMessage;
    let found: RpcMessage | undefined;
    for (const line of text.split(/\r?\n/)) {
      if (!line.startsWith('data:')) continue;
      const message = JSON.parse(line.slice(5).trim()) as RpcMessage;
      if (message.id === id) found = message;
    }
    return found;
  } catch {
    return undefined;
  }
}

/** A stand-in that lists what it is told to, for graphs that must not reach a gateway. */
export class MockMcpToolListing implements McpToolListingService {
  readonly calls: { targets: McpListingTarget[] }[] = [];
  /** Names per target id returned by the next listing. */
  names = new Map<string, string[]>();
  failWith?: McpAccessError;
  /** The generation the next listing is taken at. */
  generation = 1;
  constructor(private readonly observations?: McpObservationStore) {}

  async list(input: { credential: string; targets: McpListingTarget[] }): Promise<McpToolListing> {
    if (!isListingCredential(input.credential)) throw validation();
    if (this.failWith) throw this.failWith;
    this.calls.push({ targets: input.targets });
    const seen = input.targets.filter((t) => (this.names.get(t.targetId) ?? []).length > 0);
    const listedAt = new Date().toISOString();
    await this.observations?.record({
      generation: this.generation,
      observedAt: listedAt,
      targets: seen.map((t) => ({ targetId: t.targetId, names: this.names.get(t.targetId)! })),
    });
    return {
      listedAt,
      generation: this.generation,
      protocolVersion: MCP_LISTING_PROTOCOL,
      targets: seen.map((t) => ({
        ...t,
        tools: this.names.get(t.targetId)!.map((name) => ({
          name,
          publicName: `${t.targetId}_${name}`,
          long: t.targetId.length + 1 + name.length > PUBLIC_NAME_LIMIT,
        })),
      })),
      unmatched: 0,
      notCovered: input.targets.filter((t) => !seen.includes(t)).map((t) => t.targetId),
      truncated: false,
      reviews: this.observations ? pendingReviews(this.observations) : [],
    };
  }
}
