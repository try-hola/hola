/**
 * A fake SDK and output capture for the `hola mcp` command tests (spec 002, slice 05, Phase 10).
 * Not a test file: it holds no `describe`.
 */
import { vi } from 'vitest';
import { HolaApiError, type HolaSdk } from '@hola/sdk';
import type {
  McpAuditPage,
  McpClientSetup,
  McpProfile,
  McpStatusResponse,
  McpSubjectBinding,
  McpTargetRow,
  McpTokenCreated,
  McpTokenMetadata,
  McpToolListing,
  McpToolObservations,
} from '@hola/shared';

import type { McpInjected } from '../commands/mcp';

export const TOKEN = 'hola_mcp_abcdefghijkl_' + 'Q'.repeat(43);

export const STATUS = {
  hostGate: { enabled: true },
  operatorSwitch: { state: 'on', reason: 'operator', changedAt: '2026-12-19T00:00:00Z' },
  effective: 'on',
  provider: { state: 'healthy' },
  exposure: { mode: 'private', source: 'default' },
  endpoint: { url: 'https://mcp.example.test/mcp', route: 'emitted' },
  settingsProblems: [],
  auth: { holaTokens: true, oauth: { state: 'not-offered' } },
  gateway: {
    state: 'healthy',
    desiredGeneration: 4,
    appliedGeneration: 4,
    barrier: { profiles: 0 },
    route: 'emitted',
    limits: { rateLimitPerMinute: 600, responseIdleTimeoutSeconds: 120, maxInFlightRequests: 64 },
    concurrencyBound: 'ingress',
    toolNames: 'complete',
    targets: [],
  },
  access: { state: 'ready' },
  counts: {
    targets: { active: 1, pending: 0, degraded: 0, withdrawn: 0 },
    pendingConsent: 1,
    profiles: 1,
    activeTokens: 2,
    bindings: 0,
  },
  tools: { observed: 'complete', longNames: 0, reviewsPending: 0 },
  checkedAt: '2026-12-19T00:00:00Z',
} as unknown as McpStatusResponse;

export const ROWS = [
  {
    deploymentId: 'gitea-ab12cd34',
    deploymentName: 'gitea',
    app: 'gitea',
    endpointId: 'api',
    targetId: 'abcdefghij',
    participation: { endpointId: 'api', state: 'active' },
    target: { targetId: 'abcdefghij', deploymentId: 'gitea-ab12cd34', endpointId: 'api', state: 'active' },
    appState: 'running',
    tools: { count: 3, longNames: 0, listed: true, observedAt: '2026-12-19T00:00:00Z' },
    grantedProfiles: 1,
  },
  {
    deploymentId: 'gitea-ab12cd34',
    deploymentName: 'gitea',
    app: 'gitea',
    endpointId: 'admin',
    participation: { endpointId: 'admin', state: 'pending-consent' },
    appState: 'running',
    grantedProfiles: 0,
  },
] as unknown as McpTargetRow[];

export const PROFILE = {
  id: 'dev',
  name: 'Developers',
  grants: [
    {
      deploymentId: 'gitea-ab12cd34',
      endpointId: 'api',
      targetId: 'abcdefghij',
      tools: { kind: 'tools', names: ['read'] },
      state: 'current',
    },
    {
      deploymentId: 'old-dep',
      endpointId: 'gone',
      targetId: 'zzzzzzzzzz',
      tools: { kind: 'tools', names: ['x'] },
      state: 'stale',
    },
  ],
  tokenCount: 1,
  bindingCount: 0,
} as unknown as McpProfile;

export const TOKEN_META: McpTokenMetadata = {
  id: 'abcdefghijkl',
  name: 'laptop',
  profile: 'dev',
  createdAt: '2026-12-19T00:00:00Z',
  expiresAt: '2027-03-19T00:00:00Z',
  state: 'active',
};
export const TOKEN_CREATED: McpTokenCreated = { ...TOKEN_META, token: TOKEN };

export const DETAIL = {
  id: 'gitea-ab12cd34',
  name: 'gitea',
  contracts: {
    mcp: {
      endpoints: [
        { id: 'api', transport: 'streamable-http', service: 'app', port: 3000, path: '/mcp', auth: { mode: 'none' } },
        {
          id: 'admin',
          transport: 'streamable-http',
          service: 'app',
          port: 3000,
          path: '/admin/mcp',
          auth: { mode: 'bearer', secretEnv: 'ADMIN_TOKEN' },
        },
        { id: 'done', transport: 'streamable-http', service: 'app', port: 3000, path: '/done', auth: { mode: 'none' } },
      ],
      resolution: {},
      participation: [
        { endpointId: 'api', state: 'pending-consent' },
        { endpointId: 'admin', state: 'pending-consent' },
        { endpointId: 'done', state: 'active' },
      ],
    },
  },
} as never;

export type Call = { fn: string; args: unknown[] };

