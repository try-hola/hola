/**
 * The agentgateway configuration renderer (spec 002, slice 03, D03-2;
 * contracts/gateway-config.md § Rendering rules).
 *
 * Pure. `renderGatewayConfig(input)` turns Hola's desired targets and profiles into the
 * document the pinned gateway loads: the routes form, one `/mcp` route named
 * `hola-mcp-g<generation>` (the confirmation marker), an optional metadata route, the
 * default-deny tool rules, the method allowlist, the target conditions and the exact-name
 * header strip lists. Identical input gives byte-identical output.
 *
 * Every field that reaches the document is asserted against a grammar first and the renderer
 * throws on a violation, so no input can inject YAML or CEL. The output is assembled from fixed
 * text plus validated values; no value is ever interpolated into a CEL string without its
 * grammar having excluded the quote, backslash and newline characters.
 *
 * Nothing here reads a secret: an upstream credential is a FILE reference under the gateway's
 * own secret directory, and client credentials never appear (the adapter holds verifiers).
 */

import {
  MCP_ADAPTER_PORT,
  MCP_GATEWAY_PORT,
  MCP_PROFILE_ID,
  MCP_RESERVED_PROFILE_NONE,
  MCP_TOOL_NAME,
  type McpRenderInput,
  type McpRenderProfile,
  type McpRenderTarget,
  type McpRenderToolScope,
} from './types';

/** `[a-z2-7]{10,12}`: the target id grammar (FR-055). */
export const MCP_TARGET_ID = /^[a-z2-7]{10,12}$/;

/** Where the gateway reads each bearer credential file (read-only mount of `hola-mcp-secrets`). */
export const MCP_GATEWAY_SECRETS_DIR = '/run/secrets/hola-mcp';

/** Exact header names removed before a request leaves for an upstream (26; no wildcards: HDR-WILDCARD). */
export const MCP_STRIP_HEADERS: readonly string[] = [
  'proxy-authorization',
  'cookie',
  'x-api-key',
  'x-hola-identity-secret',
  'x-authentik-username',
  'x-authentik-groups',
  'x-authentik-entitlements',
  'x-authentik-email',
  'x-authentik-name',
  'x-authentik-uid',
  'x-authentik-jwt',
  'x-authentik-meta-jwks',
  'x-authentik-meta-outpost',
  'x-authentik-meta-provider',
  'x-authentik-meta-app',
  'x-authentik-meta-version',
  'x-forwarded-for',
  'x-forwarded-host',
  'x-forwarded-port',
  'x-forwarded-proto',
  'x-forwarded-server',
  'x-forwarded-prefix',
  'x-forwarded-uri',
  'x-forwarded-method',
  'x-real-ip',
  'forwarded',
];

/** The route-level list: the client credential plus the identity headers (27). */
export const MCP_ROUTE_STRIP_HEADERS: readonly string[] = ['authorization', ...MCP_STRIP_HEADERS];

/**
 * Response headers an upstream could use to steer the client (a challenge, a redirect). Removed
 * on the route; the adapter's own challenge is a gateway-made denial and is not affected.
 */
export const MCP_RESPONSE_STRIP_HEADERS: readonly string[] = ['www-authenticate', 'location'];

/**
 * Upstream statuses that never reach the client as they are (#744): an authentication challenge or
 * refusal (401, 403, 407) and any redirect (3xx). The route's response transformation replaces such a
 * response — status, headers and body — with one neutral gateway error, so a client never takes an
 * upstream's challenge for a verdict on its own Hola credential and never sees where a redirect pointed.
 *
 * Only an upstream's answer is affected: the gateway registers the route transformation after `extAuthz`,
 * the route `authorization` rule and the rate limit, so the adapter's own 401 challenge, a 403 for a
 * profile without grants, the rate-limit refusal and a 503 on adapter failure are returned before it
 * exists and reach the client unchanged (agentgateway v1.8.1 `proxy/httpproxy.rs`, request-policy order).
 * The rate-limit refusal is HTTP 200 with a JSON-RPC error (`-32003`) or, for `tools/call`, an `isError`
 * result; only a message without an id gets HTTP 429 (`mcp/mod.rs:299-355`, `:410-485`). Inside the MCP
 * handler the gateway's own refusals are 400 or 200 (a JSON-RPC error), never one of these statuses.
 */
