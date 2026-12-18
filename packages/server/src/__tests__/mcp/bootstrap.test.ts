/**
 * The generation-0 bootstrap (spec 002, slice 03, contracts/gateway-config.md § Rendering rules):
 * `renderBootstrapConfig()` must equal, byte for byte, the document the `mcp-init` one-shot writes
 * inline, so the gateway can start before Hola's first render and serve nothing.
 */
import { describe, test, expect } from 'bun:test';
import { parse as parseYAML } from 'yaml';

import { renderBootstrapConfig } from '../../services/core/mcp/render';
import { mcpInitBootstrapText } from './compose-helpers';

describe('renderBootstrapConfig', () => {
  test('equals the mcp-init inline document byte for byte', () => {
    expect(renderBootstrapConfig()).toBe(mcpInitBootstrapText());
  });

  test('names no target and denies /mcp with 503', () => {
    const d = parseYAML(renderBootstrapConfig()) as { routes: { name: string; matches: unknown; policies: { directResponse: { status: number } }; backends?: unknown }[]; frontendPolicies: { networkAuthorization: { rules: unknown } } };
    expect(d.routes).toHaveLength(1);
    expect(d.routes[0]!.name).toBe('hola-mcp-g0');
    expect(d.routes[0]!.matches).toEqual([{ path: { exact: '/mcp' } }]);
    expect(d.routes[0]!.policies.directResponse.status).toBe(503);
    expect(d.routes[0]!.backends).toBeUndefined();
    expect(d.frontendPolicies.networkAuthorization.rules).toEqual([{ allow: 'false' }]);
    expect(renderBootstrapConfig()).not.toMatch(/targets:|extAuthz|backendAuth|\.token/);
  });
});
