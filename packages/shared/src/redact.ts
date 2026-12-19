// Secret redaction for anything the CLI or server may print or write for sharing (spec 016,
// FR-016/FR-021, contracts/redaction.md): `hola doctor` output, the support
// bundle, and job errors echoed back to the operator.
//
// Three families of rule, applied in a fixed order so the result is
// deterministic and idempotent:
//   1. by KEY NAME   — a config key that names a secret has its value replaced;
//   2. by KNOWN VALUE — every secret value from the config being exported is
//                       replaced wherever else it appears (a token echoed in a
//                       URL or an error message);
//   3. by FORMAT     — bearer tokens and other Authorization values, private-key
//                       blocks (complete or truncated), URL userinfo, cookies,
//                       JWTs, AWS key ids, GitHub/Tailscale tokens, recovery
//                       flow tokens, `key=value` and JSON `"key":"value"`
//                       secrets — caught even when the value was never seen.
// Every replacement is marked `[REDACTED:<rule>]` so a reader knows something
// was removed, and counted per rule for the bundle's summary.

export type RedactionRule =
  | 'key'
  | 'known-value'
  | 'private-key'
  | 'bearer'
  | 'authorization'
  | 'jwt'
  | 'url-userinfo'
  | 'cookie'
  | 'aws-key-id'
  | 'vendor-token'
  | 'mcp-token'
  | 'flow-token'
  | 'param';

export type RedactionCounts = Partial<Record<RedactionRule, number>>;

/** Config keys whose values are secrets. Matched case-insensitively. */
export const SECRET_KEY_RE =
  /(TOKEN|SECRET|PASSWORD|PASSWD|PASSPHRASE|PASS$|_PASS_|_KEY$|_KEY_|APIKEY|API_KEY|CREDENTIAL|COOKIE|PRIVATE|SESSION|SALT|AUTH_KEY|AUTHKEY|AUTHORIZATION)/i;

/** Values shorter than this are redacted by key only (redacting "admin" everywhere would shred the bundle). */
export const MIN_KNOWN_VALUE_LENGTH = 8;

export function isSecretKey(key: string): boolean {
  return SECRET_KEY_RE.test(key);
}

export interface RedactionContext {
  /** Secret values to remove wherever they appear (rule `known-value`). */
  knownSecrets: string[];
  counts: RedactionCounts;
}

export function newRedactionContext(knownSecrets: Iterable<string> = []): RedactionContext {
  const all = new Set<string>();
  for (const v of knownSecrets) {
    if (typeof v !== 'string' || v.length < MIN_KNOWN_VALUE_LENGTH) continue;
    // A secret is also caught where it was percent-encoded (a URL query) or
    // JSON-escaped (an error body quoted inside a message).
    for (const form of [v, encodedForm(v), JSON.stringify(v).slice(1, -1), jsonSlashEscapedForm(v)]) if (form) all.add(form);
  }
  const uniq = [...all];
  // Longest first: a secret that contains another must be replaced whole.
  uniq.sort((a, b) => b.length - a.length);
  return { knownSecrets: uniq, counts: {} };
}

function encodedForm(v: string): string | undefined {
  try {
    return encodeURIComponent(v);
  } catch {
    return undefined; // a lone surrogate cannot be encoded, so it cannot appear encoded either
  }
}

