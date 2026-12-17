// Render evidence/results.json as a Markdown table (evidence/results.md). No secrets: the
// results file is sanitized by client/checks.mjs before it is written.
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const EVID = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../evidence');
const { meta, results } = JSON.parse(readFileSync(path.join(EVID, 'results.json'), 'utf8'));
const cell = (v) => String(v ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ');
const lines = [
  `Generated ${meta.generatedAt} — Authentik ${meta.versions.authentik}, agentgateway ${meta.versions.agentgateway}, MCP SDK ${meta.versions.mcpSdk}. Counts: ${JSON.stringify(meta.counts)}.`,
  '',
  '| Gate | Kind | Description | Result | ms |',
  '|---|---|---|---|---|',
  ...results.map(r => `| ${r.id} | ${r.kind} | ${cell(r.title)} | **${r.result}** | ${r.ms} |`),
  '',
  'Expected vs observed for every gate: `evidence/results.json` (search for `"id": "<gate>"`).',
];
writeFileSync(path.join(EVID, 'results.md'), lines.join('\n') + '\n');
console.log(`wrote evidence/results.md (${results.length} gates)`);
