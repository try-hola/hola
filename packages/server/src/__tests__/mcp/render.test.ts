/* eslint-disable @typescript-eslint/no-explicit-any -- the documents are parsed YAML, read untyped on purpose */
/**
 * The gateway configuration renderer (spec 002, slice 03, contracts/gateway-config.md § Rendering
 * rules 1–9): golden files, the strip lists, the condition and rule text, the method allowlist,
 * the never-generated list and the grammar refusals (including YAML and CEL injection attempts).
 * The golden documents were validated with the pinned image's `--validate-only` in the Docker-gated
 * suite (`integration/mcp-gateway.it.ts`); this file never regenerates one.
 */
import { describe, test, expect } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYAML } from 'yaml';

import {
  MCP_ALLOWED_METHODS,
  MCP_NEUTRALIZED_UPSTREAM_STATUSES,
  MCP_ROUTE_STRIP_HEADERS,
  MCP_STRIP_HEADERS,
  MCP_UPSTREAM_ERROR_CODE,
  MCP_UPSTREAM_ERROR_STATUS,
  longToolNames,
  renderBootstrapConfig,
  renderGatewayConfig,
} from '../../services/core/mcp/render';
import type { McpRenderInput } from '../../services/core/mcp/types';

const GOLDEN = join(import.meta.dir, '../fixtures/mcp/render');
const golden = (name: string) => readFileSync(join(GOLDEN, name), 'utf8');

const T1 = 'aaaaaaaaaa';
const T2 = 'bbbbbbbbbb';

function input(over: Partial<McpRenderInput> = {}): McpRenderInput {
  return {
    generation: 7,
    frontCidrs: ['172.18.0.0/16'],
    adapter: { ip: '172.18.0.9', port: 9001 },
    limits: { rateLimitPerMinute: 600, responseIdleTimeoutSeconds: 120 },
    targets: [
      {
        targetId: T2,
        ip: '10.9.0.3',
        port: 8080,
        path: '/mcp',
        auth: 'bearer',
        deploymentId: 'dep2',
        endpointId: 'api',
      },
      {
        targetId: T1,
        ip: '10.8.0.2',
        port: 3000,
        path: '/v1/mcp',
        auth: 'none',
        deploymentId: 'dep1',
        endpointId: 'api',
      },
    ],
    profiles: [
      {
        id: 'reader',
        grants: [
          { targetId: T2, tools: { kind: 'tools', names: ['search', 'echo'] } },
          { targetId: T1, tools: { kind: 'all' } },
        ],
      },
      { id: 'admin', grants: [{ targetId: T2, tools: { kind: 'all' } }] },
    ],
    ...over,
  };
}

type Doc = {
  config: Record<string, unknown>;
  frontendPolicies: { networkAuthorization: { rules: { allow: string }[] } };
  gateways: unknown;
  binds?: unknown;
  routes: {
    name: string;
    matches: unknown;
    policies: Record<string, any>;
    backends?: { mcp: Record<string, any> }[];
  }[];
};
const doc = (text: string) => parseYAML(text) as Doc;
const mcpRoute = (d: Doc) => d.routes.find((r) => r.name.startsWith('hola-mcp-g'))!;

