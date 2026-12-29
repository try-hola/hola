import { vi } from 'vitest';
import type {
  McpAuditPage,
  McpClientSetup,
  McpProfile,
  McpProfileGrant,
  McpProviderUpdate,
  McpProviderUpdateResponse,
  McpStatusResponse,
  McpSubjectBinding,
  McpTargetRow,
  McpTokenCreated,
  McpTokenMetadata,
  McpToolListing,
  McpToolObservations,
  Principal,
} from '@hola/shared';

/**
 * A stateful in-memory stand-in for the MCP control API, shared by the web tests.
 * `api` is what `utils/api-hybrid` exposes as `api.mcp`; `db` is what the server
 * "holds"; `calls` records every call so a test can assert that nothing was sent.
 */

export const ADMIN: Principal = {
  id: 'admin',
  type: 'user',
  name: 'Administrator',
  roles: ['admin'],
  capabilities: ['*'],
};
export const READ_ONLY: Principal = {
  id: 'viewer',
  type: 'user',
  name: 'Viewer',
  roles: ['viewer'],
  capabilities: ['read:system', 'read:deployments', 'read:catalog'],
};
export const GRANT_MANAGER: Principal = {
  id: 'grants',
  type: 'user',
  name: 'Grant manager',
  roles: [],
  capabilities: ['read:system', 'manage:grants'],
};

export const status = (over: Partial<McpStatusResponse> = {}): McpStatusResponse => ({
  hostGate: { enabled: true },
  operatorSwitch: {
    state: 'on',
    reason: 'operator',
    changedAt: '2026-12-18T10:00:00.000Z',
    changedBy: 'Administrator',
  },
  effective: 'on',
  provider: { state: 'healthy' },
  exposure: { mode: 'private', source: 'operator' },
  endpoint: { url: 'https://mcp.hola.example/mcp', route: 'emitted' },
  settingsProblems: [],
  auth: { holaTokens: true, oauth: { state: 'not-offered' } },
  gateway: {
    state: 'healthy',
    desiredGeneration: 4,
    appliedGeneration: 4,
    barrier: { profiles: 0 },
    route: 'emitted',
    limits: { rateLimitPerMinute: 600, responseIdleTimeoutSeconds: 60, maxInFlightRequests: 64 },
    concurrencyBound: 'ingress',
    toolNames: 'not-observed',
    targets: [],
  },
  access: { state: 'ready' },
  counts: {
    targets: { active: 2, pending: 0, degraded: 0, withdrawn: 0 },
    pendingConsent: 0,
    profiles: 1,
    activeTokens: 1,
    bindings: 0,
  },
  tools: { observed: 'not-observed', longNames: 0, reviewsPending: 0 },
  checkedAt: '2026-12-19T09:00:00.000Z',
  ...over,
});

export const offStatus = (): McpStatusResponse =>
  status({
    effective: 'off',
    operatorSwitch: { state: 'off', reason: 'operator', changedAt: '2026-12-18T10:00:00.000Z' },
    provider: { state: 'denied', reason: 'operator-disabled' },
    gateway: undefined,
    endpoint: { route: 'withheld', routeReason: 'provider-disabled' },
  });

export const targetRow = (over: Partial<McpTargetRow> = {}): McpTargetRow => ({
  deploymentId: 'notes-aaa111',
  deploymentName: 'Team notes',
  app: 'notes',
  endpointId: 'main',
  targetId: 'ledgeraaaaaa',
  participation: { endpointId: 'main', state: 'active' },
  target: { targetId: 'ledgeraaaaaa', deploymentId: 'notes-aaa111', endpointId: 'main', state: 'active' },
  appState: 'running',
  grantedProfiles: 1,
  ...over,
});

export const profile = (over: Partial<McpProfile> = {}): McpProfile => ({
  id: 'ops',
  name: 'Operations',
  grants: [],
  tokenCount: 0,
  bindingCount: 0,
  ...over,
});

export const tokenMeta = (over: Partial<McpTokenMetadata> = {}): McpTokenMetadata => ({
  id: 'abcdefghijkl',
  name: 'laptop',
  profile: 'ops',
  createdAt: '2026-12-10T10:00:00.000Z',
  expiresAt: '2027-03-10T10:00:00.000Z',
  state: 'active',
  ...over,
});

export const TOKEN_VALUE = 'hola_mcp_abcdefghijkl_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';

export const clientSetup = (): McpClientSetup => ({
  endpoint: 'https://mcp.hola.example/mcp',
  exposure: 'private',
  configurations: [
    {
      id: 'streamable-http-bearer',
      label: 'Streamable HTTP, bearer token',
      proof: 'harness',
      proofRow: 'J1',
      snippet: 'curl -H "Authorization: Bearer <HOLA_MCP_TOKEN>" https://mcp.hola.example/mcp',
    },
  ],
  namedClients: [{ name: 'Example Desktop', status: 'NOT RUN', note: 'Qualified in slice 07.' }],
  notes: ['Tool lists refresh when a client reconnects.'],
});

export interface FakeDb {
  principal: Principal;
  status: McpStatusResponse;
  targets: McpTargetRow[];
  profiles: McpProfile[];
  tokens: McpTokenMetadata[];
  bindings: McpSubjectBinding[];
  observations: McpToolObservations;
  listing: McpToolListing;
  clientSetup: McpClientSetup;
  control: McpAuditPage;
  decisions: McpAuditPage;
}