export const MCP_NEUTRALIZED_UPSTREAM_STATUSES: readonly number[] = [401, 403, 407];
/** Every redirect, inclusive. */
export const MCP_NEUTRALIZED_UPSTREAM_REDIRECTS = { min: 300, max: 399 } as const;
/** What the client gets instead: a gateway error with a fixed JSON body. */
export const MCP_UPSTREAM_ERROR_STATUS = 502;
export const MCP_UPSTREAM_ERROR_CODE = 'mcp-upstream-error';

/**
 * The route's response transformation (agentgateway `transformations.response`). `metadata` is evaluated
 * first, on the upstream's own status, and every later step reads that verdict: `set` rewrites the status
 * before `body` runs, so `body` cannot test `response.code` itself. For any other response each step is a
 * no-op: a `replace` that does not evaluate to a map leaves the headers untouched, a `:status` of `null` is
 * ignored, and a `body` of `null` keeps the body (streams included; nothing here reads `response.body`, so
 * nothing is buffered). A `set` on an ordinary header is NOT used: a `null` there removes the header.
 */
function upstreamErrorTransformation(): string[] {
  const statuses = MCP_NEUTRALIZED_UPSTREAM_STATUSES.map((s) => `response.code == ${s}`).join(' || ');
  const { min, max } = MCP_NEUTRALIZED_UPSTREAM_REDIRECTS;
  const refused = 'metadata.holaUpstreamRefused';
  return [
    '    transformations:',
    '      response:',
    '        metadata:',
    `          holaUpstreamRefused: '${statuses} || (response.code >= ${min} && response.code <= ${max})'`,
    `        replace: '${refused} ? {"content-type": "application/json"} : null'`,
    '        set:',
    `          ':status': '${refused} ? ${MCP_UPSTREAM_ERROR_STATUS} : null'`,
    `        body: '${refused} ? {"error": "${MCP_UPSTREAM_ERROR_CODE}"} : null'`,
  ];
}

/** MCP methods the route lets through (DENY-METHODS): tools and the protocol's own plumbing. Everything else is refused. */
export const MCP_ALLOWED_METHODS: readonly string[] = [
  'initialize',
  'notifications/initialized',
  'notifications/cancelled',
  'ping',
  'tools/list',
  'tools/call',
];

const IPV4 = /^(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/;
const CIDR_V4 = /^((?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d))\/(3[0-2]|[12]?\d)$/;
/** A concrete upstream path (placeholders already substituted): segments of `[A-Za-z0-9._~-]`. */
const UPSTREAM_PATH = /^\/(?:[A-Za-z0-9._~-]+(?:\/[A-Za-z0-9._~-]+)*\/?)?$/;
const URL_HTTPS = /^https:\/\/[A-Za-z0-9.-]+(?::\d{1,5})?(?:\/[A-Za-z0-9._~/-]*)?$/;
const MAX_PATH = 256;

export const MCP_RATE_LIMIT_RANGE = { min: 1, max: 6000 } as const;
export const MCP_IDLE_TIMEOUT_RANGE = { min: 10, max: 3600 } as const;

function refuse(what: string, value: unknown): never {
  // The value is never echoed: a refused input may be anything.
  throw new Error(
    `mcp render: ${what} is not valid (value of type ${typeof value}, length ${typeof value === 'string' ? value.length : 'n/a'})`,
  );
}

function assertMatch(what: string, value: unknown, re: RegExp): string {
  if (typeof value !== 'string' || !re.test(value)) refuse(what, value);
  return value;
}

function assertInt(what: string, value: unknown, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) refuse(what, value);
  return value;
}

/** A canonical `a.b.c.d/n` string: the network part must have no host bits set is NOT required (the gateway accepts it). */
function assertCidr(value: unknown): string {
  return assertMatch('front CIDR', value, CIDR_V4);
}

const sortedUnique = (values: readonly string[]): string[] => [...new Set(values)].sort();

/** `["a", "b"]` of already-validated, quote-free strings. */
const celList = (values: readonly string[]): string => `[${values.map((v) => `"${v}"`).join(', ')}]`;
/** `[a, b]`: a flow sequence of plain, validated header names. */
const yamlList = (values: readonly string[]): string => `[${values.join(', ')}]`;

// ---------------------------------------------------------------------------
// Reach (what each profile may call), the input of the withdrawal barrier
// ---------------------------------------------------------------------------

/** profile id → target id → `'all'` or the set of tool names. Only grants whose target is rendered. */
export type McpReachMap = Map<string, Map<string, 'all' | ReadonlySet<string>>>;

