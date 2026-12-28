/**
 * Bounded parsing of the MCP settings (spec 002, slice 03, T151, D03-9, D03-11): an unset or empty
 * value takes its default; a value that is present but out of range or unknown is a named problem
 * that withholds the route. It is never silently replaced by a default.
 */
import { describe, test, expect } from 'bun:test';

import { DEFAULT_MCP_PRIVATE_SOURCES, resolveMcpSettings } from '../../services/core/mcp/settings';

const env = (e: Record<string, string>) => e as NodeJS.ProcessEnv;

describe('resolveMcpSettings', () => {
  test('defaults: 600 per minute, 120 s idle, private exposure with the private ranges, no domain', () => {
    const s = resolveMcpSettings(env({}));
    expect(s).toMatchObject({
      rateLimitPerMinute: 600,
      responseIdleTimeoutSeconds: 120,
      maxInFlightRequests: 64,
      exposure: 'private',
      domain: undefined,
      problems: [],
    });
    expect(s.privateSources).toEqual([...DEFAULT_MCP_PRIVATE_SOURCES]);
  });

  test('empty strings (the compose passthrough) are unset', () => {
    const s = resolveMcpSettings(
      env({
        HOLA_MCP_DOMAIN: '',
        HOLA_MCP_EXPOSURE: '',
        HOLA_MCP_PRIVATE_SOURCES: '',
        HOLA_MCP_RATE_LIMIT_PER_MINUTE: '  ',
        HOLA_MCP_RESPONSE_IDLE_TIMEOUT_SECONDS: '',
      }),
    );
    expect(s.problems).toEqual([]);
    expect(s.rateLimitPerMinute).toBe(600);
  });

  test.each([
    ['1', 1],
    ['1000', 1000],
    ['16', 16],
    ['  ', 64],
  ])('HOLA_MCP_MAX_IN_FLIGHT %s is accepted', (raw, value) => {
    const s = resolveMcpSettings(env({ HOLA_MCP_MAX_IN_FLIGHT: raw }));
    expect(s.maxInFlightRequests).toBe(value);
    expect(s.problems).toEqual([]);
  });

  test.each(['0', '1001', '-1', '1.5', 'many', '1e3'])(
    'HOLA_MCP_MAX_IN_FLIGHT %s is a named problem, never a silent default',
    (raw) => {
      const s = resolveMcpSettings(env({ HOLA_MCP_MAX_IN_FLIGHT: raw }));
      expect(s.problems).toEqual([{ setting: 'HOLA_MCP_MAX_IN_FLIGHT', reason: 'max-in-flight-invalid' }]);
    },
  );

  test.each([
    ['1', 1],
    ['6000', 6000],
    ['250', 250],
  ])('rate limit %s is accepted', (raw, value) => {
    expect(resolveMcpSettings(env({ HOLA_MCP_RATE_LIMIT_PER_MINUTE: raw })).rateLimitPerMinute).toBe(value);
  });

  test.each(['0', '6001', '-1', '1.5', 'abc', '1e3', '0x10', '600 '.repeat(2)])(
    'rate limit %p is a named problem, and the value falls back only for rendering',
    (raw) => {
      const s = resolveMcpSettings(env({ HOLA_MCP_RATE_LIMIT_PER_MINUTE: raw }));
      expect(s.problems).toEqual([{ setting: 'HOLA_MCP_RATE_LIMIT_PER_MINUTE', reason: 'rate-limit-invalid' }]);
      expect(s.rateLimitPerMinute).toBe(600);
    },
  );

  test.each([
    ['10', 10],
    ['3600', 3600],
  ])('idle timeout %s is accepted', (raw, value) => {
    expect(resolveMcpSettings(env({ HOLA_MCP_RESPONSE_IDLE_TIMEOUT_SECONDS: raw })).responseIdleTimeoutSeconds).toBe(
      value,
    );
  });

  test.each(['9', '3601', 'x', '0'])('idle timeout %p is a named problem', (raw) => {
    expect(resolveMcpSettings(env({ HOLA_MCP_RESPONSE_IDLE_TIMEOUT_SECONDS: raw })).problems).toEqual([
      { setting: 'HOLA_MCP_RESPONSE_IDLE_TIMEOUT_SECONDS', reason: 'idle-timeout-invalid' },
    ]);
  });

  test('exposure: private and public are accepted; anything else (Tailscale included) is exposure-unsupported', () => {
    expect(resolveMcpSettings(env({ HOLA_MCP_EXPOSURE: 'public' })).exposure).toBe('public');
    expect(resolveMcpSettings(env({ HOLA_MCP_EXPOSURE: 'private' })).exposure).toBe('private');
    for (const raw of ['tailscale', 'PUBLIC', 'lan', 'true']) {
      expect(resolveMcpSettings(env({ HOLA_MCP_EXPOSURE: raw })).problems).toEqual([
        { setting: 'HOLA_MCP_EXPOSURE', reason: 'exposure-unsupported' },
      ]);
    }
  });

  test('private sources: a comma list of CIDRs; a malformed entry is sources-invalid', () => {
    const ok = resolveMcpSettings(env({ HOLA_MCP_PRIVATE_SOURCES: '10.0.0.0/8, 192.168.1.0/24,fd00::/8' }));
    expect(ok.privateSources).toEqual(['10.0.0.0/8', '192.168.1.0/24', 'fd00::/8']);
    for (const raw of [
      '10.0.0.0',
      '10.0.0.0/33',
      '300.0.0.0/8',
      'garbage',
      '10.0.0.0/8,',
      '10.0.0.0/8;rm',
      'fd00::/129',
      '0.0.0.0/0',
    ]) {
      expect(resolveMcpSettings(env({ HOLA_MCP_PRIVATE_SOURCES: raw })).problems).toEqual([
        { setting: 'HOLA_MCP_PRIVATE_SOURCES', reason: 'sources-invalid' },
      ]);
    }
  });

  test('domain: a bare lowercase host name; a scheme, path, port or space is domain-invalid', () => {
    expect(resolveMcpSettings(env({ HOLA_MCP_DOMAIN: 'mcp.example.com' })).domain).toBe('mcp.example.com');
    for (const raw of [
      'https://mcp.example.com',
      'mcp.example.com/mcp',
      'mcp.example.com:443',
      'mcp example',
      '-bad.example.com',
      'a'.repeat(300),
    ]) {
      expect(resolveMcpSettings(env({ HOLA_MCP_DOMAIN: raw })).problems).toEqual([
        { setting: 'HOLA_MCP_DOMAIN', reason: 'domain-invalid' },
      ]);
    }
  });

  test('a problem never echoes the value', () => {
    const s = resolveMcpSettings(env({ HOLA_MCP_PRIVATE_SOURCES: 'secret-looking-value' }));
    expect(JSON.stringify(s.problems)).not.toContain('secret-looking-value');
  });
});
