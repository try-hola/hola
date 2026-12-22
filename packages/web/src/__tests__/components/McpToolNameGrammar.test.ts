// #763: the grant editor checks tool names with the grammar `@hola/shared` exports, the same one the server enforces.
import { describe, it, expect } from 'vitest';
import { MCP_TOOL_NAME_PATTERN } from '@hola/shared';

import { TOOL_NAME_PATTERN } from '../../components/mcp/format';

describe('tool-name grammar', () => {
  it('is the shared definition, not a copy', () => {
    expect(TOOL_NAME_PATTERN).toBe(MCP_TOOL_NAME_PATTERN);
  });
});
