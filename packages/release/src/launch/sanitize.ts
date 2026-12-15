/**
 * Sanitization check for launch material (spec 019, contracts/launch-cli.md).
 *
 * Fails on personal data, real hostnames and addresses, keys and tokens in text files and in
 * image/video metadata, and on any media file without a visible-text record beside it
 * (`<file>.visible.txt`, written by `bin/lib/capture.mjs` from the page as it was captured).
 * Offline and read-only. A finding names the rule and a redacted hint; it never carries a
 * matched known-secret or deny-list value, and never the full text of any other match.
 *
 * Two inputs are private by design and must live outside the repository: the run's
 * known-secrets file (values the capture run generated) and the operator's deny list (the
 * owner's real domains, names and hosts). Listing those in the repository would itself be
 * the leak this check exists to prevent.
 */

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, extname, join, relative, resolve, sep } from 'node:path';
import { inflateSync } from 'node:zlib';

export type SanitizeRule =
  | 'email'
  | 'ipv4'
  | 'ipv6'
  | 'hostname'
  | 'private-key'
  | 'token'
  | 'credential'
  | 'home-path'
  | 'known-secret'
  | 'deny-list'
  | 'media-unrecorded'
  | 'oversize';

export interface Finding {
  file: string;
  line: number;
  rule: SanitizeRule;
  hint: string;
}

export interface SanitizeContext {
  /** Exact values that must never appear (one per line in the known-secrets file). */
  secrets: string[];
  /** Case-insensitive terms that must never appear (the operator's private deny list). */
  deny: string[];
}

export const MEDIA_EXTENSIONS: readonly string[] = Object.freeze(['.png', '.gif', '.webm', '.mp4', '.jpg', '.jpeg', '.webp']);
export const VISIBLE_SUFFIX = '.visible.txt';
const MAX_TEXT_BYTES = 5 * 1024 * 1024;
const WINDOW = 64 * 1024;

/** Redacted hint: the first four characters and the length, never the whole value. */
export const redact = (s: string): string => `${s.slice(0, 4)}… (${s.length} chars)`;

// --- e-mail -------------------------------------------------------------------------------
// Unicode-aware: an internationalised address (`jürgen@münchen.example` shape) is still an address.
const EMAIL = /[\p{L}\p{N}._%+-]+@((?:[\p{L}\p{N}-]+\.)+[\p{L}]{2,})/gu;

/** Documentation names (RFC 2606 / RFC 6761) are always allowed. */
export function isDocumentationDomain(domain: string): boolean {
  const d = domain.toLowerCase().replace(/\.$/, '');
  if (d === 'localhost') return true;
  if (/(^|\.)example\.(com|org|net)$/.test(d)) return true;
  return /\.(example|test|invalid|localhost)$/.test(d) || ['example', 'test', 'invalid'].includes(d);
}

// --- IPv4 -----------------------------------------------------------------------------------
// Not preceded by a word char or dot, and not followed by one (so `1.2.3.4.5` and `v1.2.3.4`
// are not addresses).
const IPV4 = /(?<![\w.])(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?![\w]|\.\d)/g;

/** Documentation ranges (RFC 5737), loopback, and the unspecified address are allowed. */
export function isAllowedIpv4(o: number[]): boolean {
  if (o.some((n) => n > 255)) return true; // not an address at all
  const [a, b, c] = o as [number, number, number, number];
  if (a === 127) return true;
  if (o.every((n) => n === 0)) return true;
  if (a === 192 && b === 0 && c === 2) return true;
  if (a === 198 && b === 51 && c === 100) return true;
  return a === 203 && b === 0 && c === 113;
}

// --- IPv6 -----------------------------------------------------------------------------------
// The full eight-group form, or a compressed form with `::` and at least two groups, so
// `std::vector` and clock times (`10:30:00`) are not addresses.
const IPV6 =
  /(?<![\w:.])(?:(?:[0-9A-Fa-f]{1,4}:){7}[0-9A-Fa-f]{1,4}|(?:[0-9A-Fa-f]{1,4}:){1,6}(?::[0-9A-Fa-f]{1,4}){1,6}|(?:[0-9A-Fa-f]{1,4}:){2,7}:|::(?:[0-9A-Fa-f]{1,4}:){1,6}[0-9A-Fa-f]{1,4})(?![\w:])/g;

/** Documentation range (RFC 3849, `2001:db8::/32`), loopback, the unspecified address and the IPv4-mapped prefix are allowed. */
export function isAllowedIpv6(addr: string): boolean {
  const a = addr.toLowerCase();
  if (a === '::1' || a === '::') return true;
  if (/^::ffff:[0-9a-f]{0,4}$/.test(a)) return true; // an IPv4-mapped prefix: the IPv4 rule checks the address
  if (a.replace(/[^0-9a-f]/g, '').length < 4) return true; // `a::b`, `c::d`: too short to be anyone's address
  return /^2001:0?db8(?::|$)/.test(a);
}

