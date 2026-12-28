/**
 * Bounded parsing of the MCP settings (spec 002, slice 03, D03-9, D03-11). An unset or empty value
 * takes its default. A value that is present but out of range, malformed or unknown is a named
 * `problem`, which withholds the route; the value is never silently replaced for exposure, and the
 * numeric fallback is used only to keep rendering a valid document. A problem never echoes the value.
 */

export const MCP_DEFAULT_RATE_LIMIT_PER_MINUTE = 600;
export const MCP_DEFAULT_RESPONSE_IDLE_TIMEOUT_SECONDS = 120;
/** Requests the ingress holds open on the MCP route at once, across all clients; the next one gets 429. */
export const MCP_DEFAULT_MAX_IN_FLIGHT = 64;

/** Loopback, RFC 1918 and unique-local/link-local IPv6: where a "private" MCP route accepts connections from. */
export const DEFAULT_MCP_PRIVATE_SOURCES = [
  '127.0.0.0/8',
  '10.0.0.0/8',
  '172.16.0.0/12',
  '192.168.0.0/16',
  '::1/128',
  'fc00::/7',
  'fe80::/10',
] as const;

export type McpSettingReason =
  | 'rate-limit-invalid'
  | 'idle-timeout-invalid'
  | 'exposure-unsupported'
  | 'sources-invalid'
  | 'domain-invalid'
  | 'max-in-flight-invalid';

export interface McpSettingProblem {
  setting: string;
  reason: McpSettingReason;
}

export interface McpSettings {
  /** `HOLA_MCP_DOMAIN`, lower-cased; undefined when unset. */
  domain: string | undefined;
  /** `private` by default; an unknown value is a problem and is reported as `private` here (the route is withheld). */
  exposure: 'private' | 'public';
  privateSources: string[];
  rateLimitPerMinute: number;
  responseIdleTimeoutSeconds: number;
  maxInFlightRequests: number;
  problems: McpSettingProblem[];
}

const clean = (raw: string | undefined): string | undefined => {
  const v = raw?.trim();
  return v ? v : undefined;
};

const INTEGER = /^[0-9]{1,6}$/;
const HOST_LABEL = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;

function boundedInt(raw: string | undefined, range: { min: number; max: number }): number | 'invalid' | undefined {
  const v = clean(raw);
  if (v === undefined) return undefined;
  if (!INTEGER.test(v)) return 'invalid';
  const n = Number(v);
  return n >= range.min && n <= range.max ? n : 'invalid';
}

function validHost(raw: string): boolean {
  const host = raw.toLowerCase();
  return host.length <= 253 && host.split('.').every((label) => HOST_LABEL.test(label));
}

/** One IPv4 or IPv6 CIDR (grammar only); `0.0.0.0/0` and `::/0` are refused because they are not "private". */
export function validCidr(raw: string): boolean {
  const m = /^([0-9a-fA-F:.]+)\/(\d{1,3})$/.exec(raw);
  if (!m) return false;
  const address = m[1]!;
  const bits = Number(m[2]);
  if (bits === 0) return false;
  if (address.includes(':')) {
    if (bits > 128 || !/^[0-9a-fA-F:]+$/.test(address) || address.split('::').length > 2) return false;
    const groups = address.split(':').filter((g, i, all) => g !== '' || (i > 0 && i < all.length - 1));
    return groups.every((g) => g.length <= 4) && address.length >= 2;
  }
  if (bits > 32) return false;
  const octets = address.split('.');
  return octets.length === 4 && octets.every((o) => /^\d{1,3}$/.test(o) && Number(o) <= 255);
}

export function resolveMcpSettings(env: NodeJS.ProcessEnv = process.env): McpSettings {
  const problems: McpSettingProblem[] = [];

  const rate = boundedInt(env.HOLA_MCP_RATE_LIMIT_PER_MINUTE, { min: 1, max: 6000 });
  if (rate === 'invalid') problems.push({ setting: 'HOLA_MCP_RATE_LIMIT_PER_MINUTE', reason: 'rate-limit-invalid' });
  const idle = boundedInt(env.HOLA_MCP_RESPONSE_IDLE_TIMEOUT_SECONDS, { min: 10, max: 3600 });
  if (idle === 'invalid')
    problems.push({ setting: 'HOLA_MCP_RESPONSE_IDLE_TIMEOUT_SECONDS', reason: 'idle-timeout-invalid' });

  const inFlight = boundedInt(env.HOLA_MCP_MAX_IN_FLIGHT, { min: 1, max: 1000 });
  if (inFlight === 'invalid') problems.push({ setting: 'HOLA_MCP_MAX_IN_FLIGHT', reason: 'max-in-flight-invalid' });

  const exposureRaw = clean(env.HOLA_MCP_EXPOSURE);
  let exposure: 'private' | 'public' = 'private';
  if (exposureRaw === 'public') exposure = 'public';
  else if (exposureRaw !== undefined && exposureRaw !== 'private')
    problems.push({ setting: 'HOLA_MCP_EXPOSURE', reason: 'exposure-unsupported' });

  let privateSources: string[] = [...DEFAULT_MCP_PRIVATE_SOURCES];
  const sourcesRaw = clean(env.HOLA_MCP_PRIVATE_SOURCES);
  if (sourcesRaw !== undefined) {
    const entries = sourcesRaw.split(',').map((e) => e.trim());
    if (entries.every(validCidr)) privateSources = entries;
    else problems.push({ setting: 'HOLA_MCP_PRIVATE_SOURCES', reason: 'sources-invalid' });
  }

  const domainRaw = clean(env.HOLA_MCP_DOMAIN);
  let domain: string | undefined;
  if (domainRaw !== undefined) {
    if (validHost(domainRaw)) domain = domainRaw.toLowerCase();
    else problems.push({ setting: 'HOLA_MCP_DOMAIN', reason: 'domain-invalid' });
  }

  return {
    domain,
    exposure,
    privateSources,
    rateLimitPerMinute: typeof rate === 'number' ? rate : MCP_DEFAULT_RATE_LIMIT_PER_MINUTE,
    responseIdleTimeoutSeconds: typeof idle === 'number' ? idle : MCP_DEFAULT_RESPONSE_IDLE_TIMEOUT_SECONDS,
    maxInFlightRequests: typeof inFlight === 'number' ? inFlight : MCP_DEFAULT_MAX_IN_FLIGHT,
    problems,
  };
}
