import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { anchorsOf, checkDocs, cliCommands, slugify } from '../docs/check';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');

const CLI = `prog
  .command('install <appId>')
  .command('tailscale enable <deploymentId>')
  .command("catalog [query]")`;

/** A throwaway repository with a CLI entry point and the given files. */
function fixture(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'docs-check-'));
  const all = { 'packages/cli/src/index.ts': CLI, ...files };
  for (const [p, c] of Object.entries(all)) {
    mkdirSync(dirname(join(root, p)), { recursive: true });
    writeFileSync(join(root, p), c);
  }
  return root;
}

const run = (files: Record<string, string>) => checkDocs(fixture({ 'hist.md': '# History', ...files }), { owned: ['doc.md'], linkOnly: ['hist.md'] });
const rules = (files: Record<string, string>) => run(files).issues.map((i) => i.rule);

describe('docs check: slugs and anchors', () => {
  test('slugify follows GitHub: lowercase, punctuation dropped, spaces to hyphens', () => {
    expect(slugify('Install (production, single host)')).toBe('install-production-single-host');
    expect(slugify('Backup & restore')).toBe('backup--restore');
    expect(slugify('The `hola update` command')).toBe('the-hola-update-command');
    expect(slugify('[Linked](x.md) heading')).toBe('linked-heading');
    expect(slugify('F01 · P1 — Compose')).toBe('f01--p1--compose');
  });

  test('duplicate headings get -1, -2 suffixes; HTML ids count; fenced headings do not', () => {
    const a = anchorsOf('# Setup\n## Setup\n## Setup\n<a id="custom"></a>\n```\n# not a heading\n```\n');
    expect([...a].sort()).toEqual(['custom', 'setup', 'setup-1', 'setup-2']);
  });

  test('cliCommands reads the first word of every registered command', () => {
    expect([...cliCommands(CLI)].sort()).toEqual(['catalog', 'install', 'tailscale']);
  });
});

describe('docs check: links', () => {
  test('a link to a missing file is an issue; an existing one is not', () => {
    expect(rules({ 'doc.md': '[a](missing.md) [b](other.md)', 'other.md': '# Other' })).toEqual(['link']);
  });

  test('a bad anchor is an issue in the same file and in another file', () => {
    const r = run({ 'doc.md': '# Here\n[a](#here) [b](#nowhere) [c](other.md#other) [d](other.md#gone)', 'other.md': '# Other' });
    expect(r.issues.map((i) => [i.rule, i.message.split(':')[0]])).toEqual([
      ['anchor', '#nowhere'],
      ['anchor', 'other.md#gone'],
    ]);
  });

  test('links inside code spans and fenced blocks are ignored; external links are collected, not checked', () => {
    const r = run({ 'doc.md': '`[x](nope.md)`\n```\n[y](nope.md)\n```\n[z](https://example.com/a) [m](mailto:a@b.c)' });
    expect(r.issues).toEqual([]);
    expect(r.externalLinks).toEqual(['https://example.com/a']);
  });

  test('link-only documents are checked for links but not for claims', () => {
    expect(rules({ 'doc.md': 'ok', 'hist.md': 'Tailscale is great. [x](gone.md)' })).toEqual(['link']);
  });

  test('a listed document that does not exist is an issue', () => {
    expect(rules({})).toEqual(['link']);
  });
});

describe('docs check: commands', () => {
  test('an unknown hola command in a code span or a shell fence is an issue; known ones and flags are not', () => {
    const r = run({
      'doc.md': 'Run `hola install gitea` or `hola frobnicate`.\n```bash\n$ hola catalog\nexport X=1 && hola doctor --host h\nhola --help\n```\n',
    });
    expect(r.issues.map((i) => i.message.split('`')[1])).toEqual(['hola frobnicate', 'hola doctor']);
  });

  test('prose and non-shell fences are not commands', () => {
    expect(rules({ 'doc.md': 'hola frobnicate in prose\n```json\n"hola frobnicate"\n```\n' })).toEqual([]);
  });
});