function validatedGrants(input: McpRenderInput): { targets: McpRenderTarget[]; profiles: McpRenderProfile[] } {
  const seenTargets = new Set<string>();
  const targets = [...input.targets]
    .map((t) => {
      assertMatch('target id', t.targetId, MCP_TARGET_ID);
      if (seenTargets.has(t.targetId)) refuse('target id (duplicate)', t.targetId);
      seenTargets.add(t.targetId);
      assertMatch('target address', t.ip, IPV4);
      assertInt('target port', t.port, 1, 65535);
      if (typeof t.path !== 'string' || t.path.length > MAX_PATH || !UPSTREAM_PATH.test(t.path))
        refuse('target path', t.path);
      if (t.auth !== 'none' && t.auth !== 'bearer') refuse('target auth mode', t.auth);
      return t;
    })
    .sort((a, b) => (a.targetId < b.targetId ? -1 : a.targetId > b.targetId ? 1 : 0));

  const seenProfiles = new Set<string>();
  const profiles = [...input.profiles]
    .map((p) => {
      assertMatch('profile id', p.id, MCP_PROFILE_ID);
      if (seenProfiles.has(p.id)) refuse('profile id (duplicate)', p.id);
      seenProfiles.add(p.id);
      for (const g of p.grants) {
        assertMatch('grant target id', g.targetId, MCP_TARGET_ID);
        if (g.tools.kind === 'tools') for (const n of g.tools.names) assertMatch('tool name', n, MCP_TOOL_NAME);
        else if (g.tools.kind !== 'all') refuse('tool scope', (g.tools as { kind?: unknown }).kind);
      }
      return p;
    })
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return { targets, profiles };
}

/** The rendered reach of every profile: grants naming a target absent from the input are dropped. */
export function reachOf(input: McpRenderInput): McpReachMap {
  const { targets, profiles } = validatedGrants(input);
  const present = new Set(targets.map((t) => t.targetId));
  const out: McpReachMap = new Map();
  for (const p of profiles) {
    const reach = new Map<string, 'all' | ReadonlySet<string>>();
    for (const g of p.grants) {
      if (!present.has(g.targetId)) continue;
      const scope = g.tools.kind === 'all' ? 'all' : new Set(g.tools.names);
      const held = reach.get(g.targetId);
      // Two grants of one target (not expected) union.
      if (held === 'all' || scope === 'all') reach.set(g.targetId, 'all');
      else reach.set(g.targetId, new Set([...(held ?? []), ...scope]));
    }
    out.set(p.id, reach);
  }
  return out;
}

function covers(held: 'all' | ReadonlySet<string> | undefined, wanted: 'all' | ReadonlySet<string>): boolean {
  if (held === undefined) return false;
  if (held === 'all') return true;
  if (wanted === 'all') return false;
  for (const name of wanted) if (!held.has(name)) return false;
  return true;
}

/**
 * The profiles whose reach in `candidate` is not a superset of their reach in `applied` (D03-4):
 * a withdrawn target, a removed grant, `all` → `tools`, a removed tool, a deleted profile. A
 * widening, an equal reach and a new profile are not affected. `applied === undefined` (the
 * first apply of a server lifetime) affects every profile either map knows.
 */
export function narrowedProfiles(applied: McpReachMap | undefined, candidate: McpReachMap): string[] {
  if (applied === undefined) return sortedUnique([...candidate.keys()]);
  const affected: string[] = [];
  for (const [profile, before] of applied) {
    const after = candidate.get(profile);
    if (after === undefined) {
      // A deleted profile: only one that had reach is a narrowing worth barring.
      if (before.size > 0) affected.push(profile);
      continue;
    }
    for (const [target, scope] of before) {
      if (!covers(after.get(target), scope)) {
        affected.push(profile);
        break;
      }
    }
  }
  return sortedUnique(affected);
}

/** The prefixed tool names longer than 64 characters, which some clients truncate or refuse (FR-055). */
export function longToolNames(targetId: string, names: readonly string[]): string[] {
  return names.filter((n) => `${targetId}_${n}`.length > 64).sort();
}

// ---------------------------------------------------------------------------
// The document
// ---------------------------------------------------------------------------

const CONFIG_SECTION = [
  'config:',
  '  enableIpv6: false',
  '  adminAddr: unix:/run/agentgateway/admin.sock',
  '  statsAddr: unix:/run/agentgateway/stats.sock',
  '  readinessAddr: unix:/run/agentgateway/ready.sock',
  '  storage: { mode: readOnly }',
  '  dns: { maxTtl: 5s }',
];

const GATEWAYS_SECTION = ['gateways:', '  default:', `    port: ${MCP_GATEWAY_PORT}`];