export function createFakeMcp() {
  const db: FakeDb = {
    principal: ADMIN,
    status: status(),
    targets: [targetRow()],
    profiles: [profile()],
    tokens: [],
    bindings: [],
    observations: { targets: [], reviews: [] },
    listing: {
      listedAt: '2026-12-19T09:05:00.000Z',
      generation: 4,
      protocolVersion: '2025-11-25',
      targets: [],
      unmatched: 0,
      notCovered: [],
      truncated: false,
      reviews: [],
    },
    clientSetup: clientSetup(),
    control: { source: 'control', events: [], truncated: false },
    decisions: { source: 'decisions', entries: [], truncated: false, adapter: 'read', dropped: 0 },
  };
  const calls: { name: string; args: unknown[] }[] = [];
  const failures = new Map<string, unknown>();

  /** Wrap a method so it records the call and can be made to fail by name. */
  const op = <A extends unknown[], R>(name: string, impl: (...args: A) => R | Promise<R>) =>
    vi.fn(async (...args: A): Promise<R> => {
      calls.push({ name, args });
      if (failures.has(name)) throw failures.get(name);
      return impl(...args);
    });

  let tokenSeq = 0;
  const api = {
    status: op('status', () => db.status),
    targets: op('targets', () => db.targets),
    // The server's rule (#820): a change writes the switch; an enable with no switch recorded
    // while MCP is already on records it without a change; anything else writes nothing.
    setProvider: op('setProvider', (update: McpProviderUpdate): McpProviderUpdateResponse => {
      let result: { changed: boolean; recorded: boolean } | undefined;
      if (update.enabled !== undefined) {
        const wasOn = db.status.effective === 'on';
        const unrecorded = db.status.operatorSwitch.state === 'absent';
        result =
          update.enabled === wasOn
            ? { changed: false, recorded: update.enabled && unrecorded }
            : { changed: true, recorded: true };
        if (result.recorded) db.status = update.enabled ? status() : offStatus();
      }
      if (update.exposure) {
        db.status = { ...db.status, exposure: { mode: update.exposure, source: 'operator' } };
      }
      return result ? { ...db.status, ...result } : db.status;
    }),
    reconcile: op('reconcile', () => ({ requestedAt: '2026-12-19T09:10:00.000Z', desiredGeneration: 5 })),
    profiles: {
      list: op('profiles.list', () => db.profiles),
      create: op('profiles.create', (data: { id: string; name: string }) => {
        const p = profile({ id: data.id, name: data.name });
        db.profiles = [...db.profiles, p];
        return p;
      }),
      rename: op('profiles.rename', (id: string, name: string) => {
        db.profiles = db.profiles.map((p) => (p.id === id ? { ...p, name } : p));
        return db.profiles.find((p) => p.id === id)!;
      }),
      setGrants: op('profiles.setGrants', (id: string, grants: McpProfileGrant[]) => {
        db.profiles = db.profiles.map((p) =>
          p.id === id ? { ...p, grants: grants.map((g) => ({ ...g, state: 'current' as const })) } : p,
        );
        return db.profiles.find((p) => p.id === id)!;
      }),
      remove: op('profiles.remove', (id: string) => {
        db.profiles = db.profiles.filter((p) => p.id !== id);
      }),
    },
    bindings: {
      list: op('bindings.list', () => db.bindings),
      bind: op('bindings.bind', (userUuid: string, profileId: string) => {
        const b: McpSubjectBinding = { userUuid, profile: profileId, boundAt: '2026-12-19T09:00:00.000Z' };
        db.bindings = [...db.bindings.filter((x) => x.userUuid !== userUuid), b];
        return b;
      }),
      unbind: op('bindings.unbind', (userUuid: string) => {
        db.bindings = db.bindings.filter((b) => b.userUuid !== userUuid);
      }),
    },
    tokens: {
      list: op('tokens.list', () => db.tokens),
      create: op(
        'tokens.create',
        (data: { name: string; profile: string; expiresInDays?: number }): McpTokenCreated => {
          tokenSeq += 1;
          const meta = tokenMeta({
            id: `tok${String(tokenSeq).padStart(9, 'a')}`,
            name: data.name,
            profile: data.profile,
          });
          db.tokens = [...db.tokens, meta];
          return { ...meta, token: TOKEN_VALUE };
        },
      ),
      rotate: op('tokens.rotate', (id: string): McpTokenCreated => {
        const old = db.tokens.find((t) => t.id === id)!;
        const next = tokenMeta({ id: 'rotatedaaaaa', name: old.name, profile: old.profile });
        db.tokens = db.tokens
          .map((t) => (t.id === id ? { ...t, state: 'revoked' as const, revokedReason: 'rotated' } : t))
          .concat(next);
        return { ...next, token: TOKEN_VALUE };
      }),
      revoke: op('tokens.revoke', (id: string) => {
        db.tokens = db.tokens.map((t) => (t.id === id ? { ...t, state: 'revoked' as const } : t));
      }),
    },
    tools: {
      list: op('tools.list', (_credential: string) => db.listing),
      observations: op('tools.observations', () => db.observations),
    },
    audit: op('audit', (params: { source?: 'control' | 'decisions'; limit?: number; before?: string }) =>
      params.source === 'decisions' ? db.decisions : db.control,
    ),
    clientSetup: op('clientSetup', () => db.clientSetup),
  };

  const me = vi.fn(async () => db.principal);

  /** The slice of `utils/api-hybrid` the MCP pages read. */
  const hybrid = { me, mcp: api };

  const callsOf = (name: string) => calls.filter((c) => c.name === name);
  return { api, hybrid, db, calls, callsOf, failures };
}

export type FakeMcp = ReturnType<typeof createFakeMcp>;

/** An error shaped like the web's enhanced fetch error for an HTTP status. */
export const httpError = (statusCode: number, message: string, extra: Record<string, unknown> = {}) =>
  Object.assign(new Error(message), { statusCode, ...extra });
