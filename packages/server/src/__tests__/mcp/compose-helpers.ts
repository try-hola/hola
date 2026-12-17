/**
 * Shared readers of the platform compose file for the MCP structure tests
 * (spec 002): the parsed document, and the bootstrap gateway configuration the
 * `mcp-init` one-shot writes inline (the bundle ships nothing beside the file).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYAML } from 'yaml';

export const COMPOSE_PATH = join(import.meta.dir, '../../../../compose/docker-compose.yml');

export interface ComposeDoc {
  services: Record<string, Record<string, unknown> & { image?: string; profiles?: string[]; volumes?: string[]; environment?: string[]; command?: string[] | string; ports?: unknown; depends_on?: unknown }>;
  volumes: Record<string, { name?: string } | null>;
}

export function composeDoc(): ComposeDoc {
  return parseYAML(readFileSync(COMPOSE_PATH, 'utf8')) as ComposeDoc;
}

/** The `mcp-init` shell script (its single `command` entry). */
export function mcpInitScript(): string {
  const command = composeDoc().services['mcp-init']?.command;
  const script = Array.isArray(command) ? command.join('\n') : command;
  if (!script) throw new Error('mcp-init has no command script');
  return script;
}

/** The bootstrap document `mcp-init` writes: the text between the heredoc markers, one trailing newline. */
export function mcpInitBootstrapText(): string {
  const m = /<<'BOOTSTRAP'\n([\s\S]*?)\nBOOTSTRAP\n/.exec(mcpInitScript());
  if (!m) throw new Error('mcp-init writes no BOOTSTRAP heredoc');
  return `${m[1]}\n`;
}
