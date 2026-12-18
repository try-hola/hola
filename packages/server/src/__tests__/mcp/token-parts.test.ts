import { describe, expect, test } from 'bun:test';

import { tokenSecret } from './token-parts';

describe('tokenSecret', () => {
  test('returns the whole secret when the secret itself contains underscores', () => {
    const secret = 'ab_cd_efghijklmnopqrstuvwxyzABCDEFGHIJKLMNO'; // 43 base64url characters
    expect(secret).toHaveLength(43);
    expect(tokenSecret(`hola_mcp_abcdefghijkl_${secret}`)).toBe(secret);
  });

  test('refuses a value that is not a Hola MCP token', () => {
    expect(() => tokenSecret('hola_mcp_short_x')).toThrow('not a Hola MCP token');
  });
});
