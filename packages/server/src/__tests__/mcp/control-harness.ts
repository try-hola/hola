/**
 * A route-level world for the MCP control plane (spec 002, slice 05): the in-process server with its
 * MCP runtime and aggregation service swapped for Mocks that a test can drive. Not a test file.
 */
import type { McpAuditEvent } from '@hola/shared';

import type { DeploymentService } from '../../services/core/deployment';
import { MockMcpProviderSwitch } from '../../services/core/mcp/provider-switch';
import { MockMcpAggregationService } from '../../services/core/mcp-aggregation';
import { MockMcpGatewayService } from '../../services/core/mcp/gateway';
import { buildAccessParts } from '../../services/core/mcp/runtime-access';
import { createMockMcpRuntime } from '../../services/core/mcp/runtime';
import type { McpRuntime } from '../../services/core/mcp/types';
import { getServices } from '../../services/simple-factory';
import { setupTestServer, teardownTestServer, TEST_BASE_URL } from '../utils/server';
import { FakeProvisioner } from './access-harness';

export interface ControlWorld {
  rt: McpRuntime;
  mcp: MockMcpAggregationService;
  gateway: MockMcpGatewayService;
  provisioner: FakeProvisioner;
  /** Every request made through `call`, `{ method, path }`. */
  /** Put everything back, including the global `fetch` the in-process server replaces. */
  restore(): Promise<void>;
  /** The audit events the Mock log has recorded. */
  audit(): McpAuditEvent[];
  call(method: string, path: string, body?: unknown, headers?: Record<string, string>): 
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- a test reads arbitrary JSON
    Promise<{ status: number; headers: Headers; text: string; body: any }>;
}

export interface ControlWorldOptions {
  /** Host gate on (default). */
  enabled?: boolean;
  /** Build the Real access service over Mock files instead of the Mock one (default false). */
  realAccess?: boolean;
  env?: NodeJS.ProcessEnv;
}

const KEYS = ['mcpRuntime', 'mcp'] as const;

export async function controlWorld(options: ControlWorldOptions = {}): Promise<ControlWorld> {
  await setupTestServer();
  const services = getServices() as unknown as Record<string, unknown>;
  const saved = Object.fromEntries(KEYS.map((k) => [k, services[k]]));
  const enabled = options.enabled ?? true;
  const rt = createMockMcpRuntime({ enabled });
  const gateway = new MockMcpGatewayService();
  rt.gateway = gateway;
  const env: NodeJS.ProcessEnv = options.env ?? { HOLA_AUTH_MODE: 'none', HOLA_MCP_DOMAIN: 'mcp.example.test' };
  // The routes read the process environment; the world pins the MCP-relevant keys for its lifetime.
  const savedEnv: Record<string, string | undefined> = {};
  for (const key of new Set([...Object.keys(process.env).filter((k) => k.startsWith('HOLA_MCP_') || k === 'HOLA_AUTH_MODE'), ...Object.keys(env)])) {
    savedEnv[key] = process.env[key];
    delete process.env[key];
  }
  Object.assign(process.env, env);
  (rt as { providerSwitch: unknown }).providerSwitch = new MockMcpProviderSwitch({ hostGate: enabled, env });
  const provisioner = new FakeProvisioner();
  if (options.realAccess) {
    buildAccessParts(rt, rt.deps);
    await rt.access.start(undefined);
  }
  const mcp = new MockMcpAggregationService();
  mcp.provider = enabled;
  mcp.setOperatorSource(() => rt.providerSwitch);
  mcp.setGatewaySource(() => rt.status().gateway);
  rt.bindDeployments(services.deployments as DeploymentService);
  services.mcpRuntime = rt;
  services.mcp = mcp;
  return {
    rt,
    mcp,
    gateway,
    provisioner,
    audit: () => (rt.audit as unknown as { events: McpAuditEvent[] }).events,
    async restore() {
      for (const k of KEYS) services[k] = saved[k];
      for (const [k, v] of Object.entries(savedEnv)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
      await teardownTestServer();
    },
    async call(method, path, body, headers = {}) {
      const res = await fetch(`${TEST_BASE_URL}${path}`, {
        method,
        headers: { 'content-type': 'application/json', ...headers },
        ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }),
      });
      const text = await res.text();
      let parsed: unknown;
      try {
        parsed = text ? JSON.parse(text) : undefined;
      } catch {
        parsed = undefined;
      }
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- a test reads arbitrary JSON
      return { status: res.status, headers: res.headers, text, body: parsed as any };
    },
  };
}