/**
 * The generation-0 document `mcp-init` writes inline: the same `config:` section, a front rule
 * that allows nothing, and a `/mcp` route answering 503 with no backend. A hermetic test keeps
 * it byte-equal to the text in `packages/compose/docker-compose.yml`.
 */
export function renderBootstrapConfig(): string {
  return `${[
    "# Generated by Hola; do not hand-edit. Bootstrap (generation 0): serves nothing until Hola's first render replaces it.",
    ...CONFIG_SECTION,
    'frontendPolicies:',
    '  networkAuthorization:',
    '    rules:',
    "    - allow: 'false'",
    ...GATEWAYS_SECTION,
    'routes:',
    '- name: hola-mcp-g0',
    '  matches:',
    '  - path: { exact: /mcp }',
    '  policies:',
    '    directResponse:',
    '      status: 503',
    `      body: '{"error":"mcp-gateway-bootstrap"}'`,
  ].join('\n')}\n`;
}

function scopeRule(profile: string, targetId: string, tools: McpRenderToolScope): string {
  const base = `extauthz.profile == "${profile}" && mcp.tool.target == "${targetId}"`;
  if (tools.kind === 'all') return base;
  return `${base} && mcp.tool.name in ${celList(sortedUnique(tools.names))}`;
}

function renderTarget(target: McpRenderTarget, grantingProfiles: string[], conditional: boolean): string[] {
  const strip = target.auth === 'bearer' ? MCP_STRIP_HEADERS : MCP_ROUTE_STRIP_HEADERS;
  const lines = [`      - name: ${target.targetId}`];
  // The pinned gateway refuses a target `condition` unless at least two targets are configured
  // (measured: "mcp target condition requires at least two configured targets"). With one target the
  // route-level `authorization` rule below is what keeps a profile with no grant from reaching it.
  if (conditional) lines.push(`        condition: 'extauthz.profile in ${celList(grantingProfiles)}'`);
  lines.push(`        mcp: { host: "http://${target.ip}:${target.port}${target.path}" }`, '        policies:');
  if (target.auth === 'bearer') {
    lines.push(`          backendAuth: { key: { file: ${MCP_GATEWAY_SECRETS_DIR}/${target.targetId}.token } }`);
  }
  // `authorization` is stripped on a target ONLY when nothing sets it: backendAuth is applied before this
  // modifier, so removing it beside a bearer credential would delete the gateway's own (HDR-TARGET-AUTHZ).
  //
  // Slice 06 (owner decision, Pending 11 (a)): the gateway passes the CLIENT's Host to an IP-addressed target
  // (GW-HOST-1), so a client-controlled value would reach the upstream's Host check. Each target gets its own
  // `<ip>:<port>` — what any direct HTTP client sends it — and the client's Host never reaches it.
  lines.push(
    '          requestHeaderModifier:',
    `            set: { host: "${target.ip}:${target.port}" }`,
    `            remove: ${yamlList(strip)}`,
  );
  return lines;
}