export function makeWorld(overrides: Record<string, unknown> = {}) {
  const calls: Call[] = [];
  const rec = <T>(fn: string, value: T | ((...args: unknown[]) => T)) =>
    vi.fn(async (...args: unknown[]) => {
      calls.push({ fn, args });
      return typeof value === 'function' ? (value as (...a: unknown[]) => T)(...args) : value;
    });
  const sdk = {
    mcp: {
      status: rec('status', STATUS),
      targets: rec('targets', ROWS),
      setProvider: rec('setProvider', STATUS),
      reconcile: rec('reconcile', { requestedAt: '2026-12-19T00:00:00Z', desiredGeneration: 5 }),
      profiles: {
        list: rec('profiles.list', [PROFILE]),
        create: rec('profiles.create', (data: unknown) => ({
          ...(data as object),
          grants: [],
          tokenCount: 0,
          bindingCount: 0,
        })),
        rename: rec('profiles.rename', (id: unknown, name: unknown) => ({ ...PROFILE, id, name })),
        setGrants: rec('profiles.setGrants', (id: unknown, grants: unknown) => ({ ...PROFILE, id, grants })),
        remove: rec('profiles.remove', undefined),
      },
      bindings: {
        list: rec('bindings.list', [
          {
            userUuid: '11111111-2222-3333-4444-555555555555',
            username: 'alice',
            profile: 'dev',
            boundAt: '2026-12-19T00:00:00Z',
          },
        ] as McpSubjectBinding[]),
        bind: rec('bindings.bind', (userUuid: unknown, profile: unknown) => ({
          userUuid,
          profile,
          boundAt: '2026-12-19T00:00:00Z',
        })),
        unbind: rec('bindings.unbind', undefined),
      },
      tokens: {
        list: rec('tokens.list', [TOKEN_META]),
        create: rec('tokens.create', TOKEN_CREATED),
        rotate: rec('tokens.rotate', TOKEN_CREATED),
        revoke: rec('tokens.revoke', undefined),
      },
      tools: {
        list: rec('tools.list', {
          listedAt: '2026-12-19T00:00:00Z',
          profile: 'dev',
          generation: 4,
          protocolVersion: '2025-06-18',
          targets: [
            {
              targetId: 'abcdefghij',
              deploymentId: 'gitea-ab12cd34',
              endpointId: 'api',
              tools: [{ name: 'read', publicName: 'abcdefghij_read', long: false }],
            },
          ],
          unmatched: 0,
          notCovered: [],
          truncated: false,
          reviews: [],
        } as McpToolListing),
        observations: rec('tools.observations', {
          targets: [
            { targetId: 'abcdefghij', names: ['read', 'write'], observedAt: '2026-12-19T00:00:00Z', generation: 4 },
          ],
          reviews: [
            { profile: 'dev', targetId: 'abcdefghij', acknowledgedAt: '2026-12-18T00:00:00Z', added: ['write'] },
          ],
        } as McpToolObservations),
      },
      audit: rec('audit', {
        source: 'control',
        events: [
          { at: '2026-12-19T00:00:00Z', action: 'token.create', by: 'admin', target: 'abcdefghijkl', outcome: 'ok' },
        ],
        truncated: false,
      } as McpAuditPage),
      clientSetup: rec('clientSetup', {
        endpoint: 'https://mcp.example.test/mcp',
        exposure: 'private',
        configurations: [
          {
            id: 'streamable-http-bearer',
            label: 'Streamable HTTP, Authorization: Bearer header',
            proof: 'harness',
            proofRow: 'J1',
            snippet: 'curl -H "Authorization: Bearer <HOLA_MCP_TOKEN>" https://mcp.example.test/mcp',
          },
        ],
        namedClients: [{ name: 'Cursor', status: 'NOT RUN', note: 'Not yet qualified' }],
        notes: ['Refresh the client after a grant changes.'],
      } as McpClientSetup),
    },
    deployments: {
      byId: rec('deployments.byId', DETAIL),
      grants: {
        add: rec('grants.add', { deploymentId: 'gitea-ab12cd34' }),
        revoke: rec('grants.revoke', { deploymentId: 'gitea-ab12cd34' }),
      },
    },
    jobs: { byId: rec('jobs.byId', { status: 'completed' }) },
    ...overrides,
  };
  return { sdk: sdk as unknown as HolaSdk, raw: sdk, calls, names: () => calls.map((c) => c.fn) };
}

/** What a run printed, split by stream. The token sink is the one deliberate place a token may go. */
export function capture() {
  const out: string[] = [];
  const err: string[] = [];
  const token: string[] = [];
  vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => void out.push(a.join(' ')));
  vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => void err.push(a.join(' ')));
  vi.spyOn(console, 'warn').mockImplementation((...a: unknown[]) => void err.push(a.join(' ')));
  const injected = (world: ReturnType<typeof makeWorld>, extra: Partial<McpInjected> = {}): McpInjected => ({
    sdk: world.sdk,
    isTTY: false,
    stdout: { write: async (text: string) => void token.push(text) },
    ...extra,
  });
  return { out, err, token, injected, stdout: () => out.join('\n'), stderr: () => err.join('\n') };
}

export function apiError(
  status: number,
  code: string,
  message = 'refused',
  extra: { action?: string; reason?: string; requestId?: string } = {},
) {
  return new HolaApiError(message, status, { code, requestId: 'req-1', ...extra });
}