describe('docs check: claims', () => {
  test('a Tailscale mention needs "experimental" in the same paragraph, list item or table row', () => {
    expect(rules({ 'doc.md': 'Tailscale ingress (experimental) is opt-in.' })).toEqual([]);
    expect(rules({ 'doc.md': 'Tailscale ingress is opt-in.' })).toEqual(['tailscale-experimental']);
    expect(rules({ 'doc.md': '- Tailscale ingress\n- experimental things' })).toEqual(['tailscale-experimental']);
    expect(rules({ 'doc.md': '| Tailscale | experimental |\n| Tailscale | yes |' })).toEqual(['tailscale-experimental']);
    expect(rules({ 'doc.md': '## Tailscale\n\nExperimental opt-in ingress.' })).toEqual([]);
    expect(rules({ 'doc.md': '```bash\nhola tailscale enable x\n```' })).toEqual([]);
  });

  test('MCP aggregation must be qualified as not shipped', () => {
    expect(rules({ 'doc.md': 'Hola offers MCP aggregation for agents.' })).toEqual(['mcp-shipped']);
    expect(rules({ 'doc.md': 'Aggregated MCP across apps is available.' })).toEqual(['mcp-shipped']);
    expect(rules({ 'doc.md': 'MCP aggregation is not shipped (spec 002 is a draft).' })).toEqual([]);
    expect(rules({ 'doc.md': 'Hindsight exposes an MCP endpoint.' })).toEqual([]);
  });

  test('MCP aggregation spelled out within a clause is a claim too', () => {
    expect(rules({ 'doc.md': 'Hola serves one MCP endpoint that aggregates every app.' })).toEqual(['mcp-shipped']);
    expect(rules({ 'doc.md': 'Agents get tools aggregated from each app over MCP.' })).toEqual(['mcp-shipped']);
    expect(rules({ 'doc.md': 'Hola serves one MCP endpoint\nthat aggregates every app.' })).toEqual(['mcp-shipped']);
    expect(rules({ 'doc.md': 'A platform MCP endpoint that aggregates apps is a draft with no implementation.' })).toEqual([]);
    expect(rules({ 'doc.md': 'Hindsight serves MCP. Backups are aggregated nightly.' })).toEqual([]);
  });
});

describe('docs check: the committed documents', () => {
  test('a shell command mounting a stack volume by its bare name is an issue, in link-only documents too (#724)', () => {
    const fence = (body: string) => '```bash\n' + body + '\n```\n';
    const r = run({
      'doc.md': fence('docker run --rm -v hola-data:/data alpine true'),
      'hist.md': fence('docker run --rm --volume=authentik-postgres:/v alpine true\ndocker run --mount source=authentik-certs,target=/v alpine true'),
    });
    expect(r.issues.map((i) => [i.file, i.rule, i.line])).toEqual([
      ['doc.md', 'volume-name', 2],
      ['hist.md', 'volume-name', 2],
      ['hist.md', 'volume-name', 3],
    ]);
    expect(r.issues[0]?.message).toContain('hola_hola-data');
  });

  test('the five MCP volumes are stack volumes: a bare name in a shell command is an issue, the prefixed name is not (spec 002 slice 05)', () => {
    const fence = (body: string) => '```bash\n' + body + '\n```\n';
    const names = ['hola-mcp-gateway', 'hola-mcp-secrets', 'hola-mcp-adapter', 'hola-mcp-usage', 'hola-mcp-sockets'];
    const r = run({ 'doc.md': fence(names.map((n) => `docker run --rm -v ${n}:/v alpine true`).join('\n')) });
    expect(r.issues.map((i) => [i.rule, i.line])).toEqual(names.map((_, i) => ['volume-name', i + 2]));
    expect(r.issues[1]?.message).toContain('hola_hola-mcp-secrets');
    expect(run({ 'doc.md': fence('docker run --rm -v hola_hola-mcp-secrets:/v alpine true') }).issues).toEqual([]);
  });

  test('prefixed volume names, comments, prose and non-shell fences are not volume issues', () => {
    expect(
      rules({
        'doc.md': [
          '```bash',
          'docker run --rm -v hola_hola-data:/data alpine true',
          'for v in authentik-media; do docker run -v hola_$v:/v alpine true; done',
          '# `-v hola-data:` with the bare name creates an empty volume',
          '```',
          'In prose, `docker run -v hola-data:/data` is a warning, not a command.',
          '```yaml',
          'volumes: [ "hola-data:/data" ]',
          '```',
        ].join('\n'),
      }),
    ).toEqual([]);
  });

  test('every owned and edited document passes', () => {
    const r = checkDocs(repoRoot);
    expect(r.issues).toEqual([]);
  });
});
