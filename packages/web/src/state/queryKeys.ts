// Centralized query keys shared by every server-state hook, mutation, and the
// SSE event handler. See specs/001-web-state-freshness/contracts/query-keys.md.

import type { GetDeploymentsRequest, JobStatus } from '@hola/shared';

export type JobsListKeyParams = {
  deploymentId?: string;
  status?: JobStatus;
  page?: number;
  limit?: number;
};

function normalizeParams<T extends Record<string, unknown>>(params: T): Record<string, unknown> {
  const normalized: Record<string, unknown> = {};
  for (const key of Object.keys(params).sort()) {
    const value = params[key];
    if (value !== undefined) {
      normalized[key] = value;
    }
  }
  return normalized;
}

export const queryKeys = {
  summary: ['summary'] as const,

  deployments: {
    all: ['deployments'] as const,
    list: (params: GetDeploymentsRequest) =>
      ['deployments', 'list', normalizeParams(params)] as const,
    detail: (id: string) => ['deployments', 'detail', id] as const,
    config: (id: string) => ['deployments', 'config', id] as const,
    tailscaleIngress: (id: string) => ['deployments', 'tailscale-ingress', id] as const,
    profiles: (id: string) => ['deployments', 'profiles', id] as const,
    updateCheck: (id: string) => ['deployments', 'update-check', id] as const,
    history: (id: string, page: number) =>
      ['deployments', 'history', id, page] as const,
  },

  // Browser sessions (spec 012): administrator-only, never derived from SSE.
  sessions: ['sessions'] as const,

  // MCP control plane (spec 002, slice 05). Status is refreshed by the `mcp_update`
  // event; everything else is read on demand and after the operator's own changes.
  mcp: {
    all: ['mcp'] as const,
    status: ['mcp', 'status'] as const,
    targets: ['mcp', 'targets'] as const,
    profiles: ['mcp', 'profiles'] as const,
    tokens: ['mcp', 'tokens'] as const,
    bindings: ['mcp', 'bindings'] as const,
    observations: ['mcp', 'observations'] as const,
    audit: (source: 'control' | 'decisions') => ['mcp', 'audit', source] as const,
    clientSetup: ['mcp', 'client-setup'] as const,
  },

  // Who the signed-in principal is, and what it may do (`GET /api/me`).
  me: ['me'] as const,

  jobs: {
    all: ['jobs'] as const,
    list: (params: JobsListKeyParams) => ['jobs', 'list', normalizeParams(params)] as const,
    detail: (id: string) => ['jobs', 'detail', id] as const,
  },
} as const;
