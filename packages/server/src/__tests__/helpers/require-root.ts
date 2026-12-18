import { describe, expect, test } from 'bun:test';

/**
 * The MCP Docker suites write group-owned files into Docker volumes and `chown` them to the
 * platform gids, which only root can do. They run through `bun run test:integration:root`
 * (CI runs that script under sudo). Without root they do not skip: this prerequisite fails.
 */
export const isRoot = process.getuid?.() === 0;

export function requireRoot(suite: string): void {
  describe(`${suite}: root prerequisite`, () => {
    test('runs as root (Docker volume files and chown to the platform gids need it)', () => {
      expect(isRoot, 'run it with `bun run test:integration:root` (CI runs that script under sudo)').toBe(true);
    });
  });
}