function jsonSlashEscapedForm(v: string): string | undefined {
  // Some encoders also escape `/` as `\/`.
  const escaped = JSON.stringify(v).slice(1, -1).replace(/\//g, '\\/');
  return escaped === v ? undefined : escaped;
}

const bump = (ctx: RedactionContext, rule: RedactionRule, n = 1) => {
  ctx.counts[rule] = (ctx.counts[rule] ?? 0) + n;
};

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

type FormatRule = { rule: RedactionRule; re: RegExp; replace: (m: string, ...groups: string[]) => string };

// Order matters: whole private-key blocks first (their bodies look like other
// things), then the specific token shapes, then the generic `key=value` catch-all.
const AUTH_SCHEMES = '(?:Basic|Bearer|Token|Digest|Negotiate|NTLM|Key|ApiKey|Api-Key|SSWS)';
const PRIVATE_KEY_RULES: FormatRule[] = [
  {
    rule: 'private-key',
    re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
    replace: () => '[REDACTED:private-key]',
  },
  {
    // A block cut off before its END line (a truncated message or log tail):
    // everything from BEGIN on is key material.
    rule: 'private-key',
    re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*$/g,
    replace: () => '[REDACTED:private-key]',
  },
];
const FORMAT_RULES: FormatRule[] = [
  { rule: 'bearer', re: /\b(Bearer)\s+(?!\[REDACTED)[A-Za-z0-9._~+/=-]{8,}/gi, replace: (_m, word) => `${word} [REDACTED:bearer]` },
  {
    // Any Authorization header value, whatever the scheme (`Basic`, `token`, …)
    // and however short; the `bearer` rule above keeps its own marker.
    rule: 'authorization',
    re: new RegExp(
      `\\b((?:Proxy-)?Authorization\\\\?["']?\\s*[:=][ \\t]*\\\\?["']?)(?!(?:${AUTH_SCHEMES}[ \\t]+)?\\[REDACTED)((?:${AUTH_SCHEMES}[ \\t]+)?)([^\\s"'\\\\,;]+)`,
      'gi',
    ),
    replace: (_m, head, scheme) => `${head}${scheme}[REDACTED:authorization]`,
  },
  { rule: 'jwt', re: /\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}/g, replace: () => '[REDACTED:jwt]' },
  {
    // The password may itself contain `@` (common in DSNs), and the user may be
    // empty (`redis://:pw@host`): everything up to the LAST `@` of the authority.
    rule: 'url-userinfo',
    re: /\b([a-z][a-z0-9+.-]*:\/\/)(?!\[REDACTED)[^\s/@:"'<>]*:[^\s/"'<>]+@/gi,
    replace: (_m, scheme) => `${scheme}[REDACTED:userinfo]@`,
  },
  {
    rule: 'cookie',
    re: /\b((?:Set-)?Cookie:[ \t]*)(?![ \t]*\[REDACTED)[^\r\n]+/gi,
    replace: (_m, head) => `${head}[REDACTED:cookie]`,
  },
  {
    rule: 'cookie',
    re: /\b(__Host-hola_session|hola_session|authentik_session)=(?!\[REDACTED)[^;\s]+/g,
    replace: (_m, name) => `${name}=[REDACTED:cookie]`,
  },
  { rule: 'aws-key-id', re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, replace: () => '[REDACTED:aws-key-id]' },
  {
    // Credentials Hola handles by name: GitHub tokens (ghcr.io registry
    // credentials) and Tailscale auth keys (private ingress).
    rule: 'vendor-token',
    re: /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{22,}|tskey-[a-z]+-[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*)/g,
    replace: () => '[REDACTED:vendor-token]',
  },
  {
    // A Hola MCP token (`hola_mcp_<id>_<secret>`) and any `hola_mcp_` run, including a truncated one,
    // in a header, JSON, a URL, or with its underscores percent-encoded (spec 002, slice 05, D05-13).
    // Ahead of the generic `param` rule so `X-API-Key: <token>` is named for what it is.
    // Not `\b`: after a percent-escape (`Bearer%20hola_mcp_…`, `%3Dhola_mcp_…`) or an underscore the
    // preceding character is a word character, so a word boundary would let the token through.
    rule: 'mcp-token',
    re: /(?:(?<=%[0-9A-Fa-f]{2})|(?<![A-Za-z]))hola(?:_|%5[Ff])mcp(?:_|%5[Ff])[A-Za-z0-9_%-]*/g,
    replace: () => '[REDACTED:mcp-token]',
  },
  { rule: 'flow-token', re: /\b(flow_token=)(?!\[REDACTED)[^&\s"']+/g, replace: (_m, head) => `${head}[REDACTED:flow-token]` },
  {
    // `name=value`, `name: value`, and the JSON forms `"name":"value"` and
    // `\"name\":\"value\"` (a JSON body quoted inside a message). A quoted value
    // is removed whole, spaces included.
    rule: 'param',
    re: /\b([A-Za-z0-9_-]*(?:api[_-]?key|token|secret|password|passwd)[A-Za-z0-9_-]*)(\\?["']?\s*[=:]\s*)(?:(\\?["'])(?!\[REDACTED)((?:(?!\3)[^\r\n])+?)\3|(?!\[REDACTED|["'\\])([^\s"'&,;]{4,}))/gi,
    replace: (_m, name, sep, q) => (q ? `${name}${sep}${q}[REDACTED:param]${q}` : `${name}${sep}[REDACTED:param]`),
  },
];

/** Redact one string with the known-value and format rules. Idempotent. */
export function redactText(text: string, ctx: RedactionContext): string {
  let out = text;
  // Private keys before known values so a key's body is removed as one block.
  for (const rule of PRIVATE_KEY_RULES) out = applyRule(out, rule, ctx);
  for (const secret of ctx.knownSecrets) {
    const re = new RegExp(escapeRe(secret), 'g');
    const n = (out.match(re) ?? []).length;
    if (n > 0) {
      out = out.replace(re, '[REDACTED:value]');
      bump(ctx, 'known-value', n);
    }
  }
  for (const rule of FORMAT_RULES) out = applyRule(out, rule, ctx);
  return out;
}

function applyRule(text: string, rule: FormatRule, ctx: RedactionContext): string {
  let n = 0;
  const out = text.replace(rule.re, (...args: unknown[]) => {
    n += 1;
    const m = args[0] as string;
    const groups = args.slice(1, -2).map((g) => (typeof g === 'string' ? g : ''));
    return rule.replace(m, ...groups);
  });
  if (n > 0) bump(ctx, rule.rule, n);
  return out;
}

/**
 * Redact a config map (e.g. a parsed `.env`): secret-named keys keep their key
 * and lose their value; every other value is passed through `redactText`.
 * Returns the redacted copy and the context (holding the secrets it learned,
 * for redacting the rest of a bundle).
 */
export function redactConfig(
  config: Record<string, string>,
  ctx: RedactionContext = newRedactionContext(),
): { values: Record<string, string>; ctx: RedactionContext } {
  const learned = Object.entries(config)
    .filter(([k, v]) => isSecretKey(k) && typeof v === 'string' && v.length > 0)
    .map(([, v]) => v);
  const merged = newRedactionContext([...ctx.knownSecrets, ...learned]);
  merged.counts = ctx.counts;
  const values: Record<string, string> = {};
  for (const [k, v] of Object.entries(config)) {
    if (isSecretKey(k) && v) {
      values[k] = '[REDACTED:key]';
      bump(merged, 'key');
    } else {
      values[k] = redactText(String(v ?? ''), merged);
    }
  }
  return { values, ctx: merged };
}

/** Deep-redact any JSON-shaped value (strings redacted; secret-named object keys blanked). */
export function redactDeep<T>(value: T, ctx: RedactionContext): T {
  const walk = (v: unknown, key?: string): unknown => {
    if (typeof v === 'string') {
      if (key && isSecretKey(key) && v && !v.startsWith('[REDACTED')) {
        bump(ctx, 'key');
        return '[REDACTED:key]';
      }
      return redactText(v, ctx);
    }
    if (Array.isArray(v)) return v.map((x) => walk(x));
    if (v && typeof v === 'object') {
      const out: Record<string, unknown> = {};
      for (const [k, x] of Object.entries(v as Record<string, unknown>)) out[k] = walk(x, k);
      return out;
    }
    return v;
  };
  return walk(value) as T;
}

/** Convenience for one-off output (job errors, hints): format rules only. */
export function redactForDisplay(text: string): string {
  return redactText(text, newRedactionContext());
}
