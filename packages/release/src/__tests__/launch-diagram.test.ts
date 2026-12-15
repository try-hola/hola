import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { checkCommittedDiagram, checkDiagram, legendRows, mermaidNodes } from '../launch/diagram';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');

const ARCH = 'Traefik routes to the server. The Docker engine runs apps.';
const doc = (mermaid: string, legend: string) =>
  `# D\n\n\`\`\`mermaid\nflowchart LR\n${mermaid}\n\`\`\`\n\n## Legend\n\n| Node | Term | What |\n|---|---|---|\n${legend}\n`;
const GOOD = doc(
  '  subgraph host["Host"]\n    traefik["Traefik"]\n    server["server"]\n  end\n  traefik --> server',
  '| `traefik` | `Traefik` | x |\n| `server` | `server` | y |',
);

describe('architecture diagram', () => {
  test('a consistent diagram passes; subgraphs are not nodes', () => {
    expect(mermaidNodes(GOOD)).toEqual(['traefik', 'server']);
    expect(legendRows(GOOD)).toEqual([
      { node: 'traefik', term: 'Traefik' },
      { node: 'server', term: 'server' },
    ]);
    expect(checkDiagram(GOOD, ARCH)).toEqual([]);
  });

  test('a node without a legend row, a legend row without a node, and an invented term all fail', () => {
    const bad = doc(
      '  traefik["Traefik"]\n  server["server"]\n  gateway["MCP gateway"]',
      '| `traefik` | `Traefik` | x |\n| `server` | `server` | y |\n| `cdn` | `CDN` | z |',
    );
    expect(checkDiagram(bad, ARCH).map((i) => i.rule)).toEqual(['unlegended-node', 'orphan-legend', 'unknown-term']);
  });

  test('a node drawn only inside an edge still needs a legend row', () => {
    const inline = doc(
      '  traefik["Traefik"]\n  server["server"]\n  traefik --> server\n  traefik -- "tools" --> gateway["MCP gateway"]\n  server -.-> hub',
      '| `traefik` | `Traefik` | x |\n| `server` | `server` | y |',
    );
    expect(mermaidNodes(inline)).toEqual(['traefik', 'server', 'gateway', 'hub']);
    expect(checkDiagram(inline, ARCH).map((i) => i.message)).toEqual(['node gateway has no legend row', 'node hub has no legend row']);
  });

  test('a missing diagram or legend fails', () => {
    expect(checkDiagram('# D\n', ARCH).map((i) => i.rule)).toEqual(['no-diagram', 'no-legend']);
  });

  test('the committed diagram matches ARCHITECTURE.md and is linked from it', () => {
    expect(checkCommittedDiagram(repoRoot)).toEqual([]);
    expect(readFileSync(join(repoRoot, 'docs/ARCHITECTURE.md'), 'utf8')).toContain('(architecture-diagram.md)');
  });
});
