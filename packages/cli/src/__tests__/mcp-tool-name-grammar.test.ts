// #763: the CLI checks tool names with the grammar `@hola/shared` exports, the same object the server enforces,
// instead of a copy that could drift.
import { describe, it, expect } from 'vitest';
import { MCP_TOOL_NAME_PATTERN } from '@hola/shared';

import { TOOL_NAME } from '../commands/mcp/profiles';

describe('tool-name grammar', () => {
  it('is the shared definition, not a copy', () => {
    expect(TOOL_NAME).toBe(MCP_TOOL_NAME_PATTERN);
  });

  it('admits the names a grant takes and nothing that could leave a CEL string literal', () => {
    for (const ok of ['search', 'x.y-z_1', 'A'.repeat(128)]) expect(TOOL_NAME.test(ok)).toBe(true);
    for (const bad of ['', 'A'.repeat(129), 'a"b', "a'b", 'a\\b', 'a\nb', 'a b', 'a/b'])
      expect(TOOL_NAME.test(bad)).toBe(false);
  });
});
