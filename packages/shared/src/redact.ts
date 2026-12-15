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
//   3. by FORMAT     — bearer tokens, private-key blocks, URL userinfo, cookies,
//                       JWTs, AWS key ids, recovery flow tokens, `key=value`
//                       secrets — caught even when the value was never seen.
// Every replacement is marked `[REDACTED:<rule>]` so a reader knows something
// was removed, and counted per rule for the bundle's summary.

export type RedactionRule =
  | 'key'
  | 'known-value'
  | 'private-key'
  | 'bearer'
  | 'jwt'
  | 'url-userinfo'
  | 'cookie'
  | 'aws-key-id'
  | 'flow-token'
  | 'param';

export type RedactionCounts = Partial<Record<RedactionRule, number>>;

/** Config keys whose values are secrets. Matched case-insensitively. */
export const SECRET_KEY_RE =
  /(TOKEN|SECRET|PASSWORD|PASSWD|PASS$|_PASS_|_KEY$|_KEY_|APIKEY|API_KEY|CREDENTIAL|COOKIE|PRIVATE|SESSION|SALT|AUTH_KEY)/i;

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
  const uniq = [...new Set([...knownSecrets].filter((v) => typeof v === 'string' && v.length >= MIN_KNOWN_VALUE_LENGTH))];
  // Longest first: a secret that contains another must be replaced whole.
  uniq.sort((a, b) => b.length - a.length);
  return { knownSecrets: uniq, counts: {} };
}

const bump = (ctx: RedactionContext, rule: RedactionRule, n = 1) => {
  ctx.counts[rule] = (ctx.counts[rule] ?? 0) + n;
};

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

type FormatRule = { rule: RedactionRule; re: RegExp; replace: (m: string, ...groups: string[]) => string };

// Order matters: whole private-key blocks first (their bodies look like other
// things), then the specific token shapes, then the generic `key=value` catch-all.
const FORMAT_RULES: FormatRule[] = [
  {
    rule: 'private-key',
    re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
    replace: () => '[REDACTED:private-key]',
  },
  { rule: 'bearer', re: /\b(Bearer)\s+(?!\[REDACTED)[A-Za-z0-9._~+/=-]{8,}/gi, replace: (_m, word) => `${word} [REDACTED:bearer]` },
  { rule: 'jwt', re: /\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}/g, replace: () => '[REDACTED:jwt]' },
  {
    rule: 'url-userinfo',
    re: /\b([a-z][a-z0-9+.-]*:\/\/)(?!\[REDACTED)[^\s/@:]+:[^\s/@]+@/gi,
    replace: (_m, scheme) => `${scheme}[REDACTED:userinfo]@`,
  },
  {
    rule: 'cookie',
    re: /\b((?:Set-)?Cookie:[ \t]*)(?![ \t]*\[REDACTED)[^\r\n]+/gi,
    replace: (_m, head) => `${head}[REDACTED:cookie]`,
  },
  {
    rule: 'cookie',
    re: /\b(__Host-hola_session|hola_session)=(?!\[REDACTED)[^;\s]+/g,
    replace: (_m, name) => `${name}=[REDACTED:cookie]`,
  },
  { rule: 'aws-key-id', re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, replace: () => '[REDACTED:aws-key-id]' },
  { rule: 'flow-token', re: /\b(flow_token=)(?!\[REDACTED)[^&\s"']+/g, replace: (_m, head) => `${head}[REDACTED:flow-token]` },
  {
    rule: 'param',
    re: /\b([A-Za-z0-9_-]*(?:api[_-]?key|token|secret|password|passwd)[A-Za-z0-9_-]*)(\s*[=:]\s*)(?!\s*"?\[REDACTED)("?)([^\s"&,;]{4,})\3/gi,
    replace: (_m, name, sep, q) => `${name}${sep}${q}[REDACTED:param]${q}`,
  },
];

/** Redact one string with the known-value and format rules. Idempotent. */
export function redactText(text: string, ctx: RedactionContext): string {
  let out = text;
  // Private keys before known values so a key's body is removed as one block.
  out = applyRule(out, FORMAT_RULES[0], ctx);
  for (const secret of ctx.knownSecrets) {
    const re = new RegExp(escapeRe(secret), 'g');
    const n = (out.match(re) ?? []).length;
    if (n > 0) {
      out = out.replace(re, '[REDACTED:value]');
      bump(ctx, 'known-value', n);
    }
  }
  for (const rule of FORMAT_RULES.slice(1)) out = applyRule(out, rule, ctx);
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
