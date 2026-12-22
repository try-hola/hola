import {
  MCP_TOOL_NAME_PATTERN,
  type McpAuditAction,
  type McpParticipationState,
  type McpStatusResponse,
} from '@hola/shared';

/** The tool-name grammar a grant accepts: the one `@hola/shared` exports, so the server, CLI and dashboard agree. */
export const TOOL_NAME_PATTERN: RegExp = MCP_TOOL_NAME_PATTERN;
/** Profile ids: `^[a-z][a-z0-9-]{0,31}$`, with `none` and `hola-*` reserved. */
export const PROFILE_ID_PATTERN = /^[a-z][a-z0-9-]{0,31}$/;
export const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const profileIdProblem = (id: string): string | null => {
  if (!PROFILE_ID_PATTERN.test(id)) return 'Use 1 to 32 lowercase letters, digits or hyphens, starting with a letter.';
  if (id === 'none' || id.startsWith('hola-')) return 'That id is reserved.';
  return null;
};

export const formatAt = (iso: string | undefined): string => {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString();
};

/** Shown for any refusal with HTTP 403: the server is the authority, the page only reports it. */
export const NEEDS_ADMINISTRATOR = 'This needs an administrator. Nothing was changed.';

type ErrorLike = {
  message?: string;
  statusCode?: number;
  status?: number;
  action?: string;
  code?: string;
};

export const isForbidden = (e: unknown): boolean => {
  const x = e as ErrorLike | null;
  return !!x && (x.statusCode === 403 || x.status === 403);
};

/** The operator-facing words for a failed MCP request: the server's message plus what to do next. */
export function describeMcpError(e: unknown, fallback = 'The request failed.'): string {
  if (isForbidden(e)) return NEEDS_ADMINISTRATOR;
  const x = e as ErrorLike | null;
  const message = x?.message && x.message.trim() ? x.message : fallback;
  return x?.action ? `${message} ${x.action}` : message;
}

const PARTICIPATION_LABEL: Record<McpParticipationState['state'], string> = {
  declared: 'Declared, not enabled',
  unused: 'Not in use',
  invalid: 'Cannot be enabled',
  'pending-consent': 'Waiting for consent',
  consented: 'Consented',
  active: 'Active',
  degraded: 'Degraded',
  denied: 'Held back',
};

export const participationLabel = (p: McpParticipationState): string =>
  `${PARTICIPATION_LABEL[p.state]}${p.reason ? ` (${p.reason})` : ''}`;

export const AUDIT_LABEL: Record<McpAuditAction, string> = {
  'provider.enable': 'MCP switched on',
  'provider.disable': 'MCP switched off',
  'exposure.set': 'Exposure changed',
  'reconcile.request': 'Reconcile requested',
  'gateway.apply': 'Gateway applied',
  'profile.create': 'Profile created',
  'profile.rename': 'Profile renamed',
  'profile.grants': 'Profile grants changed',
  'profile.delete': 'Profile deleted',
  'binding.create': 'Binding created',
  'binding.delete': 'Binding removed',
  'token.create': 'Token created',
  'token.rotate': 'Token rotated',
  'token.revoke': 'Token revoked',
  'restore.quarantine': 'Restore quarantine',
  'grant.mcp-consent': 'Endpoint consent given',
  'grant.mcp-revoke': 'Endpoint consent revoked',
  'grant.mcp-disable': 'App MCP disabled',
  'params.reconsent': 'Re-consent required',
  'tools.list': 'Tools listed',
};

/**
 * What the badge may say. "Healthy" needs the gateway AND the provider to say so in
 * the status the server gave; a stale status never claims it (D05-15).
 */
export function providerBadge(
  status: McpStatusResponse,
  stale: boolean,
): { label: string; tone: 'ok' | 'warn' | 'bad' | 'muted'; detail?: string } {
  if (status.effective === 'off') return { label: 'Off', tone: 'muted' };
  const gateway = status.gateway?.state;
  const provider = status.provider.state;
  let current: { label: string; tone: 'ok' | 'warn' | 'bad' | 'muted' };
  if (gateway === 'healthy' && provider === 'healthy') current = { label: 'Healthy', tone: 'ok' };
  else if (gateway === 'degraded' || provider === 'degraded') current = { label: 'Degraded', tone: 'bad' };
  else if (gateway === 'starting') current = { label: 'Starting', tone: 'warn' };
  else current = { label: 'On, not confirmed healthy', tone: 'warn' };
  return stale
    ? { label: 'Not confirmed', tone: 'warn', detail: `Last known state: ${current.label.toLowerCase()}` }
    : current;
}

/** Said wherever consent to a `bearer` endpoint is asked for (D05-10). */
export const BEARER_DISCLOSURE =
  'Every call through any granted profile uses this app’s credential, and Hola cannot narrow what that credential can do.';

/** `service:port/path` as the page names an endpoint's address inside the app. */
export const endpointAddress = (e: { service: string; port: number }, path: string): string =>
  `${e.service}:${e.port}${path}`;

/** Add or remove one id, returning a new set. */
export const toggled = (set: ReadonlySet<string>, id: string, on: boolean): Set<string> => {
  const next = new Set(set);
  if (on) next.add(id);
  else next.delete(id);
  return next;
};