describe('golden documents', () => {
  test('two targets, two profiles, bearer and none, all and tools scopes', () => {
    expect(renderGatewayConfig(input())).toBe(golden('two-targets.yaml'));
  });

  test('with the protected-resource metadata route', () => {
    const text = renderGatewayConfig(
      input({
        prm: {
          resource: 'https://mcp.example.test/mcp',
          authorizationServers: ['https://auth.example.test/application/o/hola-mcp/'],
          scopesSupported: ['hola:mcp'],
        },
      }),
    );
    expect(text).toBe(golden('with-prm.yaml'));
  });

  test('one target: no target condition (the pinned gateway refuses one), and the route-level rule keeps other profiles out', () => {
    const text = renderGatewayConfig(
      input({
        targets: [input().targets[1]!],
        profiles: [{ id: 'reader', grants: [{ targetId: T1, tools: { kind: 'all' } }] }],
      }),
    );
    expect(text).toBe(golden('one-target.yaml'));
    expect(text).not.toContain("condition: 'extauthz.profile in");
    expect(mcpRoute(doc(text)).policies.authorization.rules).toEqual([{ allow: 'extauthz.profile in ["reader"]' }]);
  });

  test('two or more targets: each carries its own condition, and the route-level rule is the union of the granted profiles', () => {
    const d = doc(renderGatewayConfig(input()));
    const targets = mcpRoute(d).backends![0]!.mcp.targets as Array<{ name: string; condition?: string }>;
    expect(targets.map((t) => t.condition)).toEqual([
      'extauthz.profile in ["reader"]',
      'extauthz.profile in ["admin", "reader"]',
    ]);
    expect(mcpRoute(d).policies.authorization.rules).toEqual([{ allow: 'extauthz.profile in ["admin", "reader"]' }]);
  });

  test('no targets and no profiles renders an empty target list and a rule that allows nothing', () => {
    expect(renderGatewayConfig(input({ targets: [], profiles: [] }))).toBe(golden('empty.yaml'));
  });

  test('identical input gives byte-identical output, whatever the input order', () => {
    const a = input();
    const b = input({
      targets: [...a.targets].reverse(),
      profiles: [...a.profiles].reverse().map((p) => ({ ...p, grants: [...p.grants].reverse() })),
    });
    expect(renderGatewayConfig(a)).toBe(renderGatewayConfig(b));
    expect(renderGatewayConfig(a)).toBe(renderGatewayConfig(structuredClone(a)));
  });
});

