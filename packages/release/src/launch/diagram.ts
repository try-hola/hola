/**
 * Architecture diagram consistency (spec 019, US4).
 *
 * `docs/architecture-diagram.md` is a Mermaid flowchart plus a legend table. The diagram may
 * only draw what `docs/ARCHITECTURE.md` describes: every node needs a legend row, every legend
 * row needs a node, and every legend term must appear verbatim in ARCHITECTURE.md.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export const DIAGRAM_PATH = 'docs/architecture-diagram.md';
export const ARCHITECTURE_PATH = 'docs/ARCHITECTURE.md';

export interface DiagramIssue {
  rule: 'no-diagram' | 'no-legend' | 'unlegended-node' | 'orphan-legend' | 'unknown-term';
  message: string;
}

const MERMAID_KEYWORDS = new Set(['flowchart', 'graph', 'subgraph', 'end', 'direction', 'classDef', 'class', 'style', 'linkStyle', 'click']);
/** Lines that style or group rather than draw: their identifiers are not nodes. */
const NON_DRAWING = /^\s*(?:%%|subgraph\b|end\b|direction\b|classDef\b|class\b|style\b|linkStyle\b|click\b|flowchart\b|graph\b)/;

/** The identifiers one Mermaid statement draws: node definitions and every edge endpoint. */
function statementNodes(line: string): string[] {
  let t = line.replace(/"[^"]*"/g, '""');
  // Labels in brackets, nested shapes included: [..], [[..]], [(..)], ([..]), ((..)), {..}.
  for (let prev = ''; prev !== t; ) {
    prev = t;
    t = t.replace(/\[[^[\]]*\]|\([^()]*\)|\{[^{}]*\}/g, ' ');
  }
  t = t
    .replace(/\|[^|]*\|/g, ' ') // -->|label|
    .replace(/(?:--|==|-\.)\s+.*?\s+(?:-->|==>|\.->|---)/g, ' --> ') // -- label -->, -. label .->
    .replace(/:::\w+/g, ' '); // node:::class
  return t
    .split(/<?(?:-{2,}|={2,}|-?\.+-?)[>xo]?|&|\s+/)
    .map((x) => x.trim())
    .filter((x) => /^[A-Za-z][\w]*$/.test(x) && !MERMAID_KEYWORDS.has(x));
}

/** Node ids drawn in the first Mermaid block, defined or only referenced by an edge (subgraph ids excluded). */
export function mermaidNodes(markdown: string): string[] | null {
  const m = /```mermaid\n([\s\S]*?)```/.exec(markdown);
  if (!m) return null;
  const nodes = new Set<string>();
  for (const line of m[1]!.split('\n')) {
    if (NON_DRAWING.test(line)) continue;
    for (const n of statementNodes(line)) nodes.add(n);
  }
  return [...nodes];
}

/** Rows of the table under `## Legend`: node id (first cell) and term (second cell), backticks stripped. */
export function legendRows(markdown: string): { node: string; term: string }[] | null {
  const m = /^## Legend\s*$([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(markdown);
  if (!m) return null;
  const rows: { node: string; term: string }[] = [];
  for (const line of m[1]!.split('\n')) {
    const t = line.trim();
    if (!t.startsWith('|')) continue;
    const cells = t.replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
    if (cells.every((c) => /^:?-{3,}:?$/.test(c)) || cells[0] === 'Node') continue;
    const strip = (s: string) => s.replace(/^`|`$/g, '');
    rows.push({ node: strip(cells[0] ?? ''), term: strip(cells[1] ?? '') });
  }
  return rows;
}

export function checkDiagram(diagram: string, architecture: string): DiagramIssue[] {
  const issues: DiagramIssue[] = [];
  const nodes = mermaidNodes(diagram);
  const legend = legendRows(diagram);
  if (!nodes || nodes.length === 0) issues.push({ rule: 'no-diagram', message: 'no Mermaid flowchart with nodes' });
  if (!legend || legend.length === 0) issues.push({ rule: 'no-legend', message: 'no `## Legend` table' });
  if (!nodes || !legend) return issues;
  const legendNodes = new Set(legend.map((r) => r.node));
  for (const n of nodes) if (!legendNodes.has(n)) issues.push({ rule: 'unlegended-node', message: `node ${n} has no legend row` });
  for (const r of legend) {
    if (!nodes.includes(r.node)) issues.push({ rule: 'orphan-legend', message: `legend row ${r.node} names no node in the diagram` });
    if (!r.term || !architecture.includes(r.term)) {
      issues.push({ rule: 'unknown-term', message: `legend term "${r.term}" (${r.node}) does not appear in ${ARCHITECTURE_PATH}` });
    }
  }
  return issues;
}

export function checkCommittedDiagram(root: string): DiagramIssue[] {
  return checkDiagram(readFileSync(join(root, DIAGRAM_PATH), 'utf8'), readFileSync(join(root, ARCHITECTURE_PATH), 'utf8'));
}