/** The document for one generation. Throws on any field outside its grammar. */
export function renderGatewayConfig(input: McpRenderInput): string {
  assertInt('generation', input.generation, 1, Number.MAX_SAFE_INTEGER);
  if (!Array.isArray(input.frontCidrs) || input.frontCidrs.length === 0)
    refuse('front CIDR list (empty: nothing is rendered)', input.frontCidrs);
  const cidrs = sortedUnique(input.frontCidrs.map(assertCidr));
  assertMatch('adapter address', input.adapter?.ip, IPV4);
  if (input.adapter.port !== MCP_ADAPTER_PORT) refuse('adapter port', input.adapter.port);
  const rate = assertInt(
    'rate limit',
    input.limits?.rateLimitPerMinute,
    MCP_RATE_LIMIT_RANGE.min,
    MCP_RATE_LIMIT_RANGE.max,
  );
  const idle = assertInt(
    'response idle timeout',
    input.limits?.responseIdleTimeoutSeconds,
    MCP_IDLE_TIMEOUT_RANGE.min,
    MCP_IDLE_TIMEOUT_RANGE.max,
  );

  const { targets, profiles } = validatedGrants(input);
  const present = new Set(targets.map((t) => t.targetId));

  // Rule 4/5: per-profile, per-grant, only for rendered targets. Profile `none` is granted nothing.
  const rules: string[] = [];
  const grantingByTarget = new Map<string, Set<string>>();
  for (const p of profiles) {
    const grants = p.grants
      .filter((g) => present.has(g.targetId))
      .sort((a, b) => (a.targetId < b.targetId ? -1 : a.targetId > b.targetId ? 1 : 0));
    if (p.id === MCP_RESERVED_PROFILE_NONE && grants.length > 0) refuse('profile id (reserved, holds no grants)', p.id);
    for (const g of grants) {
      rules.push(scopeRule(p.id, g.targetId, g.tools));
      const set = grantingByTarget.get(g.targetId) ?? new Set<string>();
      set.add(p.id);
      grantingByTarget.set(g.targetId, set);
    }
  }
  const authorizedProfiles = sortedUnique([...grantingByTarget.values()].flatMap((set) => [...set]));
  // An empty rule set must not read as "no restriction": a rule that matches nothing keeps default-deny explicit.
  const ruleLines = rules.length > 0 ? rules.map((r) => `      - allow: '${r}'`) : ["      - allow: 'false'"];

  const out: string[] = [
    `# Generated by Hola; do not hand-edit. agentgateway v1.8.1, generation ${input.generation}.`,
    ...CONFIG_SECTION,
    'frontendPolicies:',
    '  networkAuthorization:',
    '    rules:',
    `    - allow: '${cidrs.map((c) => `cidr("${c}").containsIP(source.address)`).join(' || ')}'`,
    ...GATEWAYS_SECTION,
    'routes:',
  ];

  if (input.prm) {
    assertMatch('metadata resource', input.prm.resource, URL_HTTPS);
    if (input.prm.authorizationServers.length === 0)
      refuse('metadata authorization servers (empty)', input.prm.authorizationServers);
    for (const s of input.prm.authorizationServers) assertMatch('metadata authorization server', s, URL_HTTPS);
    if (input.prm.scopesSupported.length !== 1 || input.prm.scopesSupported[0] !== 'hola:mcp')
      refuse('metadata scopes', input.prm.scopesSupported);
    const body = JSON.stringify({
      resource: input.prm.resource,
      authorization_servers: input.prm.authorizationServers,
      scopes_supported: input.prm.scopesSupported,
      bearer_methods_supported: ['header'],
    });
    out.push(
      '- name: mcp-prm',
      '  matches:',
      '  - path: { exact: /.well-known/oauth-protected-resource/mcp }',
      '  policies:',
      '    directResponse:',
      '      status: 200',
      `      body: '${body}'`,
    );
  }

  out.push(
    `- name: hola-mcp-g${input.generation}`,
    '  matches:',
    '  - path: { exact: /mcp }',
    '  policies:',
    '    extAuthz:',
    `      host: ${input.adapter.ip}:${MCP_ADAPTER_PORT}`,
    '      protocol:',
    '        http:',
    `          path: '"/check"'`,
    '          metadata:',
    "            profile: 'json(response.body).profile'",
    "            principal: 'json(response.body).principal'",
    // `origin` too: the adapter refuses any request that carries one (plan R15), before a credential is read.
    '      includeRequestHeaders: [authorization, x-api-key, origin]',
    '      failureMode: { denyWithStatus: 503 }',
    // Before any MCP processing, and so before any upstream contact: only a profile that holds a grant on
    // some rendered target gets through (none → nothing does).
    '    authorization:',
    '      rules:',
    `      - allow: '${authorizedProfiles.length > 0 ? `extauthz.profile in ${celList(authorizedProfiles)}` : 'false'}'`,
    '    mcpAuthorization:',
    '      rules:',
    ...ruleLines,
    '    mcpGuardrails:',
    '      processors:',
    '      - kind: expression',
    "        methods: { '*': request }",
    `        condition: '!(mcp.methodName in ${celList(MCP_ALLOWED_METHODS)})'`,
    "        reject: 'method-not-supported'",
    '    localRateLimit:',
    `    - { maxTokens: ${rate}, tokensPerFill: ${rate}, fillInterval: 60s, type: requests }`,
    `    timeout: { responseIdleTimeout: ${idle}s }`,
    '    responseHeaderModifier:',
    `      remove: ${yamlList(MCP_RESPONSE_STRIP_HEADERS)}`,
    ...upstreamErrorTransformation(),
    '    requestHeaderModifier:',
    `      remove: ${yamlList(MCP_ROUTE_STRIP_HEADERS)}`,
    '  backends:',
    '  - mcp:',
    '      statefulMode: stateless',
    '      prefixMode: always',
    '      failureMode: failOpen',
  );
  if (targets.length === 0) {
    out.push('      targets: []');
  } else {
    out.push('      targets:');
    for (const t of targets)
      out.push(...renderTarget(t, sortedUnique([...(grantingByTarget.get(t.targetId) ?? [])]), targets.length >= 2));
  }
  return `${out.join('\n')}\n`;
}
