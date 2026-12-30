/**
 * Documentation check (spec 018, contracts/docs-check.md).
 *
 * Offline and read-only: resolves relative links and heading anchors, checks that every
 * `hola <command>` the documents tell a reader to run is a command the CLI registers, and
 * enforces two claims rules on the documents this work owns — Tailscale is always labelled
 * experimental, and MCP aggregation is never presented as shipped. In every checked document,
 * a shell command must name the stack's Docker volumes by their real, project-prefixed names
 * (`hola_hola-data`): a bare `-v hola-data:` makes Docker create a new, empty volume, so a
 * backup succeeds and holds nothing (#724). External links are collected, never fetched.
 */

import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, normalize, relative, resolve } from 'node:path';

export type DocsRule = 'link' | 'anchor' | 'command' | 'tailscale-experimental' | 'mcp-shipped' | 'volume-name';

export interface DocsIssue {
  file: string;
  line: number;
  rule: DocsRule;
  message: string;
}

export interface DocsReport {
  files: string[];
  issues: DocsIssue[];
  externalLinks: string[];
}

/** Documents this work owns: links, anchors, commands and both claims rules apply. */
export const OWNED_DOCS: readonly string[] = Object.freeze([
  'README.md',
  'CHANGELOG.md',
  'SECURITY.md',
  'SUPPORT.md',
  'CODE_OF_CONDUCT.md',
  'docs/quickstart.md',
  'docs/host-support.md',
  'docs/operator-handbook.md',
  'docs/extending.md',
  'docs/mcp-clients.md',
  'docs/security/threat-model.md',
  'docs/security/september-findings.md',
  'docs/release/POLICY.md',
  'docs/release/GOVERNANCE.md',
  'docs/community/discussions.md',
  'docs/community/guidelines.md',
  'docs/launch/README.md',
  'docs/architecture-diagram.md',
  'docs/release/preview/README.md',
  'docs/release/preview/CONSENT.md',
  'docs/release/preview/OBSERVATION.md',
  'docs/release/preview/FEEDBACK.md',
  'docs/release/public-beta/RELEASE_NOTES.md',
  'docs/release/public-beta/VERIFY_AND_INSTALL.md',
  'docs/release/public-beta/ROLLBACK_AND_RECOVERY.md',
  'docs/release/public-beta/RELEASE_ORDER.md',
]);

/** Edited documents whose history is kept: only links and anchors are checked. */
export const LINK_CHECKED_DOCS: readonly string[] = Object.freeze([
  'docs/ARCHITECTURE.md',
  'docs/OPERATIONS.md',
  'docs/HOLA_PRD.md',
  'docs/GETTING_STARTED.md',
  'docs/adr/0001-authentication.md',
  'docs/adr/0002-cross-app-integration.md',
  'docs/adr/0005-release-channels.md',
  'docs/adr/0007-private-tailscale-ingress.md',
  'docs/adr/0008-app-network-isolation.md',
  'docs/release/README.md',
  'docs/DISASTER_RECOVERY.md',
  'docs/release/qualification/RECOVERY_DRILL.md',
  'packages/compose/README.md',
]);

/**
 * The stack's named volumes as the Compose file declares them. The stack always runs as
 * Compose project `hola` (`scripts/_common.sh`), so on the host each one is `hola_<name>`.
 */
const STACK_VOLUMES = ['hola-data', 'authentik-postgres', 'authentik-media', 'authentik-templates', 'authentik-certs'];
// The five MCP volumes (`hola-mcp-gateway`, `-secrets`, `-adapter`, `-usage`, `-sockets`) are NOT
// listed: the Compose file gives each a fixed `name:`, so on the host the bare name IS the volume
// and `hola_<name>` would be the new, empty one (spec 002; the server mounts them by bare name).
const BARE_VOLUME = new RegExp(`(?:\\s-v\\s+|--volume[\\s=]+|source=)(${STACK_VOLUMES.join('|')})(?=[:,\\s]|$)`);

/** Fence languages whose lines are shell commands. */
const SHELL_FENCES: readonly string[] = ['', 'bash', 'sh', 'shell', 'console', 'zsh'];

/** Flags the CLI answers without a command word. */
const CLI_FLAGS = new Set(['--help', '-h', '--version', '-v']);

