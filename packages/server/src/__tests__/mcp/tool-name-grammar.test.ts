// #763: one tool-name grammar for the server, the CLI and the dashboard, exported by `@hola/shared`.
import { describe, test, expect } from 'bun:test';
import { MCP_TOOL_NAME_PATTERN } from '@hola/shared';

import { MCP_TOOL_NAME } from '../../services/core/mcp/types';

describe('the MCP tool-name grammar', () => {
  test('the server enforces exactly the shared definition', () => {
    // `types.ts` sits inside the adapter's import boundary and cannot load `@hola/shared` at runtime,
    // so it holds the same literal; this keeps the two identical.
    expect(MCP_TOOL_NAME.source).toBe(MCP_TOOL_NAME_PATTERN.source);
    expect(MCP_TOOL_NAME.flags).toBe(MCP_TOOL_NAME_PATTERN.flags);
  });

  test('it excludes every character that could leave a CEL string literal (the renderer relies on it)', () => {
    for (const bad of ['a"b', "a'b", 'a\\b', 'a\nb', 'a\rb', '']) expect(MCP_TOOL_NAME.test(bad)).toBe(false);
    expect(MCP_TOOL_NAME.test('x.y-z_1')).toBe(true);
  });
});