// --- host names -------------------------------------------------------------------------------
// At least one real label before the zone, so `<ip>.sslip.io` and `*.ts.net` in prose about
// the rule are not themselves findings.
const IP_EMBEDDING_HOST = /(?<![\w-])[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.(?:sslip|nip|xip)\.io\b/gi;
const TAILNET_HOST = /(?<![\w-])[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.ts\.net\b/gi;
const PRIVATE_ZONE_HOST =
  /(?<![\w.-])[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.(?:home\.arpa|localdomain|local|lan|home|internal|corp)(?![\w-]|\.[A-Za-z0-9])/gi;
/** Well-known names inside private zones that identify nobody. */
const ALLOWED_PRIVATE_HOSTS = new Set(['host.docker.internal', 'gateway.docker.internal']);

// --- keys and tokens -------------------------------------------------------------------------------
const PRIVATE_KEY = /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----|PuTTY-User-Key-File-\d/g;
const TOKENS: readonly RegExp[] = [
  /\bgh[pousr]_[A-Za-z0-9]{36,}\b/g, // GitHub classic tokens
  /\bgithub_pat_[A-Za-z0-9_]{22,}\b/g, // GitHub fine-grained tokens
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, // AWS access key ids
  /\bxox[abeprs]-[A-Za-z0-9-]{10,}\b/g, // Slack (bot, user, app, refresh, legacy)
  /\bhooks\.slack\.com\/services\/[A-Za-z0-9/_-]{20,}/g, // Slack incoming webhook
  /\bnpm_[A-Za-z0-9]{36}\b/g, // npm
  /\b(?:sk|rk)_live_[A-Za-z0-9]{16,}\b/g, // Stripe live keys
  /\btskey-[A-Za-z0-9-]{10,}\b/g, // Tailscale auth and API keys
  /\bglpat-[A-Za-z0-9_-]{20,}\b/g, // GitLab
  /\bAIza[0-9A-Za-z_-]{35}\b/g, // Google API keys
  /\bsk-[A-Za-z0-9_-]{20,}\b/g, // OpenAI/Anthropic-style secret keys
  /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, // JWT
  /\bBearer\s+[A-Za-z0-9._~+/-]{20,}=*/gi, // a literal bearer credential, any case
];

// A password in a URL's user info: `scheme://user:<password>@host`.
const URL_USERINFO = /\b[a-z][a-z0-9+.-]*:\/\/([^\s/:@]+):([^\s/@]+)@/gi;

// --- credential assignments -------------------------------------------------------------------
const CREDENTIAL =
  /\b([A-Za-z0-9_]*(?:password|passwd|secret|token|api[_-]?key|apikey|private[_-]?key)[A-Za-z0-9_]*)["']?\s*[:=]\s*["']?([^\s"',;]{8,})/gi;
const PLACEHOLDER_VALUE =
  /^(?:<.*>?|\$\{?.*|\{\{.*\}\}|\*+|x{4,}|X{4,}|\.{3}|changeme|change-me|example.*|redacted.*|placeholder|dummy|none|null|undefined|true|false|required|optional|process\.env\..*|env\..*)$/i;

/** A value that looks like a real secret: mixed letters and digits, or long. */
function looksSecret(v: string): boolean {
  if (PLACEHOLDER_VALUE.test(v) || /REDACTED|<|>|\$\{|\{\{/.test(v)) return false;
  return (/[A-Za-z]/.test(v) && /\d/.test(v)) || v.length >= 20;
}

// --- home directories -------------------------------------------------------------------------
const HOME_PATH = /(?:\/home|\/Users)\/([A-Za-z0-9._-]+)|[A-Za-z]:\\Users\\([^\\\s"']+)/g;
const GENERIC_USERS = new Set([
  'user',
  'runner',
  'runneradmin',
  'hola',
  'ubuntu',
  'debian',
  'node',
  'vscode',
  'codespace',
  'root',
  'admin',
  'public',
  'default',
]);

/** Every finding in one piece of text. `line` is 1-based; pass 0 for metadata. */
export function scanText(text: string, file: string, ctx: SanitizeContext, lineOffset = 0): Finding[] {
  const out: Finding[] = [];
  const lowered = ctx.deny.map((d) => d.toLowerCase());
  text.split('\n').forEach((line, i) => {
    const n = lineOffset === -1 ? 0 : lineOffset + i + 1;
    const add = (rule: SanitizeRule, hint: string) => out.push({ file, line: n, rule, hint });

    for (const m of line.matchAll(EMAIL)) {
      if (!isDocumentationDomain(m[1]!) && m[0].toLowerCase() !== 'git@github.com') add('email', redact(m[0]));
    }
    for (const m of line.matchAll(IPV4)) {
      if (!isAllowedIpv4([m[1], m[2], m[3], m[4]].map(Number))) add('ipv4', redact(m[0]));
    }
    for (const m of line.matchAll(IPV6)) {
      if (!isAllowedIpv6(m[0])) add('ipv6', redact(m[0]));
    }
    for (const m of line.matchAll(IP_EMBEDDING_HOST)) add('hostname', `IP-embedding host ${redact(m[0])}`);
    for (const m of line.matchAll(TAILNET_HOST)) add('hostname', `tailnet host ${redact(m[0])}`);
    for (const m of line.matchAll(PRIVATE_ZONE_HOST)) {
      if (!ALLOWED_PRIVATE_HOSTS.has(m[0].toLowerCase())) add('hostname', `private-zone host ${redact(m[0])}`);
    }
    for (const m of line.matchAll(PRIVATE_KEY)) add('private-key', m[0].slice(0, 16));
    for (const re of TOKENS) for (const m of line.matchAll(re)) add('token', redact(m[0]));
    for (const m of line.matchAll(URL_USERINFO)) {
      const pw = m[2]!;
      if (!PLACEHOLDER_VALUE.test(pw) && !/<|\$\{|\{\{|\*{3,}/.test(pw)) add('credential', `password in a URL for ${redact(m[1]!)}`);
    }
    for (const m of line.matchAll(CREDENTIAL)) {
      if (looksSecret(m[2]!)) add('credential', `${m[1]} = ${redact(m[2]!)}`);
    }
    for (const m of line.matchAll(HOME_PATH)) {
      const name = m[1] ?? m[2] ?? '';
      if (!GENERIC_USERS.has(name.toLowerCase())) add('home-path', `home directory of ${redact(name)}`);
    }
    ctx.secrets.forEach((s, k) => {
      if (s && line.includes(s)) add('known-secret', `known-secret #${k + 1}`);
    });
    const low = line.toLowerCase();
    lowered.forEach((d, k) => {
      if (d && low.includes(d)) add('deny-list', `deny-list term #${k + 1}`);
    });
  });
  return out;
}

// --- media metadata ---------------------------------------------------------------------------

/** Printable ASCII runs of at least `min` characters. */
function printableRuns(buf: Uint8Array, min = 6): string[] {
  const out: string[] = [];
  let cur = '';
  for (const b of buf) {
    if (b >= 0x20 && b < 0x7f) cur += String.fromCharCode(b);
    else {
      if (cur.length >= min) out.push(cur);
      cur = '';
    }
  }
  if (cur.length >= min) out.push(cur);
  return out;
}

const latin1 = (b: Uint8Array): string => Buffer.from(b).toString('latin1');

/** Text carried by PNG ancillary chunks (tEXt, zTXt, iTXt, eXIf). Null when not a PNG. */
export function pngText(buf: Uint8Array): string[] | null {
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (buf.length < 8 || sig.some((v, i) => buf[i] !== v)) return null;
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const out: string[] = [];
  let p = 8;
  while (p + 8 <= buf.length) {
    const len = view.getUint32(p);
    const type = latin1(buf.subarray(p + 4, p + 8));
    const data = buf.subarray(p + 8, Math.min(buf.length, p + 8 + len));
    p += 12 + len;
    const nul = data.indexOf(0);
    if (type === 'tEXt' && nul >= 0) out.push(`${latin1(data.subarray(0, nul))}: ${latin1(data.subarray(nul + 1))}`);
    else if (type === 'zTXt' && nul >= 0) {
      try {
        out.push(`${latin1(data.subarray(0, nul))}: ${latin1(inflateSync(data.subarray(nul + 2)))}`);
      } catch {
        out.push(...printableRuns(data));
      }
    } else if (type === 'iTXt' && nul >= 0) {
      const compressed = data[nul + 1] === 1;
      let q = nul + 3;
      for (let k = 0; k < 2; k++) {
        const z = data.indexOf(0, q);
        q = z < 0 ? data.length : z + 1;
      }
      const body = data.subarray(q);
      try {
        out.push(`${latin1(data.subarray(0, nul))}: ${Buffer.from(compressed ? inflateSync(body) : body).toString('utf8')}`);
      } catch {
        out.push(...printableRuns(body));
      }
    } else if (/^[a-z]/.test(type)) out.push(...printableRuns(data)); // eXIf and any other ancillary chunk
    if (type === 'IEND') break;
  }
  // Bytes appended after IEND (or after a truncated chunk) are invisible to viewers but travel with the file.
  if (p < buf.length) out.push(...printableRuns(buf.subarray(Math.min(p, buf.length))));
  return out;
}

/** Text carried by GIF comment and application extensions. Null when not a GIF. */
export function gifText(buf: Uint8Array): string[] | null {
  if (buf.length < 13 || latin1(buf.subarray(0, 3)) !== 'GIF') return null;
  const out: string[] = [];
  let p = 13;
  const flags = buf[10]!;
  if (flags & 0x80) p += 3 * (1 << ((flags & 0x07) + 1));
  const subBlocks = (): Uint8Array => {
    const parts: number[] = [];
    while (p < buf.length) {
      const n = buf[p++]!;
      if (n === 0) break;
      for (let k = 0; k < n && p < buf.length; k++) parts.push(buf[p++]!);
    }
    return Uint8Array.from(parts);
  };
  while (p < buf.length) {
    const b = buf[p++]!;
    if (b === 0x3b) break; // trailer
    if (b === 0x21) {
      const label = buf[p++]!;
      const data = subBlocks();
      if (label === 0xfe || label === 0xff) out.push(...printableRuns(data, 3));
      continue;
    }
    if (b === 0x2c) {
      const f = buf[p + 8] ?? 0;
      p += 9;
      if (f & 0x80) p += 3 * (1 << ((f & 0x07) + 1));
      p += 1; // LZW minimum code size
      subBlocks();
      continue;
    }
    break; // unknown block: stop parsing; the rest is scanned as raw bytes below
  }
  // Anything after the trailer (or after an unknown block) travels with the file: scan it.
  if (p < buf.length) out.push(...printableRuns(buf.subarray(p)));
  return out;
}

/** Metadata strings of a media file: format-aware where we can parse it, else header/trailer windows. */
export function mediaText(buf: Uint8Array): string[] {
  const png = pngText(buf);
  if (png) return png;
  const gif = gifText(buf);
  if (gif) return gif;
  if (buf.length <= 2 * WINDOW) return printableRuns(buf);
  return [...printableRuns(buf.subarray(0, WINDOW)), ...printableRuns(buf.subarray(buf.length - WINDOW))];
}

// --- files ------------------------------------------------------------------------------------

const SKIP_DIRS = new Set(['node_modules', '.git']);

function walk(p: string, out: string[]): void {
  const st = statSync(p);
  if (st.isDirectory()) {
    if (SKIP_DIRS.has(basename(p))) return;
    for (const e of readdirSync(p).sort()) walk(join(p, e), out);
  } else if (st.isFile()) out.push(p);
}

const isMedia = (f: string): boolean => MEDIA_EXTENSIONS.includes(extname(f).toLowerCase());

/** Read a one-value-per-line file (comments with `#`, blank lines skipped). */
export function readList(file: string): string[] {
  return readFileSync(file, 'utf8')
    .split('\n')
    .map((l) => l.replace(/\r$/, ''))
    .filter((l) => l.trim() && !l.trimStart().startsWith('#'));
}

/** True when `p` lies inside `dir` (or is `dir`). */
export const isInside = (p: string, dir: string): boolean => {
  const r = relative(resolve(dir), resolve(p));
  return r === '' || (!r.startsWith('..') && !r.startsWith(sep) && !/^[A-Za-z]:/.test(r));
};

export interface SanitizeOptions {
  secrets?: string[];
  deny?: string[];
  /** Absolute paths never scanned (the secrets and deny files themselves). */
  exclude?: string[];
  /** Paths are reported relative to this directory. */
  base?: string;
}

/** Scan files and directories. Returns every finding; an empty array means clean. */
export function sanitizePaths(paths: string[], opts: SanitizeOptions = {}): Finding[] {
  const ctx: SanitizeContext = {
    secrets: (opts.secrets ?? []).filter((s) => s.length >= 6),
    deny: (opts.deny ?? []).filter((s) => s.trim().length >= 3).map((s) => s.trim()),
  };
  const exclude = new Set((opts.exclude ?? []).map((e) => resolve(e)));
  const files: string[] = [];
  for (const p of paths) walk(resolve(p), files);
  const shown = (f: string) => (opts.base ? relative(opts.base, f) : f);
  const out: Finding[] = [];
  for (const f of files) {
    if (exclude.has(f)) continue;
    if (isMedia(f)) {
      if (!existsSync(f + VISIBLE_SUFFIX)) {
        out.push({ file: shown(f), line: 0, rule: 'media-unrecorded', hint: `no ${basename(f)}${VISIBLE_SUFFIX} visible-text record` });
      }
      const meta = mediaText(new Uint8Array(readFileSync(f)));
      for (const t of meta) out.push(...scanText(t, shown(f), ctx, -1));
      continue;
    }
    if (statSync(f).size > MAX_TEXT_BYTES) {
      out.push({ file: shown(f), line: 0, rule: 'oversize', hint: 'text file over 5 MiB was not read' });
      continue;
    }
    out.push(...scanText(readFileSync(f, 'utf8'), shown(f), ctx));
  }
  return out;
}