/** Shell-fence command lines that mount a stack volume by its bare, unprefixed name. */
function bareVolumesOf(ls: Line[]): { name: string; line: number }[] {
  const out: { name: string; line: number }[] = [];
  for (const l of ls) {
    if (!l.fenced || !SHELL_FENCES.includes(l.fenceLang)) continue;
    if (/^\s*(#|`{3,}|~{3,})/.test(l.text)) continue;
    const m = BARE_VOLUME.exec(l.text);
    if (m?.[1]) out.push({ name: m[1], line: l.n });
  }
  return out;
}

/** GitHub's heading slug: lowercase, punctuation dropped (except `-` and `_`), spaces to `-`. */
export function slugify(heading: string): string {
  const text = heading
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1') // links and images keep their text
    .replace(/<[^>]+>/g, '') // inline HTML
    .replace(/[`*]/g, '') // code and emphasis markers
    .trim()
    .toLowerCase();
  return text.replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s/g, '-');
}

interface Line {
  n: number;
  text: string;
  fenced: boolean;
  fenceLang: string;
}

/** Splits a document into lines, marking those inside fenced code blocks (fence lines included). */
function lines(markdown: string): Line[] {
  const out: Line[] = [];
  let fence: string | null = null;
  let lang = '';
  markdown.split('\n').forEach((text, i) => {
    const m = /^\s*(`{3,}|~{3,})\s*([\w-]*)/.exec(text);
    if (fence === null && m) {
      fence = m[1]!;
      lang = m[2] ?? '';
      out.push({ n: i + 1, text, fenced: true, fenceLang: lang });
      return;
    }
    if (fence !== null) {
      const closes = new RegExp(`^\\s*${fence[0] === '`' ? '`' : '~'}{${fence.length},}\\s*$`).test(text);
      out.push({ n: i + 1, text, fenced: true, fenceLang: lang });
      if (closes) {
        fence = null;
        lang = '';
      }
      return;
    }
    out.push({ n: i + 1, text, fenced: false, fenceLang: '' });
  });
  return out;
}

/** Every anchor a document defines: heading slugs (with GitHub's duplicate suffixes) and HTML ids/names. */
export function anchorsOf(markdown: string): Set<string> {
  const anchors = new Set<string>();
  const seen = new Map<string, number>();
  for (const l of lines(markdown)) {
    if (l.fenced) continue;
    const h = /^\s{0,3}#{1,6}\s+(.*?)\s*#*\s*$/.exec(l.text);
    if (h) {
      const base = slugify(h[1]!);
      const count = seen.get(base) ?? 0;
      seen.set(base, count + 1);
      anchors.add(count === 0 ? base : `${base}-${count}`);
    }
    for (const m of l.text.matchAll(/<a\s+(?:[^>]*\s)?(?:id|name)="([^"]+)"/g)) anchors.add(m[1]!);
  }
  return anchors;
}

/** First words of every `.command('…')` registered in the CLI entry point. */
export function cliCommands(indexSource: string): Set<string> {
  const out = new Set<string>();
  for (const m of indexSource.matchAll(/\.command\(\s*['"`]([^'"`]+)['"`]/g)) {
    const first = m[1]!.trim().split(/\s+/)[0];
    if (first) out.add(first);
  }
  return out;
}

const stripCode = (s: string): string => s.replace(/`[^`]*`/g, '');

interface LinkRef {
  target: string;
  line: number;
}

function linksOf(ls: Line[]): LinkRef[] {
  const out: LinkRef[] = [];
  for (const l of ls) {
    if (l.fenced) continue;
    const text = stripCode(l.text);
    for (const m of text.matchAll(/!?\[(?:[^\]\\]|\\.)*\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g))
      out.push({ target: m[1]!, line: l.n });
    const ref = /^\s{0,3}\[[^\]]+\]:\s*<?(\S+?)>?(?:\s+"[^"]*")?\s*$/.exec(text);
    if (ref) out.push({ target: ref[1]!, line: l.n });
    for (const m of text.matchAll(/<a\s+[^>]*href="([^"]+)"/g)) out.push({ target: m[1]!, line: l.n });
  }
  return out;
}

/** `hola <word>` invocations: inline code spans that start with `hola`, and command lines in shell fences. */
function commandsOf(ls: Line[]): { word: string; line: number }[] {
  const out: { word: string; line: number }[] = [];
  const shellFence = (lang: string) => SHELL_FENCES.includes(lang);
  for (const l of ls) {
    if (l.fenced) {
      if (!shellFence(l.fenceLang) || /^\s*(`{3,}|~{3,})/.test(l.text)) continue;
      const code = l.text.replace(/#.*$/, '');
      for (const seg of code.split(/&&|\|\||;|\|/)) {
        const m = /^\s*(?:\$\s+)?(?:[A-Z_][A-Z0-9_]*=\S*\s+)*hola\s+(\S+)/.exec(seg);
        if (m) out.push({ word: m[1]!, line: l.n });
      }
      continue;
    }
    for (const span of l.text.matchAll(/`([^`]+)`/g)) {
      const m = /^\s*(?:[A-Z_][A-Z0-9_]*=\S*\s+)*hola\s+(\S+)/.exec(span[1]!);
      if (m) out.push({ word: m[1]!, line: l.n });
    }
  }
  return out;
}

/**
 * Claim units: a list item (with its continuation lines), a table row, or a paragraph.
 * Headings and fenced code are not claims.
 */
function claimUnits(ls: Line[]): { text: string; line: number }[] {
  const units: { text: string; line: number }[] = [];
  let cur: { text: string; line: number } | null = null;
  const flush = () => {
    if (cur && cur.text.trim()) units.push(cur);
    cur = null;
  };
  for (const l of ls) {
    if (l.fenced) {
      flush();
      continue;
    }
    const t = l.text;
    if (!t.trim() || /^\s{0,3}#{1,6}\s/.test(t)) {
      flush();
      continue;
    }
    if (/^\s*\|/.test(t)) {
      flush();
      units.push({ text: t, line: l.n });
      continue;
    }
    if (/^\s*(?:[-*+]|\d+[.)])\s+/.test(t)) {
      flush();
      cur = { text: t, line: l.n };
      continue;
    }
    if (cur) cur.text += `\n${t}`;
    else cur = { text: t, line: l.n };
  }
  flush();
  return units;
}

/**
 * A claim about platform MCP aggregation: the noun phrases ("MCP aggregation", "aggregated MCP"),
 * and the same idea spelled out within one clause, even across a wrapped line ("an MCP endpoint
 * that aggregates every app").
 */
const MCP_AGGREGATION =
  /\bmcp\s+(?:aggregation|aggregator|gateway)\b|\baggregat\w*\s+(?:mcp|model context protocol)\b|\bmcp\b[^.;]{0,40}\baggregat\w*|\baggregat\w*[^.;]{0,40}\bmcp\b/i;
const NOT_SHIPPED =
  /\bnot\s+(?:shipped|implemented|built|available)\b|\bdraft\b|\bunshipped\b|\bno\s+implementation\b/i;

export interface CheckOptions {
  owned?: readonly string[];
  linkOnly?: readonly string[];
  /** Path of the CLI entry point, relative to root. */
  cliIndex?: string;
}

export function checkDocs(root: string, opts: CheckOptions = {}): DocsReport {
  const owned = opts.owned ?? OWNED_DOCS;
  const linkOnly = opts.linkOnly ?? LINK_CHECKED_DOCS;
  const commands = cliCommands(readFileSync(resolve(root, opts.cliIndex ?? 'packages/cli/src/index.ts'), 'utf8'));
  const issues: DocsIssue[] = [];
  const external = new Set<string>();
  const anchorCache = new Map<string, Set<string>>();
  const anchorsFor = (abs: string): Set<string> => {
    let a = anchorCache.get(abs);
    if (!a) {
      a = anchorsOf(readFileSync(abs, 'utf8'));
      anchorCache.set(abs, a);
    }
    return a;
  };

  const files = [...owned, ...linkOnly.filter((f) => !owned.includes(f))];
  for (const file of files) {
    const abs = resolve(root, file);
    if (!existsSync(abs)) {
      issues.push({ file, line: 0, rule: 'link', message: 'document listed for checking does not exist' });
      continue;
    }
    const ls = lines(readFileSync(abs, 'utf8'));

    for (const { target, line } of linksOf(ls)) {
      if (/^[a-z][a-z0-9+.-]*:/i.test(target)) {
        if (/^https?:/i.test(target)) external.add(target);
        continue;
      }
      const hash = target.indexOf('#');
      const pathPart = decodeURIComponent(hash >= 0 ? target.slice(0, hash) : target);
      const anchor = hash >= 0 ? decodeURIComponent(target.slice(hash + 1)) : null;
      const dest = pathPart ? normalize(join(dirname(abs), pathPart)) : abs;
      if (pathPart && !existsSync(dest)) {
        issues.push({ file, line, rule: 'link', message: `${target}: ${relative(root, dest)} does not exist` });
        continue;
      }
      if (
        anchor !== null &&
        anchor !== '' &&
        dest.endsWith('.md') &&
        statSync(dest).isFile() &&
        !anchorsFor(dest).has(anchor)
      ) {
        issues.push({
          file,
          line,
          rule: 'anchor',
          message: `${target}: no heading #${anchor} in ${relative(root, dest)}`,
        });
      }
    }

    for (const { name, line } of bareVolumesOf(ls)) {
      issues.push({
        file,
        line,
        rule: 'volume-name',
        message: `mounts volume \`${name}\` by its bare name; on the host it is \`hola_${name}\`, and the bare name creates a new, empty volume`,
      });
    }

    if (!owned.includes(file)) continue;

    for (const { word, line } of commandsOf(ls)) {
      if (CLI_FLAGS.has(word) || commands.has(word)) continue;
      issues.push({
        file,
        line,
        rule: 'command',
        message: `\`hola ${word}\` is not a command the CLI registers (packages/cli/src/index.ts)`,
      });
    }
    for (const u of claimUnits(ls)) {
      if (/tailscale/i.test(u.text) && !/experimental/i.test(u.text)) {
        issues.push({
          file,
          line: u.line,
          rule: 'tailscale-experimental',
          message: 'mentions Tailscale without labelling it experimental',
        });
      }
      if (MCP_AGGREGATION.test(u.text) && !NOT_SHIPPED.test(u.text)) {
        issues.push({
          file,
          line: u.line,
          rule: 'mcp-shipped',
          message: 'mentions MCP aggregation without saying it is not shipped',
        });
      }
    }
  }
  return { files, issues, externalLinks: [...external].sort() };
}