describe('structure', () => {
  test('rule 1/2: the routes form, with the /mcp route named hola-mcp-g<generation>', () => {
    const d = doc(renderGatewayConfig(input()));
    expect(d.gateways).toEqual({ default: { port: 3000 } });
    expect(d.binds).toBeUndefined();
    expect(d.routes.map((r) => r.name)).toEqual(['hola-mcp-g7']);
    expect(d.routes[0]!.matches).toEqual([{ path: { exact: '/mcp' } }]);
  });

  test('the config section: unix-socket admin, stats and readiness, read-only storage, DNS cap, no IPv6', () => {
    expect(doc(renderGatewayConfig(input())).config).toEqual({
      enableIpv6: false,
      adminAddr: 'unix:/run/agentgateway/admin.sock',
      statsAddr: 'unix:/run/agentgateway/stats.sock',
      readinessAddr: 'unix:/run/agentgateway/ready.sock',
      storage: { mode: 'readOnly' },
      dns: { maxTtl: '5s' },
    });
  });

  test('rule 9: the front rule allows each front CIDR, joined with ||, and never sits on the route', () => {
    const d = doc(renderGatewayConfig(input({ frontCidrs: ['172.18.0.0/16', '10.0.0.0/24'] })));
    expect(d.frontendPolicies.networkAuthorization.rules).toEqual([
      { allow: 'cidr("10.0.0.0/24").containsIP(source.address) || cidr("172.18.0.0/16").containsIP(source.address)' },
    ]);
    // The route-level rule is about profiles, never about the network.
    expect(JSON.stringify(mcpRoute(d).policies.authorization)).not.toContain('cidr(');
  });

  test("the front rule admits a source on hola and refuses one on an app network, Traefik's own included (#779)", () => {
    // The sources the rendered rule admits, evaluated as the gateway does: IPv4 containment in each CIDR.
    const rule = doc(renderGatewayConfig(input({ frontCidrs: ['172.18.0.0/16'] }))).frontendPolicies
      .networkAuthorization.rules;
    expect(rule).toHaveLength(1);
    const cidrs = [...rule[0]!.allow.matchAll(/cidr\("([^"]+)"\)\.containsIP\(source\.address\)/g)].map((m) => m[1]!);
    expect(rule[0]!.allow).toBe(cidrs.map((c) => `cidr("${c}").containsIP(source.address)`).join(' || '));
    expect(cidrs).toEqual(['172.18.0.0/16']);
    const toInt = (ip: string) => ip.split('.').reduce((n, o) => n * 256 + Number(o), 0);
    const admits = (ip: string) =>
      cidrs.some((c) => {
        const [net, bits] = c.split('/');
        const size = 2 ** (32 - Number(bits));
        return Math.floor(toInt(ip) / size) === Math.floor(toInt(net!) / size);
      });
    expect(admits('172.18.0.2')).toBe(true); // Traefik on hola: the only way the MCP route reaches the gateway
    expect(admits('172.21.0.3')).toBe(false); // Traefik on an app network it shares with the gateway
    expect(admits('172.21.0.7')).toBe(false); // an app container on that network
  });

  test('rule 3: extAuthz by the adapter address, 503 on failure, only authorization, x-api-key and origin forwarded', () => {
    const e = mcpRoute(doc(renderGatewayConfig(input()))).policies.extAuthz;
    expect(e.host).toBe('172.18.0.9:9001');
    expect(e.failureMode).toEqual({ denyWithStatus: 503 });
    expect(e.includeRequestHeaders).toEqual(['authorization', 'x-api-key', 'origin']);
    expect(e.protocol.http.metadata).toEqual({
      profile: 'json(response.body).profile',
      principal: 'json(response.body).principal',
    });
  });

  test('the route strip list has 27 exact names, the per-target list 26 and no wildcard', () => {
    expect(MCP_STRIP_HEADERS).toHaveLength(26);
    expect(MCP_ROUTE_STRIP_HEADERS).toHaveLength(27);
    expect(MCP_ROUTE_STRIP_HEADERS[0]).toBe('authorization');
    for (const h of MCP_ROUTE_STRIP_HEADERS) expect(h).toMatch(/^[a-z0-9-]+$/);
    const route = mcpRoute(doc(renderGatewayConfig(input())));
    expect(route.policies.requestHeaderModifier.remove).toEqual([...MCP_ROUTE_STRIP_HEADERS]);
  });

  test('no `authorization` strip beside a backendAuth target; one beside a target without credentials', () => {
    const targets = mcpRoute(doc(renderGatewayConfig(input()))).backends![0]!.mcp.targets as {
      name: string;
      policies: any;
    }[];
    const bearer = targets.find((t) => t.name === T2)!;
    const none = targets.find((t) => t.name === T1)!;
    expect(bearer.policies.backendAuth).toEqual({ key: { file: `/run/secrets/hola-mcp/${T2}.token` } });
    expect(bearer.policies.requestHeaderModifier.remove).toEqual([...MCP_STRIP_HEADERS]);
    expect(bearer.policies.requestHeaderModifier.remove).not.toContain('authorization');
    expect(none.policies.backendAuth).toBeUndefined();
    expect(none.policies.requestHeaderModifier.remove).toEqual([...MCP_ROUTE_STRIP_HEADERS]);
  });

  test('slice 06 (Pending 11 (a)): every target sets Host to its own <ip>:<port>; the strip lists are unchanged', () => {
    const targets = mcpRoute(doc(renderGatewayConfig(input()))).backends![0]!.mcp.targets as {
      name: string;
      mcp: { host: string };
      policies: any;
    }[];
    expect(targets).toHaveLength(2);
    for (const t of targets) {
      const authority = new URL(t.mcp.host).host;
      expect(t.policies.requestHeaderModifier.set).toEqual({ host: authority });
    }
    expect(targets.find((t) => t.name === T2)!.policies.requestHeaderModifier.set).toEqual({ host: '10.9.0.3:8080' });
    expect(targets.find((t) => t.name === T1)!.policies.requestHeaderModifier.set).toEqual({ host: '10.8.0.2:3000' });
    expect(targets.find((t) => t.name === T2)!.policies.requestHeaderModifier.remove).toEqual([...MCP_STRIP_HEADERS]);
    expect(targets.find((t) => t.name === T1)!.policies.requestHeaderModifier.remove).toEqual([
      ...MCP_ROUTE_STRIP_HEADERS,
    ]);
  });

  test('the client Host is never forwarded: the route does not set it and no target omits the override', () => {
    const d = doc(renderGatewayConfig(input()));
    expect(mcpRoute(d).policies.requestHeaderModifier.set).toBeUndefined();
    for (const t of mcpRoute(d).backends![0]!.mcp.targets as { policies: any }[])
      expect(t.policies.requestHeaderModifier.set?.host).toBeString();
  });

  test('a hostname-shaped target is refused before it can reach the Host value (grammar unchanged)', () => {
    expect(() =>
      renderGatewayConfig(
        input({
          targets: [
            {
              targetId: T1,
              ip: 'localhost',
              port: 3000,
              path: '/mcp',
              auth: 'none',
              deploymentId: 'd',
              endpointId: 'e',
            },
          ],
          profiles: [],
        }),
      ),
    ).toThrow();
  });

  test('every target carries a request header modifier (UPAUTH-2a)', () => {
    const targets = mcpRoute(doc(renderGatewayConfig(input()))).backends![0]!.mcp.targets as { policies: any }[];
    for (const t of targets) expect(t.policies.requestHeaderModifier.remove.length).toBeGreaterThan(20);
  });

  test('rule 4: each target condition lists exactly the profiles that hold a grant on it, sorted; [] when none', () => {
    const d = doc(
      renderGatewayConfig(input({ profiles: [{ id: 'reader', grants: [{ targetId: T1, tools: { kind: 'all' } }] }] })),
    );
    const targets = mcpRoute(d).backends![0]!.mcp.targets as { name: string; condition: string }[];
    expect(targets.find((t) => t.name === T1)!.condition).toBe('extauthz.profile in ["reader"]');
    expect(targets.find((t) => t.name === T2)!.condition).toBe('extauthz.profile in []');
    const both = doc(renderGatewayConfig(input()));
    const t2 = (mcpRoute(both).backends![0]!.mcp.targets as { name: string; condition: string }[]).find(
      (t) => t.name === T2,
    )!;
    expect(t2.condition).toBe('extauthz.profile in ["admin", "reader"]');
  });

  test('rule 5: one mcpAuthorization rule per (profile, grant), on mcp.tool.target and the UNPREFIXED tool name', () => {
    const rules = mcpRoute(doc(renderGatewayConfig(input()))).policies.mcpAuthorization.rules as { allow: string }[];
    expect(rules.map((r) => r.allow)).toEqual([
      `extauthz.profile == "admin" && mcp.tool.target == "${T2}"`,
      `extauthz.profile == "reader" && mcp.tool.target == "${T1}"`,
      `extauthz.profile == "reader" && mcp.tool.target == "${T2}" && mcp.tool.name in ["echo", "search"]`,
    ]);
  });

  test('a grant naming a target absent from the input is not rendered and does not make the profile a granter', () => {
    const d = doc(
      renderGatewayConfig(
        input({ profiles: [{ id: 'reader', grants: [{ targetId: 'zzzzzzzzzz', tools: { kind: 'all' } }] }] }),
      ),
    );
    const route = mcpRoute(d);
    expect((route.policies.mcpAuthorization.rules as unknown[]).length).toBe(1);
    expect(route.policies.mcpAuthorization.rules[0]).toEqual({ allow: 'false' });
    for (const t of route.backends![0]!.mcp.targets as { condition: string }[])
      expect(t.condition).toBe('extauthz.profile in []');
  });

  test('rule 6 (DENY-METHODS): a method allowlist processor on every method, refusing anything else', () => {
    const g = mcpRoute(doc(renderGatewayConfig(input()))).policies.mcpGuardrails;
    expect(g.processors).toHaveLength(1);
    const p = g.processors[0];
    expect(p.kind).toBe('expression');
    expect(p.methods).toEqual({ '*': 'request' });
    expect(p.condition).toBe(`!(mcp.methodName in [${MCP_ALLOWED_METHODS.map((m) => `"${m}"`).join(', ')}])`);
    expect(p.reject).toBe('method-not-supported');
    for (const refused of [
      'resources/list',
      'prompts/get',
      'tasks/list',
      'sampling/createMessage',
      'elicitation/create',
      'logging/setLevel',
      'completion/complete',
    ]) {
      expect(MCP_ALLOWED_METHODS).not.toContain(refused);
    }
  });

  test('rule 7: the metadata route is rendered only when prm is present, as a direct response', () => {
    expect(doc(renderGatewayConfig(input())).routes.find((r) => r.name === 'mcp-prm')).toBeUndefined();
    const d = doc(
      renderGatewayConfig(
        input({
          prm: {
            resource: 'https://mcp.example.test/mcp',
            authorizationServers: ['https://auth.example.test/o/'],
            scopesSupported: ['hola:mcp'],
          },
        }),
      ),
    );
    const prm = d.routes.find((r) => r.name === 'mcp-prm')!;
    expect(prm.matches).toEqual([{ path: { exact: '/.well-known/oauth-protected-resource/mcp' } }]);
    expect(prm.policies.directResponse.status).toBe(200);
    expect(JSON.parse(prm.policies.directResponse.body)).toEqual({
      resource: 'https://mcp.example.test/mcp',
      authorization_servers: ['https://auth.example.test/o/'],
      scopes_supported: ['hola:mcp'],
      bearer_methods_supported: ['header'],
    });
    expect(prm.policies.extAuthz).toBeUndefined();
  });

  test('rule 8: localRateLimit and responseIdleTimeout from the limits, and no retry anywhere', () => {
    const text = renderGatewayConfig(input({ limits: { rateLimitPerMinute: 42, responseIdleTimeoutSeconds: 33 } }));
    const p = mcpRoute(doc(text)).policies;
    expect(p.localRateLimit).toEqual([{ maxTokens: 42, tokensPerFill: 42, fillInterval: '60s', type: 'requests' }]);
    expect(p.timeout).toEqual({ responseIdleTimeout: '33s' });
    expect(text).not.toMatch(/retry/i);
  });

  test('statelessness, prefix mode and failure mode of the aggregate backend', () => {
    const b = mcpRoute(doc(renderGatewayConfig(input()))).backends![0]!.mcp;
    expect(b.statefulMode).toBe('stateless');
    expect(b.prefixMode).toBe('always');
    expect(b.failureMode).toBe('failOpen');
  });

  test('an upstream challenge or redirect header never reaches the client', () => {
    expect(mcpRoute(doc(renderGatewayConfig(input()))).policies.responseHeaderModifier).toEqual({
      remove: ['www-authenticate', 'location'],
    });
  });

  // #744: the pinned gateway relays an upstream's status and body on a failed call; only headers were stripped.
  describe('an upstream auth response or redirect never reaches the client as it is (#744)', () => {
    const route = () => mcpRoute(doc(renderGatewayConfig(input())));
    const response = () => route().policies.transformations?.response as Record<string, any> | undefined;

    test('the /mcp route carries a response transformation, and the metadata route does not', () => {
      expect(response()).toBeDefined();
      expect(route().policies.transformations.request).toBeUndefined();
      const prm = doc(
        renderGatewayConfig(
          input({
            prm: {
              resource: 'https://mcp.example.test/mcp',
              authorizationServers: ['https://auth.example.test/o/'],
              scopesSupported: ['hola:mcp'],
            },
          }),
        ),
      ).routes.find((r) => r.name === 'mcp-prm')!;
      expect(prm.policies.transformations).toBeUndefined();
    });

    test('the verdict is taken once, on the upstream status: 401, 403, 407 and every 3xx', () => {
      expect([...MCP_NEUTRALIZED_UPSTREAM_STATUSES]).toEqual([401, 403, 407]);
      expect(response()!.metadata).toEqual({
        holaUpstreamRefused:
          'response.code == 401 || response.code == 403 || response.code == 407 || (response.code >= 300 && response.code <= 399)',
      });
    });

    test('a refused response becomes a 502 with only a JSON content type and a fixed body', () => {
      const r = response()!;
      expect(MCP_UPSTREAM_ERROR_STATUS).toBe(502);
      expect(r.set).toEqual({ ':status': `metadata.holaUpstreamRefused ? 502 : null` });
      expect(r.replace).toBe('metadata.holaUpstreamRefused ? {"content-type": "application/json"} : null');
      expect(r.body).toBe(`metadata.holaUpstreamRefused ? {"error": "${MCP_UPSTREAM_ERROR_CODE}"} : null`);
    });

    test('every other response is left as it is: each step reads the verdict and is null otherwise', () => {
      const r = response()!;
      for (const expr of [r.replace, r.set[':status'], r.body]) {
        expect(expr).toStartWith('metadata.holaUpstreamRefused ? ');
        expect(expr).toEndWith(' : null');
      }
      // A `set` on an ordinary header would REMOVE it when the expression is null; only the status pseudo-header is set.
      expect(Object.keys(r.set)).toEqual([':status']);
      // Nothing reads the body, so a streamed response is never buffered.
      expect(JSON.stringify(r)).not.toContain('response.body');
    });

    test('the header strip stays: the transformation is in addition to it', () => {
      expect(route().policies.responseHeaderModifier).toEqual({ remove: ['www-authenticate', 'location'] });
    });

    test('the bootstrap document is unchanged: it serves only its own 503', () => {
      expect(renderBootstrapConfig()).not.toContain('transformations');
    });
  });

  test('targets are addressed by IP and port from the consented snapshot, never by a name', () => {
    const targets = mcpRoute(doc(renderGatewayConfig(input()))).backends![0]!.mcp.targets as {
      name: string;
      mcp: { host: string };
    }[];
    expect(targets.map((t) => [t.name, t.mcp.host])).toEqual([
      [T1, 'http://10.8.0.2:3000/v1/mcp'],
      [T2, 'http://10.9.0.3:8080/mcp'],
    ]);
  });

  test('deployment and endpoint ids are status-only and never rendered', () => {
    const text = renderGatewayConfig(input());
    expect(text).not.toMatch(/dep1|dep2/);
  });
});

describe('never generated', () => {
  const text = renderGatewayConfig(
    input({
      prm: {
        resource: 'https://mcp.example.test/mcp',
        authorizationServers: ['https://auth.example.test/o/'],
        scopesSupported: ['hola:mcp'],
      },
    }),
  );
  const bodyless = text
    .split('\n')
    .filter((l) => !l.trim().startsWith('#'))
    .join('\n');

  test('no in-gateway token validation, JWKS, apiKey, LLM or A2A policy, nor deprecated binds', () => {
    // Keys and URLs, not header names: the strip list legitimately names `x-authentik-meta-jwks`.
    expect(bodyless).not.toMatch(
      /jwtAuth|mcpAuthentication|apiKey|(^|\s)jwks\w*\s*:|\/jwks\b|\/\.well-known\/jwks|\bllm\s*:|\ba2a\s*:|\bai\s*:|^binds:/im,
    );
  });

  test('no TCP admin, stats or readiness listener', () => {
    expect(bodyless).not.toMatch(/(adminAddr|statsAddr|readinessAddr):\s+(?!unix:)/);
    expect(bodyless).not.toMatch(/0\.0\.0\.0|127\.0\.0\.1|localhost/);
  });

  test('no target is addressed by a service name, and no secret value appears', () => {
    expect(bodyless).not.toMatch(/host: "http:\/\/[a-z]/);
    expect(bodyless).not.toMatch(/Bearer|secret_value|hola_mcp_/);
  });

  test('no wildcard in any remove list', () => {
    for (const line of bodyless.split('\n').filter((l) => l.includes('remove:'))) expect(line).not.toContain('*');
  });

  test('exactly one route is the data route and it carries the only extAuthz', () => {
    expect(bodyless.match(/extAuthz:/g)).toHaveLength(1);
    expect(bodyless.match(/- name: hola-mcp-g/g)).toHaveLength(1);
  });
});

describe('grammar refusals', () => {
  const bad = (over: Partial<McpRenderInput>) => () => renderGatewayConfig(input(over));
  const target = (over: Record<string, unknown>) => ({ ...input().targets[0]!, ...over });

  test('generation', () => {
    for (const generation of [0, -1, 1.5, Number.NaN, '7' as unknown as number])
      expect(bad({ generation })).toThrow(/generation/);
  });

  test('front CIDRs: empty, malformed, injection', () => {
    expect(bad({ frontCidrs: [] })).toThrow(/CIDR/);
    for (const c of [
      '172.18.0.0',
      '172.18.0.0/33',
      '999.1.1.1/8',
      '172.18.0.0/16"); true || ("',
      "172.18.0.0/16' ",
      'fd00::/8',
      '172.18.0.0/16\nallow: true',
    ]) {
      expect(bad({ frontCidrs: [c] })).toThrow(/CIDR/);
    }
  });

  test('adapter address and port', () => {
    for (const ip of ['adapter', '1.2.3', '1.2.3.4:9001', '1.2.3.256', '1.2.3.4\n', '::1'])
      expect(bad({ adapter: { ip, port: 9001 } })).toThrow(/adapter address/);
    expect(bad({ adapter: { ip: '1.2.3.4', port: 9002 as 9001 } })).toThrow(/adapter port/);
  });

  test('limits', () => {
    expect(bad({ limits: { rateLimitPerMinute: 0, responseIdleTimeoutSeconds: 120 } })).toThrow(/rate limit/);
    expect(bad({ limits: { rateLimitPerMinute: 6001, responseIdleTimeoutSeconds: 120 } })).toThrow(/rate limit/);
    expect(bad({ limits: { rateLimitPerMinute: 600, responseIdleTimeoutSeconds: 9 } })).toThrow(/idle/);
    expect(bad({ limits: { rateLimitPerMinute: 600, responseIdleTimeoutSeconds: 3601 } })).toThrow(/idle/);
    expect(bad({ limits: { rateLimitPerMinute: 1.5, responseIdleTimeoutSeconds: 120 } })).toThrow(/rate limit/);
  });

  test('target ids: wrong alphabet, length, injection, duplicate', () => {
    for (const targetId of [
      'AAAAAAAAAA',
      'a1aaaaaaaa',
      'aaaaaaaaa',
      'aaaaaaaaaaaaa',
      'aaaaaaaaaa"',
      'aaaa aaaaaa',
      'aaaaaaaaaa\n- name: x',
    ]) {
      expect(bad({ targets: [target({ targetId })] })).toThrow(/target id/);
    }
    expect(bad({ targets: [target({}), target({})] })).toThrow(/duplicate/);
  });

  test('target addresses, ports and paths', () => {
    for (const ip of ['svc', '10.0.0.1/8', '10.0.0.1:80', '10.0.0.999', '10.0.0.1"'])
      expect(bad({ targets: [target({ ip })] })).toThrow(/address/);
    for (const port of [0, 65536, 80.5, '80' as unknown as number])
      expect(bad({ targets: [target({ port })] })).toThrow(/port/);
    for (const path of [
      'mcp',
      '/mcp?x=1',
      '/a b',
      '/a"b',
      '/a\\b',
      '/mcp#frag',
      '/../x/%2e',
      '/mcp\n',
      `/${'a'.repeat(300)}`,
      '/a//b',
      '/{name}',
    ]) {
      expect(bad({ targets: [target({ path })] })).toThrow(/path/);
    }
    expect(() => renderGatewayConfig(input({ targets: [target({ path: '/' })] }))).not.toThrow();
    expect(bad({ targets: [target({ auth: 'basic' })] })).toThrow(/auth mode/);
  });

  test('profile ids: grammar, duplicate, injection, and a reserved id that holds grants', () => {
    for (const id of ['Reader', '1abc', 'a_b', 'a"b', 'a b', 'a'.repeat(33), '', 'a" || true || "']) {
      expect(bad({ profiles: [{ id, grants: [] }] })).toThrow(/profile id/);
    }
    expect(
      bad({
        profiles: [
          { id: 'a', grants: [] },
          { id: 'a', grants: [] },
        ],
      }),
    ).toThrow(/duplicate/);
    expect(bad({ profiles: [{ id: 'none', grants: [{ targetId: T1, tools: { kind: 'all' } }] }] })).toThrow(/reserved/);
    expect(() => renderGatewayConfig(input({ profiles: [{ id: 'none', grants: [] }] }))).not.toThrow();
  });

  test('tool names: grammar and CEL injection attempts', () => {
    for (const name of [
      '',
      'a b',
      'a"b',
      'a\\b',
      'a"] || true || ["',
      'x'.repeat(129),
      'a\nb',
      "a'b",
      'tool/ns',
      'ünï',
    ]) {
      expect(
        bad({ profiles: [{ id: 'p', grants: [{ targetId: T1, tools: { kind: 'tools', names: [name] } }] }] }),
      ).toThrow(/tool name/);
    }
    expect(bad({ profiles: [{ id: 'p', grants: [{ targetId: T1, tools: { kind: 'sometimes' } as never }] }] })).toThrow(
      /scope/,
    );
    expect(bad({ profiles: [{ id: 'p', grants: [{ targetId: 'BAD', tools: { kind: 'all' } }] }] })).toThrow(
      /grant target id/,
    );
  });

  test('no metacharacter reaches an expression: every input a CEL rule is built from refuses them', () => {
    for (const meta of ['"', "'", '\\', '(', ')', '&&', '||', '\n']) {
      const value = `a${meta}b`;
      expect(bad({ profiles: [{ id: value, grants: [] }] })).toThrow(/profile id/);
      expect(bad({ targets: [target({ targetId: value })] })).toThrow(/target id/);
      expect(bad({ profiles: [{ id: 'p', grants: [{ targetId: value, tools: { kind: 'all' } }] }] })).toThrow(
        /grant target id/,
      );
      expect(
        bad({ profiles: [{ id: 'p', grants: [{ targetId: T1, tools: { kind: 'tools', names: [value] } }] }] }),
      ).toThrow(/tool name/);
    }
  });

  test('metadata document fields', () => {
    const prm = (over: Record<string, unknown>) => ({
      resource: 'https://mcp.example.test/mcp',
      authorizationServers: ['https://auth.example.test/o/'],
      scopesSupported: ['hola:mcp'] as ['hola:mcp'],
      ...over,
    });
    expect(bad({ prm: prm({ resource: 'http://mcp.example.test/mcp' }) })).toThrow(/resource/);
    expect(bad({ prm: prm({ resource: "https://x.test/'; evil: 1" }) })).toThrow(/resource/);
    expect(bad({ prm: prm({ authorizationServers: [] }) })).toThrow(/authorization servers/);
    expect(bad({ prm: prm({ authorizationServers: ['ftp://x'] }) })).toThrow(/authorization server/);
    expect(bad({ prm: prm({ scopesSupported: ['openid'] }) })).toThrow(/scopes/);
  });

  test('a refusal never echoes the offending value', () => {
    const secret = 'zzSECRETzz"';
    try {
      renderGatewayConfig(input({ profiles: [{ id: secret, grants: [] }] }));
      throw new Error('should have thrown');
    } catch (e) {
      expect(String((e as Error).message)).not.toContain('SECRET');
    }
  });

  test('injection cannot add a policy: a hostile-looking but legal input renders only inside its own scalar', () => {
    const text = renderGatewayConfig(
      input({ profiles: [{ id: 'a-b', grants: [{ targetId: T1, tools: { kind: 'tools', names: ['x.y-z_1'] } }] }] }),
    );
    const d = doc(text);
    expect(Object.keys(mcpRoute(d).policies).sort()).toEqual([
      'authorization',
      'extAuthz',
      'localRateLimit',
      'mcpAuthorization',
      'mcpGuardrails',
      'requestHeaderModifier',
      'responseHeaderModifier',
      'timeout',
      'transformations',
    ]);
  });
});

describe('longToolNames (FR-055)', () => {
  test('lists the names whose prefixed form exceeds 64 characters', () => {
    const short = 'x'.repeat(53); // 10 + 1 + 53 = 64
    const long = 'x'.repeat(54);
    expect(longToolNames(T1, [short, long])).toEqual([long]);
    expect(longToolNames(T1, [])).toEqual([]);
  });
});
