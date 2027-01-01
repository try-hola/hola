/**
 * Strict Docker Compose schema + semantic validation (issue #13).
 *
 * Pure, dependency-light validator that turns a Compose document into a list of
 * structured {@link ValidationIssue}s with stable codes, severity, and field
 * paths. It is intentionally free of any server/service coupling so it can be
 * reused by the server's ValidationService, and (optionally) by the SDK/CLI.
 *
 * Architecture note: Hola routes all application ingress through Traefik, so
 * publishing host ports is unsupported. Any `ports:` entry is therefore an
 * error (`HOST_PORT_NOT_ALLOWED`); use `expose:` for container-internal ports.
 * `network_mode: host` is rejected for the same reason — it publishes every
 * container port on the host, bypassing the `ports:` rule
 * (`HOST_NETWORK_MODE_NOT_ALLOWED`).
 *
 * Images must be pinned for reproducible deploys: an explicit, immutable tag or
 * an `@sha256:` digest. A missing tag (implicitly `:latest`) or a known mutable
 * tag (`latest`, `stable`, …) is an error (`IMAGE_MISSING_TAG` /
 * `IMAGE_MUTABLE_TAG`).
 *
 * The document is parsed with YAML merge keys resolved (`merge: true`) so that
 * fields pulled in via an anchor (`<<: *anchor`) are validated exactly as Docker
 * Compose sees them — otherwise a host port hidden behind a merge would slip past.
 *
 * Service keys, lifecycle-hook keys and network definition keys are checked
 * against allowlists (#887): {@link ALLOWED_SERVICE_KEYS},
 * {@link ALLOWED_HOOK_KEYS} and {@link ALLOWED_NETWORK_KEYS}. A key Hola does
 * not support is an error naming it, so a key Compose adds later is refused
 * until it is reviewed. Only `bridge` networks are accepted.
 *
 * Privilege-bearing keys are refused (F02b). Nothing in Hola grants an app a
 * host namespace, a host device, an extra capability, a host file read, or an
 * externally-defined service body, so there is no grant to check against and
 * the honest answer is a refusal naming the key and the service. See
 * {@link PRIVILEGE_BEARING_KEYS} for the per-key reasoning — and
 * {@link validatePrivileges} for the one exception, `privileged`, which warns
 * rather than errors because shipped catalog apps depend on it.
 */

import { parse as parseYAML } from 'yaml';
import type { ValidationIssue, ValidationSeverity, ComposeIssueCode } from './index';
import { TAILSCALE_SERVICE, TAILSCALE_BACKEND_NETWORK, TAILSCALE_EGRESS_NETWORK } from './tailscale-ingress';

// Loose structural shapes — we validate them, so they are deliberately permissive.
interface RawService {
  image?: unknown;
  build?: unknown;
  ports?: unknown;
  expose?: unknown;
  network_mode?: unknown;
  environment?: unknown;
  volumes?: unknown;
  networks?: unknown;
  secrets?: unknown;
  [key: string]: unknown;
}

interface RawCompose {
  version?: unknown;
  name?: unknown;
  services?: unknown;
  volumes?: unknown;
  networks?: unknown;
  secrets?: unknown;
  configs?: unknown;
  [key: string]: unknown;
}

const SUPPORTED_TOP_LEVEL_KEYS = new Set(['version', 'name', 'services', 'volumes', 'networks', 'secrets', 'configs']);

// Compose service names: start alphanumeric, then alphanumerics, `_`, `.`, `-`.
const SERVICE_NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/;
/**
 * DNS names the platform's own containers answer to on the shared `hola`
 * network, enumerated from `packages/compose/docker-compose.yml` (service name
 * and `container_name`, plus the dev overlay's `-dev` names). None is a name an
 * app has a reason to use, so an app that declares one is refused (#622).
 */
export const PLATFORM_HOLA_ALIASES: readonly string[] = [
  'hola-server',
  'hola-server-dev',
  'hola-web',
  'hola-web-dev',
  'traefik',
  'traefik-init',
  'authentik-postgres',
  'authentik-server',
  'authentik-worker',
  'authentik-ldap',
  // Contract channel gateway (hola#660) and the server's alias it forwards to.
  // A provider app named either would intercept the channel (#622 ordering).
  'hola-contracts',
  'hola-api',
  // MCP aggregation (spec 002): the gateway Hola joins to enabled apps' default
  // networks and its auth adapter. Reserved by name so the reconciler's runtime
  // refusal set names them explicitly, beyond the `hola-` prefix (D02-8).
  'hola-mcp-gateway',
  'hola-mcp-auth',
  // The MCP one-shot that sets the owners and modes of the MCP volumes (foundation), and the
  // Compose service keys of the gateway and the auth adapter (slices 03 and 04): each service
  // key is also an alias on the `hola` network, so it is reserved with the container names.
  'hola-mcp-init',
  'mcp-init',
  'mcp-gateway',
  'mcp-auth',
];
/**
 * Generic platform service names that are ALSO aliases on `hola` (`server`,
 * `web`, `contracts`: the Compose service keys of `hola-server`, `hola-web` and
 * `hola-contracts`). They cannot be reserved: they are ordinary names for an
 * app's own services, and no platform container looks them up. An app's
 * internal sibling of the same name can be shadowed by the platform's (#622),
 * so the install-time check reports it as a warning.
 */
export const PLATFORM_HOLA_GENERIC_ALIASES: readonly string[] = ['server', 'web', 'contracts'];

/**
 * Name prefixes reserved for the platform's own containers, so a platform
 * container added later is already a name no app holds. Every entry of
 * {@link PLATFORM_HOLA_ALIASES} except `traefik`/`traefik-init` falls under
 * one; those two are reserved by name.
 */
export const RESERVED_DNS_NAME_PREFIXES: readonly string[] = ['hola-', 'authentik-'];

/**
 * A DNS name as Docker's embedded resolver compares it: case-insensitive, and
 * a fully qualified form with a trailing dot answers for the bare name.
 *
 * Case is folded one code point at a time, the way Docker lowercases a name
 * (Go's `strings.ToLower`), not with JavaScript's full mapping: the two differ
 * for U+0130, which Docker folds to an ASCII `i` and JavaScript to `i` plus a
 * combining dot. A name is compared as Docker will answer it.
 */
export function normalizeDnsName(name: string): string {
  return Array.from(name.trim(), (ch) => (ch === '\u0130' ? 'i' : ch.toLowerCase()))
    .join('')
    .replace(/\.+$/, '');
}

/**
 * The characters of a DNS label an app may declare: ASCII letters, digits,
 * `-` and `_` (Compose service keys also allow `.`, refused separately).
 * Anything else is either not a name Docker compares as written (a non-ASCII
 * character can fold to an ASCII one) or not a literal at all (`${VAR}` is
 * interpolated by Compose after validation, from the app's own environment).
 */
const PLAIN_DNS_NAME_RE = /^[A-Za-z0-9_-]+$/;

/** True when `name` contains only characters a plain DNS label may hold (dots allowed). */
export function isPlainDnsName(name: string): boolean {
  return PLAIN_DNS_NAME_RE.test(name.replace(/\./g, ''));
}

/**
 * The deployment-id shapes the platform mints: `<app-slug>-<8 hex>` (#115),
 * and the bare UUID of installs that predate it. A deployment id is the name
 * Traefik routes to (`http://<deploymentId>:<port>`), so the whole shape is
 * reserved: an app may not hold a name that is, or could later become,
 * another deployment's routing name.
 */
const ROUTING_NAME_RE = /-[0-9a-f]{8}$/i;
const LEGACY_ROUTING_NAME_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** True when `name` has the shape of a deployment's routing name. */
export function isRoutingNameShaped(name: string): boolean {
  const n = normalizeDnsName(name);
  return ROUTING_NAME_RE.test(n) || LEGACY_ROUTING_NAME_RE.test(n);
}

/**
 * Why an app may not hold `name` as a DNS name (a service key,
 * `container_name`, network alias or `hostname`), or undefined when it may.
 *  - `reserved`: a platform name, or one under a platform prefix.
 *  - `qualified`: it contains a dot. Docker answers `<name>.<network>` for a
 *    container's name on that network, and answers a dotted alias before any
 *    upstream resolver, so a dotted name can stand in for a qualified platform
 *    name or an external host.
 *  - `invalid`: a character outside ASCII letters, digits, `-` and `_`,
 *    including a `${VAR}` interpolation (see {@link isPlainDnsName}).
 *  - `routing`: the shape of a deployment's routing name.
 */
export type AppDnsNameProblem = 'reserved' | 'qualified' | 'invalid' | 'routing';

export function appDnsNameProblem(name: string): AppDnsNameProblem | undefined {
  const n = normalizeDnsName(name);
  if (RESERVED_SERVICE_NAMES.has(n) || RESERVED_DNS_NAME_PREFIXES.some((p) => n.startsWith(p))) return 'reserved';
  if (name.includes('.')) return 'qualified';
  if (!isPlainDnsName(name)) return 'invalid';
  if (isRoutingNameShaped(n)) return 'routing';
  return undefined;
}

// Service names reserved for platform-injected components (spec 004): a
// user-authored service of this name is a validation error, never silently
// shadowed or merged. Currently just the container-logs proxy sidecar.
export const RESERVED_SERVICE_NAMES: ReadonlySet<string> = new Set([
  'hola-docker-proxy',
  // Platform containers that sit on the shared `hola` network (#622). Every
  // service name and `container_name` is a DNS alias on every network the
  // container joins, so an app service called `hola-server` would be
  // answered on `hola` alongside (or instead of) the real one.
  ...PLATFORM_HOLA_ALIASES,
  // Opt-in private Tailscale ingress companion (spec 010): platform-injected
  // after validation, so an app-authored service of this name is refused.
  TAILSCALE_SERVICE,
]);
// Networks the private-ingress injection declares (spec 010). An app that
// pre-declared one could widen the "backend only" network the companion joins.
export const RESERVED_NETWORK_NAMES: ReadonlySet<string> = new Set([
  TAILSCALE_BACKEND_NETWORK,
  TAILSCALE_EGRESS_NETWORK,
  // The shared routing network. Hola joins an app to it (the ingress service,
  // and every service of a contract provider) after validation; a package that
  // declares it could put any service on it, with any alias (#622). No catalog
  // package declares it.
  'hola',
]);
// Permissive image reference: optional registry[:port]/, path, optional :tag, optional @sha256:digest.
const IMAGE_REF_RE = /^([a-z0-9.-]+(:[0-9]+)?\/)?[a-z0-9][a-z0-9._/-]*(:[\w][\w.-]*)?(@sha256:[a-f0-9]{64})?$/i;
// Floating tags that move over time — pinning to them defeats reproducible
// deploys, so they are rejected unless the reference is also digest-pinned.
const MUTABLE_IMAGE_TAGS = new Set([
  'latest',
  'stable',
  'edge',
  'nightly',
  'rolling',
  'current',
  'lts',
  'dev',
  'devel',
  'develop',
  'main',
  'master',
  'mainline',
  'trunk',
  'release',
  'beta',
  'alpha',
  'rc',
  'canary',
  'next',
  'unstable',
]);
// Env var keys: POSIX-ish (letter/underscore start).
const ENV_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

function issue(code: ComposeIssueCode, severity: ValidationSeverity, message: string, path?: string): ValidationIssue {
  // `field` is kept in sync with `path` for back-compat with existing consumers.
  return { code, severity, message, path, field: path };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Names of top-level resources that count as "defined" (including external ones). */
function definedNames(block: unknown): Set<string> {
  const names = new Set<string>();
  if (isPlainObject(block)) {
    for (const key of Object.keys(block)) names.add(key);
  }
  return names;
}

function validateEnvironment(env: unknown, basePath: string, issues: ValidationIssue[]): void {
  if (env === undefined || env === null) return;

  if (Array.isArray(env)) {
    const seen = new Set<string>();
    env.forEach((entry, i) => {
      if (typeof entry !== 'string') {
        issues.push(
          issue('INVALID_ENV_FORM', 'error', 'Environment entries must be "KEY=value" strings', `${basePath}[${i}]`),
        );
        return;
      }
      const key = entry.split('=', 1)[0];
      if (!ENV_KEY_RE.test(key)) {
        issues.push(
          issue('INVALID_ENV_FORM', 'error', `Invalid environment variable name '${key}'`, `${basePath}[${i}]`),
        );
        return;
      }
      if (seen.has(key)) {
        issues.push(issue('DUPLICATE_ENV_KEY', 'warning', `Duplicate environment key '${key}'`, `${basePath}[${i}]`));
      }
      seen.add(key);
    });
    return;
  }

  if (isPlainObject(env)) {
    for (const key of Object.keys(env)) {
      if (!ENV_KEY_RE.test(key)) {
        issues.push(
          issue('INVALID_ENV_FORM', 'error', `Invalid environment variable name '${key}'`, `${basePath}.${key}`),
        );
      }
    }
    return;
  }

  issues.push(issue('INVALID_ENV_FORM', 'error', 'environment must be a list or a mapping', basePath));
}

/**
 * The single host mount root every app's persistent storage must live under.
 * Hola resolves this token to one stable per-install directory at deploy time,
 * so all of an app's data lands in one backup-friendly folder. Apps mount
 * sub-dirs of it (e.g. `${HOLA_APP_DATA}/data:/data`).
 *
 * A bind source must be the token exactly, or the token followed by `/` and a
 * path that stays inside it — see {@link appDataContainment}. The token is a
 * containment boundary, not a prefix.
 */
export const APP_DATA_TOKEN = '${HOLA_APP_DATA}';

/**
 * Install-specific values the server resolves into an app's compose at deploy
 * time, so the catalog stays free of hardcoded per-install values:
 *   ${HOLA_APP_HOST}     the app's public host (`<app>.<base-domain>`)
 *   ${HOLA_BASE_DOMAIN}  the install's base domain
 * Apps reference these (e.g. `DOMAIN: https://${HOLA_APP_HOST}`); each app still
 * names its own env key, only the value is a token.
 */
export const APP_HOST_TOKEN = '${HOLA_APP_HOST}';
export const BASE_DOMAIN_TOKEN = '${HOLA_BASE_DOMAIN}';

/**
 * The email of the dashboard user who installed the app, resolved at deploy time
 * so an app can seed its own admin account with the operator's identity (e.g.
 * `ADMIN_EMAIL: "${HOLA_USER_EMAIL}"`). Only populated when the dashboard user
 * authenticated via OIDC (SSO) — admin-key and CLI installs have no user email,
 * so it resolves to an empty string. Apps that need a value regardless MUST carry
 * a compose fallback (e.g. `"${ADMIN_EMAIL:-admin@example.com}"`).
 */
export const USER_EMAIL_TOKEN = '${HOLA_USER_EMAIL}';

/**
 * The installing user's identity-provider username — the same name forward-auth
 * presents to the app as `X-authentik-username` — so an app that trusts that
 * header can seed an admin account the installer will actually be logged in as.
 * Admin-key and CLI installs resolve it (like `${HOLA_USER_EMAIL}`) to the host's
 * named admin (`HOLA_ADMIN_EMAIL`) once provisioning has found that user in the
 * identity provider, and to an empty string otherwise. Apps MUST treat empty as
 * "no admin to seed" — use the `${HOLA_USER_USERNAME:-}` form, which an older
 * server that doesn't know the token also resolves to empty.
 */
export const USER_USERNAME_TOKEN = '${HOLA_USER_USERNAME}';

/** Every `${HOLA_*}` token the server knows how to resolve. */
export const KNOWN_PLATFORM_TOKENS: readonly string[] = [
  APP_DATA_TOKEN,
  APP_HOST_TOKEN,
  BASE_DOMAIN_TOKEN,
  USER_EMAIL_TOKEN,
  USER_USERNAME_TOKEN,
];

/**
 * Prefix of the per-profile switches Compose itself resolves (#702): for every
 * profile the manifest declares, `HOLA_PROFILE_<KEY>` is `"true"`/`"false"` in
 * the environment of every compose call, so a bundle writes
 * `${HOLA_PROFILE_OLLAMA:-false}`. Not in {@link KNOWN_PLATFORM_TOKENS}: the
 * server never substitutes these into the text, and the set depends on the
 * manifest, not on the platform.
 */
export const PROFILE_TOKEN_PREFIX = 'HOLA_PROFILE_';

/**
 * Warn on `${HOLA_*}` tokens the server won't resolve — almost always a typo
 * (e.g. `${HOLA_APP_HSOT}`) that would otherwise silently deploy as an empty
 * string. Reserved prefix: only the platform mints `HOLA_*` tokens.
 */
function validatePlatformTokens(yamlText: string, issues: ValidationIssue[]): void {
  const seen = new Set<string>();
  for (const match of yamlText.matchAll(/\$\{(HOLA_[A-Z0-9_]+)\}/g)) {
    const token = `\${${match[1]}}`;
    if (match[1].startsWith(PROFILE_TOKEN_PREFIX)) continue;
    if (seen.has(token) || KNOWN_PLATFORM_TOKENS.includes(token)) continue;
    seen.add(token);
    issues.push(
      issue(
        'UNKNOWN_PLATFORM_TOKEN',
        'warning',
        `Unknown platform token '${token}'; the server won't resolve it (known: ${KNOWN_PLATFORM_TOKENS.join(', ')})`,
      ),
    );
  }
}

/**
 * Where a bind source sits relative to the app data root:
 *  - `contained` — the root itself, or a path that stays inside it;
 *  - `outside`   — not rooted at the token at all (an absolute host path, a
 *                  relative path, or a string that merely *starts with* the
 *                  token but continues without a separator, e.g.
 *                  `${HOLA_APP_DATA}-sneaky` → a sibling directory);
 *  - `escapes`   — rooted at the token but walking back out of it with `..`
 *                  (`${HOLA_APP_DATA}/../.hola`, `${HOLA_APP_DATA}/../../../etc`);
 *  - `interpolated` — rooted at the token but continuing with a Compose
 *                  variable reference, so what it resolves to is not decidable
 *                  here (`${HOLA_APP_DATA}/${ESCAPE}`).
 */
type AppDataContainment =
  { kind: 'contained' } | { kind: 'outside' } | { kind: 'escapes'; position: number } | { kind: 'interpolated' };

/**
 * The Compose variable reference in a bind source, or undefined when there is
 * none (F02a).
 *
 * Containment is proved by walking literal `/`-separated segments, which is
 * only a proof when every segment IS literal. `${HOLA_APP_DATA}/${ESCAPE}:/data`
 * walks as a single depth-1 segment and passes — and then the server substitutes
 * the app data root and hands the rest to Compose, which interpolates `${ESCAPE}`
 * from `deployments/<id>/runtime/.env`. That file legitimately carries the app's
 * OWN environment (operator-supplied values, manifest defaults), so
 * `ESCAPE=../../../../var/run` is an app-controlled bind source pointing at the
 * Docker socket's directory. F01's allowlisted Compose environment does not
 * close this: it stops `${HOLA_*}` from resolving to a platform credential, but
 * the app's own env still reaches Compose by design, through that `.env`.
 *
 * So the rule is: after the leading `${HOLA_APP_DATA}` token — the platform's
 * own substitution, performed by the server before Compose ever sees the file —
 * a bind source must be literal. `$` is checked rather than `${`: Compose also
 * honours the unbraced `$VAR` form. `$$` (an escaped literal `$`) is refused
 * too; no catalog app needs a dollar sign in a directory name, and accepting it
 * would mean re-implementing Compose's escaping rules to stay safe.
 *
 * Only the SOURCE is constrained. Interpolation in the container-side target,
 * in the mode, and everywhere else in the document stays untouched: the target
 * is a path inside the container, with no host reach to contain.
 */
function sourceInterpolation(source: string): string | undefined {
  const suffix = source.startsWith(APP_DATA_TOKEN) ? source.slice(APP_DATA_TOKEN.length) : source;
  const at = suffix.indexOf('$');
  if (at === -1) return undefined;
  // Report the reference itself where it is recognisable, else the bare `$`.
  const braced = suffix.slice(at).match(/^\$\{[^}]*\}/)?.[0];
  const unbraced = suffix.slice(at).match(/^\$[A-Za-z_][A-Za-z0-9_]*/)?.[0];
  return braced ?? unbraced ?? '$';
}

/**
 * Prove a bind source is really *inside* the app data root (#482).
 *
 * A `startsWith(APP_DATA_TOKEN)` test is a string comparison, not a containment
 * proof: the server materialises the token by textual substitution
 * (`content.replaceAll(APP_DATA_TOKEN, appRoot)`), so `${HOLA_APP_DATA}/../..`
 * reaches any host path the daemon can bind — including `/var/run`, which holds
 * the Docker socket the `${HOLA_APP_DATA}` rule exists to keep out of app
 * compose. So: accept the token exactly or followed by `/`, then walk the
 * remainder and require the depth never to fall below the root.
 *
 * Normalisation is deliberately **lexical** — `.` and empty segments dropped,
 * `..` popping one level — and uses no `node:path`/`node:fs`: `@hola/shared` is
 * bundled into the browser build (`packages/web`), so it must stay
 * dependency-free. Lexical is also the *right* semantics here: the source is a
 * token plus a catalog-authored suffix, evaluated before any of it exists on
 * disk, so there is nothing to `realpath`. Symlinks planted inside a data root
 * are a separate (post-deploy) concern, handled for manifest-declared write
 * targets by `resolveContainedDir` in the server.
 */
function appDataContainment(source: string): AppDataContainment {
  if (source === APP_DATA_TOKEN) return { kind: 'contained' };
  if (!source.startsWith(`${APP_DATA_TOKEN}/`)) return { kind: 'outside' };
  // Containment is proved against literal path segments, so the suffix has to
  // BE literal (F02a) — see `sourceInterpolation`.
  if (sourceInterpolation(source) !== undefined) return { kind: 'interpolated' };

  let depth = 0;
  const segments = source.slice(APP_DATA_TOKEN.length + 1).split('/');
  for (let i = 0; i < segments.length; i++) {
    const segment = segments[i];
    if (segment === '' || segment === '.') continue; // `a//b`, `a/./b` — no movement
    if (segment !== '..') {
      depth++;
      continue;
    }
    if (depth === 0) return { kind: 'escapes', position: i + 1 };
    depth--;
  }
  return { kind: 'contained' };
}

/**
 * What one `volumes:` entry mounts from the host side: a named volume, a bind
 * source, or nothing to anchor (`tmpfs`, or an entry with no readable source).
 * Shared by the per-entry containment rules and the cross-service nesting rule,
 * so both read an entry the same way.
 */
type VolumeSource = { kind: 'named'; source: string } | { kind: 'bind'; source: string } | { kind: 'none' };

function volumeSource(entry: unknown): VolumeSource {
  if (typeof entry === 'string') {
    const source = entry.split(':')[0];
    // A named volume has no path separators and is not relative/absolute/interpolated.
    // An empty source is not a name: it is judged (and refused) as a bind source.
    const isNamed =
      !!source &&
      !source.includes('/') &&
      !source.startsWith('.') &&
      !source.startsWith('~') &&
      !source.startsWith('$');
    return isNamed ? { kind: 'named', source } : { kind: 'bind', source };
  }
  if (isPlainObject(entry)) {
    const type = entry.type;
    if (type === 'tmpfs') return { kind: 'none' }; // ephemeral; no host storage to anchor
    if (typeof entry.source !== 'string') return { kind: 'none' };
    const source = entry.source;
    return type === 'volume' && !!source ? { kind: 'named', source } : { kind: 'bind', source };
  }
  return { kind: 'none' };
}

function validateVolumes(vols: unknown, basePath: string, _defined: Set<string>, issues: ValidationIssue[]): void {
  if (!Array.isArray(vols)) return;
  vols.forEach((entry, i) => {
    const path = `${basePath}[${i}]`;
    const mounted = volumeSource(entry);
    if (mounted.kind === 'none') return;
    const { source } = mounted;
    const isNamed = mounted.kind === 'named';

    // Contract: persistent storage is bind-mounted under a single per-app root.
    if (isNamed) {
      issues.push(
        issue(
          'NAMED_VOLUME_NOT_ALLOWED',
          'error',
          `Named volume '${source}' is not allowed; mount persistent storage under '${APP_DATA_TOKEN}' instead (e.g. '${APP_DATA_TOKEN}/data:/data')`,
          path,
        ),
      );
      return;
    }
    if (source !== undefined) {
      const containment = appDataContainment(source);
      if (containment.kind === 'outside') {
        issues.push(
          issue(
            'VOLUME_NOT_UNDER_APP_DATA',
            'error',
            `Bind source '${source}' must be under '${APP_DATA_TOKEN}' so all of an app's data lives in one root`,
            path,
          ),
        );
      } else if (containment.kind === 'escapes') {
        issues.push(
          issue(
            'VOLUME_ESCAPES_APP_DATA',
            'error',
            `Bind source '${source}' traverses out of '${APP_DATA_TOKEN}': the '..' segment at position ${containment.position} walks above the app data root. A bind source may not traverse out of the app data root — mount a sub-directory of '${APP_DATA_TOKEN}' instead`,
            path,
          ),
        );
      } else if (containment.kind === 'interpolated') {
        issues.push(
          issue(
            'VOLUME_SOURCE_INTERPOLATED',
            'error',
            `Bind source '${source}' interpolates '${sourceInterpolation(source)}'. Containment under '${APP_DATA_TOKEN}' is proved against literal path segments, and a variable's value comes from the app's own environment at deploy time — '../..' in it would relocate the mount outside the app data root. Write the sub-directory literally (e.g. '${APP_DATA_TOKEN}/data:/data'); interpolation in the container-side path is still fine`,
            path,
          ),
        );
      }
    }
  });
}

/**
 * A bind source as a root plus normalised path segments, for comparing two
 * sources by containment. `${HOLA_APP_DATA}`-rooted sources are keyed to the
 * app data root; `./`-relative sources to the Compose project directory they
 * resolve against; absolute sources to `/`. Each root is its own
 * namespace: the server substitutes the app data root textually and the project
 * directory is elsewhere, so nothing lexical relates a `./x` to a
 * `${HOLA_APP_DATA}/x`. Normalisation is the same lexical walk
 * {@link appDataContainment} uses (`.` and empty segments dropped, `..` popping
 * one level).
 *
 * Undefined for a source no lexical comparison can place: one that escapes its
 * root with `..` (a leading `../` included), interpolates a variable, or names
 * none of the three roots (`~/…`, a bare relative path, an empty source). Each
 * of those is already refused by {@link validateVolumes}, so leaving it out
 * here adds no second report of the same mistake.
 */
function bindSourceKey(source: string): { root: string; segments: string[] } | undefined {
  let root: string;
  let rest: string;
  if (source === APP_DATA_TOKEN || source.startsWith(`${APP_DATA_TOKEN}/`)) {
    root = APP_DATA_TOKEN;
    rest = source.slice(APP_DATA_TOKEN.length);
  } else if (source.startsWith('/')) {
    root = '/';
    rest = source;
  } else if (source === '.' || source.startsWith('./')) {
    root = '.';
    rest = source;
  } else {
    return undefined;
  }
  if (sourceInterpolation(rest) !== undefined) return undefined;

  const segments: string[] = [];
  for (const segment of rest.split('/')) {
    if (segment === '' || segment === '.') continue;
    if (segment === '..') {
      if (segments.length === 0) return undefined;
      segments.pop();
      continue;
    }
    segments.push(segment);
  }
  return { root, segments };
}

/**
 * Refuse an app in which one bind source is inside another (#901 follow-up), in
 * the same service or across services.
 *
 * The server checks every bind source on disk before each start it drives, but
 * Docker also restarts containers on its own (restart policy, daemon restart,
 * host reboot) and re-resolves each source then, with no check in between. When
 * one mount's source holds another's, the container with the outer mount can
 * write the directory entries that make up the inner source's path, so it can
 * change what the inner mount binds before such a restart. Keeping every bind
 * source a sibling of the others, never a parent, removes that: no container
 * of the app can write any component of another mount's source path.
 *
 * Two mounts of the SAME source are allowed, deliberately. Neither mount can
 * reach the other's source path any more than its own: the path is the mount
 * point in both containers, and replacing it needs write access to its parent,
 * which neither has. What the two share is the directory's contents, which is
 * the point of mounting it twice (a sidecar that renders an app's config file
 * into the app's own config directory), and the same as one service mounting
 * it. Comparison is by path segments after normalisation, so `data/a` and
 * `data/ab` are siblings, not nested, and `${HOLA_APP_DATA}/config/` and
 * `${HOLA_APP_DATA}/./config` are the same source.
 *
 * Named volumes and `tmpfs` entries have no bind source in the document, and
 * the mounts the platform injects after validation are not part of it either.
 */
function validateNestedBindSources(services: Record<string, unknown>, issues: ValidationIssue[]): void {
  const mounts: { source: string; path: string; root: string; segments: string[] }[] = [];
  for (const [name, svc] of Object.entries(services)) {
    if (!isPlainObject(svc) || !Array.isArray(svc.volumes)) continue;
    svc.volumes.forEach((entry, i) => {
      const mounted = volumeSource(entry);
      if (mounted.kind !== 'bind') return;
      const key = bindSourceKey(mounted.source);
      if (key) mounts.push({ source: mounted.source, path: `services.${name}.volumes[${i}]`, ...key });
    });
  }

  for (const inner of mounts) {
    for (const outer of mounts) {
      if (outer === inner || outer.root !== inner.root) continue;
      if (outer.segments.length >= inner.segments.length) continue; // equal or not an ancestor
      if (!outer.segments.every((segment, i) => inner.segments[i] === segment)) continue;
      issues.push(
        issue(
          'NESTED_BIND_SOURCE',
          'error',
          `Bind source '${inner.source}' (${inner.path}) is inside bind source '${outer.source}' (${outer.path}). A bind source may not contain another one, in the same service or across services: mount sibling sub-directories of '${APP_DATA_TOKEN}' instead (e.g. '${APP_DATA_TOKEN}/config' and '${APP_DATA_TOKEN}/data', not '${APP_DATA_TOKEN}' and '${APP_DATA_TOKEN}/config')`,
          inner.path,
        ),
      );
    }
  }
}

/**
 * Every DNS name a service declares: its key, `container_name`, `hostname`
 * and `networks.<net>.aliases`. Docker answers each on every network that
 * carries it, including an app network a platform container is attached to
 * (Traefik, the contract gateway, the identity services), and resolves a name
 * from the first such network in lexical order, where `app-*` sorts before the
 * platform's own (#622). So none of them may be a platform name, a dotted
 * name or a routing name (see {@link appDnsNameProblem}). The install-time
 * check (hola-network-names.ts) compares the rest against the apps already
 * installed.
 *
 * `hostname` is registered as a DNS name too (measured on Docker 29), so it
 * may only restate the service key. `domainname` is refused outright: no
 * catalog app sets it, and it extends the container's own name.
 */
function validateDnsNames(svc: RawService, serviceName: string, issues: ValidationIssue[]): void {
  const check = (value: unknown, path: string, what: string): void => {
    if (typeof value !== 'string' && typeof value !== 'number') return;
    const name = String(value);
    switch (appDnsNameProblem(name)) {
      case 'reserved':
        issues.push(
          issue('RESERVED_SERVICE_NAME', 'error', `${what} '${name}' is reserved for a platform component`, path),
        );
        return;
      case 'qualified':
        issues.push(
          issue(
            'DNS_NAME_NOT_ALLOWED',
            'error',
            `${what} '${name}' contains a dot. App DNS names must be single labels: a dotted name can collide with a network-qualified or external name another container resolves.`,
            path,
          ),
        );
        return;
      case 'invalid':
        issues.push(
          issue(
            'DNS_NAME_NOT_ALLOWED',
            'error',
            `${what} '${name}' is not a plain DNS name. App DNS names may contain only ASCII letters, digits, '-' and '_', and are written literally: Compose resolves a '\${...}' reference after validation.`,
            path,
          ),
        );
        return;
      case 'routing':
        issues.push(
          issue(
            'DNS_NAME_NOT_ALLOWED',
            'error',
            `${what} '${name}' has the shape of a Hola deployment id ('<name>-<8 hex digits>'), which is reserved for routing names. Rename it.`,
            path,
          ),
        );
        return;
      default:
        return;
    }
  };
  const base = `services.${serviceName}`;
  check(serviceName, base, 'Service name');
  check(svc.container_name, `${base}.container_name`, 'container_name');
  if (svc.hostname !== undefined && svc.hostname !== null) {
    const hostname = String(svc.hostname);
    if (
      normalizeDnsName(hostname) !== normalizeDnsName(serviceName) ||
      hostname.includes('.') ||
      !isPlainDnsName(hostname)
    ) {
      issues.push(
        issue(
          'HOSTNAME_NOT_ALLOWED',
          'error',
          `Service '${serviceName}' sets hostname '${hostname}'. Docker registers a hostname as a DNS name on every network the container joins, so it may only equal the service name; remove it.`,
          `${base}.hostname`,
        ),
      );
    }
  }
  if (svc.domainname !== undefined && svc.domainname !== null && String(svc.domainname).trim() !== '') {
    issues.push(
      issue(
        'DOMAINNAME_NOT_ALLOWED',
        'error',
        `Service '${serviceName}' sets domainname '${String(svc.domainname)}'. A container's DNS names are assigned by the platform; remove it.`,
        `${base}.domainname`,
      ),
    );
  }
  if (isPlainObject(svc.networks)) {
    for (const [net, cfg] of Object.entries(svc.networks)) {
      const aliases = isPlainObject(cfg) ? cfg.aliases : undefined;
      if (Array.isArray(aliases)) aliases.forEach((a, i) => check(a, `${base}.networks.${net}.aliases[${i}]`, 'Alias'));
    }
  }
}

function validateNetworks(nets: unknown, basePath: string, defined: Set<string>, issues: ValidationIssue[]): void {
  if (nets === undefined || nets === null) return;
  const refs: string[] = Array.isArray(nets)
    ? nets.filter((n): n is string => typeof n === 'string')
    : isPlainObject(nets)
      ? Object.keys(nets)
      : [];
  refs.forEach((name) => {
    if (name === 'default') return; // implicit network
    if (!defined.has(name)) {
      issues.push(
        issue('UNDEFINED_NETWORK', 'error', `Network '${name}' is not defined under top-level 'networks'`, basePath),
      );
    }
  });
}

function validateSecrets(secs: unknown, basePath: string, defined: Set<string>, issues: ValidationIssue[]): void {
  if (!Array.isArray(secs)) return;
  secs.forEach((entry, i) => {
    const name =
      typeof entry === 'string'
        ? entry
        : isPlainObject(entry) && typeof entry.source === 'string'
          ? entry.source
          : undefined;
    if (name && !defined.has(name)) {
      issues.push(
        issue(
          'UNDEFINED_SECRET',
          'error',
          `Secret '${name}' is not defined under top-level 'secrets'`,
          `${basePath}[${i}]`,
        ),
      );
    }
  });
}

/**
 * Extract the tag from an image reference, ignoring the registry-port colon
 * (`registry:5000/img`) and any `@sha256:` digest. Returns undefined when no
 * tag is present (an implicit `:latest`).
 */
function imageTag(ref: string): string | undefined {
  const withoutDigest = ref.split('@', 1)[0];
  const lastSegment = withoutDigest.slice(withoutDigest.lastIndexOf('/') + 1);
  const colon = lastSegment.indexOf(':');
  return colon === -1 ? undefined : lastSegment.slice(colon + 1);
}

function validateImage(svc: RawService, name: string, issues: ValidationIssue[]): void {
  const hasImage = typeof svc.image === 'string' && svc.image.trim().length > 0;
  const hasBuild = svc.build !== undefined && svc.build !== null;

  // An app runs only images pulled from a registry. `build` would have Compose
  // build an image on the host from a context the platform never validated, so
  // it is refused in every form (a context string or a build object), alone or
  // alongside `image`. The platform's own Compose files are not app documents
  // and never pass through this validator.
  if (hasBuild) {
    issues.push(
      issue(
        'BUILD_NOT_ALLOWED',
        'error',
        `Service '${name}' sets 'build'. App services must use a published image; 'build' is not supported. Build and push the image to a registry, then reference it with 'image'.`,
        `services.${name}.build`,
      ),
    );
  }
  if (!hasImage) {
    issues.push(
      issue(
        'MISSING_IMAGE_OR_BUILD',
        'error',
        `Service '${name}' must define 'image' (a published image reference)`,
        `services.${name}`,
      ),
    );
  }

  if (hasImage) {
    const ref = (svc.image as string).trim();
    if (!IMAGE_REF_RE.test(ref)) {
      issues.push(issue('INVALID_IMAGE_REF', 'error', `Invalid image reference '${ref}'`, `services.${name}.image`));
    } else if (!ref.includes('@')) {
      // Not digest-pinned — require a specific, immutable tag.
      const tag = imageTag(ref);
      if (tag === undefined) {
        issues.push(
          issue(
            'IMAGE_MISSING_TAG',
            'error',
            `Image '${ref}' has no tag (implicitly ':latest', which is mutable); pin a specific version or an '@sha256:' digest`,
            `services.${name}.image`,
          ),
        );
      } else if (MUTABLE_IMAGE_TAGS.has(tag.toLowerCase())) {
        issues.push(
          issue(
            'IMAGE_MUTABLE_TAG',
            'error',
            `Image '${ref}' uses mutable tag '${tag}'; pin a specific version or an '@sha256:' digest`,
            `services.${name}.image`,
          ),
        );
      }
    }
  }
}

function validateNetworkMode(svc: RawService, name: string, issues: ValidationIssue[]): void {
  if (typeof svc.network_mode !== 'string') return;
  const mode = svc.network_mode.trim().toLowerCase();
  // `network_mode: host` shares the host network namespace and publishes every
  // listening port on the host — the same exposure `ports:` is forbidden for.
  if (mode === 'host') {
    issues.push(
      issue(
        'HOST_NETWORK_MODE_NOT_ALLOWED',
        'error',
        `Service '${name}' uses 'network_mode: host', which publishes all of its ports on the host; ingress is handled by Traefik. Remove it and use 'expose' for container-internal ports.`,
        `services.${name}.network_mode`,
      ),
    );
    return;
  }
  // `container:<id>` joins the network namespace of ANY container on the host —
  // including another app's, or the platform's own — reaching services that are
  // only bound to localhost inside it. The `service:<name>` form is confined to
  // this app's own compose project and stays allowed, as does `none`.
  if (mode.startsWith('container:')) {
    issues.push(
      issue(
        'FOREIGN_NETWORK_MODE_NOT_ALLOWED',
        'error',
        `Service '${name}' uses '${svc.network_mode}', joining the network namespace of a container outside this app. Use 'service:<name>' for a sibling service in this compose, or a shared network.`,
        `services.${name}.network_mode`,
      ),
    );
    return;
  }
  if (mode === 'none' || mode.startsWith('service:')) return;
  // Everything else is refused (spec 012): Compose hands any other value to the
  // engine as the container's network, so `network_mode: hola` joins the
  // platform's shared network, `hola-identity` the identity database's internal
  // network and `app-<id>` another app's — with no `networks:` entry for the
  // checks above to see. `bridge` (and `default`, its synonym) is Docker's
  // shared `docker0` network, outside this app's isolated networks.
  issues.push(
    issue(
      'NETWORK_MODE_NOT_ALLOWED',
      'error',
      `Service '${name}' uses 'network_mode: ${svc.network_mode}', which puts it on a network this app does not own (Docker's shared bridge, the platform's network, or another app's). Remove it; services join the app's own network by default, and 'service:<name>' shares a sibling's.`,
      `services.${name}.network_mode`,
    ),
  );
}

/**
 * Network definitions that would put an app on a network it does not own
 * (spec 012, ADR 0008). Each app runs on its own `app-<id>` networks and a
 * shared bridge has no intra-network policy, so membership IS reachability:
 *
 * - `external: true` joins a network created outside the app — another app's,
 *   the platform's, or one an attacker pre-created.
 * - `name:` fixes the Docker name, so two apps (or an app and the platform)
 *   naming the same network share it; it also defeats the per-app renaming.
 */
function validateNetworkDefinitions(block: unknown, issues: ValidationIssue[]): void {
  if (!isPlainObject(block)) return;
  for (const [key, def] of Object.entries(block)) {
    if (!isPlainObject(def)) continue;
    if (def.external !== undefined && def.external !== null && def.external !== false) {
      issues.push(
        issue(
          'NETWORK_EXTERNAL_NOT_ALLOWED',
          'error',
          `Network '${key}' is external, which joins this app to a network it does not own (another app's, or the platform's). Apps run on their own isolated networks; declare the network without 'external'.`,
          `networks.${key}.external`,
        ),
      );
    }
    if (typeof def.name === 'string' && def.name.trim().length > 0) {
      issues.push(
        issue(
          'NETWORK_NAME_NOT_ALLOWED',
          'error',
          `Network '${key}' sets a fixed Docker name '${def.name}', which another app or the platform could share. Hola names each app's networks itself; remove 'name'.`,
          `networks.${key}.name`,
        ),
      );
    }
  }
}

/**
 * The keys a top-level network definition may use (#887), each judged: `driver`
 * and `driver_opts` below, `external` and `name` by
 * {@link validateNetworkDefinitions}. `internal` only narrows (no egress) and
 * `labels` only describes. Everything else (`ipam`, `attachable`,
 * `enable_ipv4`, `enable_ipv6`, and keys Compose adds later) is refused.
 */
export const ALLOWED_NETWORK_KEYS: ReadonlySet<string> = new Set([
  'driver',
  'driver_opts',
  'internal',
  'labels',
  'external',
  'name',
]);

/** The only network driver an app may use; an absent `driver` is the same. */
const ALLOWED_NETWORK_DRIVER = 'bridge';

/**
 * Bridge driver options that only narrow the network or size its packets.
 * The others choose host interface names, host bindings or routing modes,
 * which reach past the app's own network.
 */
export const ALLOWED_BRIDGE_DRIVER_OPTS: ReadonlySet<string> = new Set([
  'com.docker.network.bridge.enable_icc',
  'com.docker.network.bridge.enable_ip_masquerade',
  'com.docker.network.driver.mtu',
]);

/**
 * Network definition keys, driver and driver options (#887). A `macvlan` or
 * `ipvlan` network puts the app directly on the host's LAN, and an `overlay`
 * or plugin driver on infrastructure outside this host's per-app bridges; so
 * only a bridge network, with only harmless options, is accepted.
 */
function validateNetworkDefinitionKeys(block: unknown, issues: ValidationIssue[]): void {
  if (!isPlainObject(block)) return;
  for (const [key, def] of Object.entries(block)) {
    if (!isPlainObject(def)) continue;
    const base = `networks.${key}`;
    for (const field of Object.keys(def)) {
      if (ALLOWED_NETWORK_KEYS.has(field) || isExtensionKey(field)) continue;
      issues.push(
        issue(
          'UNKNOWN_NETWORK_KEY',
          'error',
          `Network '${key}' sets '${field}', which is not a network key Hola supports for apps. Remove it (supported keys: ${[...ALLOWED_NETWORK_KEYS].join(', ')}).`,
          `${base}.${field}`,
        ),
      );
    }

    const driverOk = def.driver === undefined || def.driver === null || def.driver === ALLOWED_NETWORK_DRIVER;
    if (!driverOk) {
      issues.push(
        issue(
          'NETWORK_DRIVER_NOT_ALLOWED',
          'error',
          `Network '${key}' uses driver '${String(def.driver)}'. Apps run on bridge networks the platform isolates per app; remove 'driver' or set it to '${ALLOWED_NETWORK_DRIVER}'.`,
          `${base}.driver`,
        ),
      );
    }

    const opts = def.driver_opts;
    if (opts === undefined || opts === null) continue;
    if (!driverOk) {
      issues.push(
        issue(
          'NETWORK_DRIVER_OPT_NOT_ALLOWED',
          'error',
          `Network '${key}' sets 'driver_opts' for a driver other than '${ALLOWED_NETWORK_DRIVER}'; remove them.`,
          `${base}.driver_opts`,
        ),
      );
      continue;
    }
    if (!isPlainObject(opts)) {
      issues.push(
        issue(
          'NETWORK_DRIVER_OPT_NOT_ALLOWED',
          'error',
          `Network '${key}': 'driver_opts' must be a mapping`,
          `${base}.driver_opts`,
        ),
      );
      continue;
    }
    for (const [opt, value] of Object.entries(opts)) {
      const scalar = typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean';
      if (ALLOWED_BRIDGE_DRIVER_OPTS.has(opt) && scalar) continue;
      issues.push(
        issue(
          'NETWORK_DRIVER_OPT_NOT_ALLOWED',
          'error',
          `Network '${key}' sets driver option '${opt}'. The only bridge options an app may set are: ${[...ALLOWED_BRIDGE_DRIVER_OPTS].join(', ')}, each with a plain value.`,
          `${base}.driver_opts.${opt}`,
        ),
      );
    }
  }
}

function validatePorts(svc: RawService, name: string, issues: ValidationIssue[]): void {
  // Any `ports:` entry publishes to the host, which is unsupported (Traefik-only ingress).
  if (!Array.isArray(svc.ports)) return;
  svc.ports.forEach((_entry, i) => {
    issues.push(
      issue(
        'HOST_PORT_NOT_ALLOWED',
        'error',
        `Host port publishing is not supported; ingress is handled by Traefik. Use 'expose' for container-internal ports.`,
        `services.${name}.ports[${i}]`,
      ),
    );
  });
}

/**
 * Service keys that hand a container authority beyond its own namespaces, its
 * own images and its own data root, with the reason each one is refused
 * recorded next to it.
 *
 * None of these is in {@link ALLOWED_SERVICE_KEYS}, so the allowlist already
 * refuses them (#887); this table only gives the refusal its reason and keeps
 * its code (`PRIVILEGED_KEY_NOT_ALLOWED`). A key listed here that carries no
 * value (`cap_add:` with nothing after it, `use_api_socket: false`) grants
 * nothing and is not reported.
 *
 * None of these is grantable in Hola today: no manifest declares them, no
 * contract provisions them, and the platform's own injections (the
 * `hola-docker-proxy` sidecar, the apps-data and restore-staging mounts) are
 * added to the compose AFTER validation, so a refusal here never touches them.
 *
 * `security_opt`, `network_mode` and `privileged` are allowlisted and judged
 * separately below — each has a narrow permitted form, or (for `privileged`) a
 * shipped catalog dependency that makes a flat refusal a regression.
 */
const PRIVILEGE_BEARING_KEYS: ReadonlyArray<{ key: string; why: string }> = [
  // Namespace sharing. `pid: host` makes every host process visible and
  // signalable (and /proc/1/root reachable); `ipc: host` shares host shared
  // memory; `uts: host` shares the host hostname namespace; `cgroup: host`
  // the host cgroup namespace. The `container:<id>` form of each reaches ANY
  // container on the host, including the platform's own. Every value is
  // refused, including the `service:<name>` form: nothing in the catalog
  // needs it, so allowing it would widen the rule for no one.
  { key: 'pid', why: 'shares a PID namespace outside the container' },
  { key: 'ipc', why: 'shares an IPC namespace outside the container' },
  { key: 'uts', why: 'shares the host UTS (hostname) namespace' },
  { key: 'cgroup', why: 'shares the host cgroup namespace' },
  // Direct device access. `devices` passes a host device node through (e.g.
  // `/dev/sda:/dev/sda` — the host disk); `device_cgroup_rules` grants the
  // same at the cgroup layer (`c 10:200 rwm`) without naming a path.
  { key: 'devices', why: 'passes a host device through to the container' },
  { key: 'device_cgroup_rules', why: 'grants raw host device access at the cgroup layer' },
  // Capability and identity widening. `cap_add` re-adds what Docker dropped
  // (CAP_SYS_ADMIN → mount; CAP_SYS_PTRACE → cross-container inspection);
  // `group_add` joins a host group by gid, which is how a container is
  // handed the `docker` group. `cap_drop` is a NARROWING and stays allowed.
  { key: 'cap_add', why: 'adds a Linux capability Docker drops by default' },
  { key: 'group_add', why: 'joins a supplementary host group by gid' },
  // Host file reads. `env_file` reads an arbitrary host path relative to the
  // compose project directory (`deployments/<id>/runtime/`), so
  // `../../<other-id>/runtime/.env` is another app's secrets and
  // `../../../../..` is anything the server can read. Hola's own env
  // injection is the sanctioned path (`materializeCompose`).
  { key: 'env_file', why: 'reads an arbitrary host file into the container environment' },
  // Definition smuggling. `extends` pulls a service body out of another file
  // — including one outside the bundle — so everything validated here can be
  // overridden by content this validator never saw.
  { key: 'extends', why: 'pulls a service definition out of an unvalidated file' },
  // Kernel/runtime surface. `userns_mode: host` opts out of user-namespace
  // remapping (a no-op on a daemon without remapping configured, but it
  // pre-authorises the escape on one that has it); `sysctls` writes kernel
  // tunables; `cgroup_parent` places the container in an operator-chosen
  // cgroup, escaping the platform's own resource accounting; `runtime`
  // selects a different OCI runtime altogether.
  { key: 'userns_mode', why: 'opts out of user-namespace remapping' },
  { key: 'sysctls', why: 'writes kernel tunables from the app compose' },
  { key: 'cgroup_parent', why: "places the container outside the platform's cgroup" },
  { key: 'runtime', why: 'selects a non-default OCI runtime' },
  // Mount smuggling. `volumes_from` copies another container's mounts
  // wholesale, so a bind source this validator proved contained can be
  // sidestepped by inheriting one that never was.
  { key: 'volumes_from', why: "inherits another container's mounts, bypassing bind-source containment" },
  // Docker API access. `use_api_socket: true` (Compose 2.35+) binds the host's
  // Docker socket into the container at create time, read-write. It is not a
  // `volumes:` entry, so neither bind-source rule sees it, and the socket is
  // control of the host.
  { key: 'use_api_socket', why: "binds the host's Docker API socket into the container" },
  // Unvalidated containers. `pre_start` (a newer Compose hook) runs an init
  // container from a full container specification of its own: an image,
  // mounts, `privileged`, every key this validator checks on a service.
  {
    key: 'pre_start',
    why: 'runs an init container from a container specification this validator does not check',
  },
];

/**
 * The service keys an app's Compose may use (#887). Anything else is an error
 * (`UNKNOWN_SERVICE_KEY`, or `PRIVILEGED_KEY_NOT_ALLOWED` with a reason for the
 * keys in {@link PRIVILEGE_BEARING_KEYS}), so a key Compose adds later is
 * refused until someone decides Hola supports it, rather than accepted because
 * nobody thought to deny it. Extension keys (`x-*`) are ignored by Compose and
 * stay allowed.
 *
 * Built from the keys the catalog bundles use (the `catalog-compose-keys`
 * fixture in the server's validation tests), the keys this validator already
 * judges, and a few Compose keys that only narrow or describe the container's
 * own process. An allowlisted key can still be refused by its own rule:
 * `ports`, `domainname`, a widening `security_opt`, a non-service
 * `network_mode`, an undeclared `privileged`.
 *
 * `build` is not listed and not refused here: {@link validateImage} decides it.
 */
export const ALLOWED_SERVICE_KEYS: ReadonlySet<string> = new Set([
  // What the container runs.
  'image',
  'command',
  'entrypoint',
  'working_dir',
  'user',
  'init',
  'tty',
  'stdin_open',
  'environment',
  'labels',
  'profiles',
  // Start order, health and stopping.
  'depends_on',
  'healthcheck',
  'restart',
  'stop_grace_period',
  'stop_signal',
  // Lifecycle hooks, whose entries are checked by `validateHooks`.
  'post_start',
  'pre_stop',
  // Storage and files: bind sources are checked by `validateVolumes`, and
  // file-backed definitions by `validateFileSources`.
  'volumes',
  'tmpfs',
  'read_only',
  'shm_size',
  'configs',
  'secrets',
  // Resource limits the platform defaults also set (app wins).
  'mem_limit',
  'cpus',
  // Networking and names, each with its own rule.
  'expose',
  'ports',
  'networks',
  'network_mode',
  'container_name',
  'hostname',
  'domainname',
  // Confinement: narrowing, or judged by `validatePrivileges`.
  'cap_drop',
  'security_opt',
  'privileged',
]);

/** Keys another rule owns the verdict on, skipped by the key allowlist. */
const SERVICE_KEYS_JUDGED_ELSEWHERE: ReadonlySet<string> = new Set(['build']);

const isExtensionKey = (key: string): boolean => key.startsWith('x-');

/** Refuse every service key outside {@link ALLOWED_SERVICE_KEYS} (#887). */
function validateServiceKeys(svc: RawService, name: string, issues: ValidationIssue[]): void {
  for (const key of Object.keys(svc)) {
    if (ALLOWED_SERVICE_KEYS.has(key) || SERVICE_KEYS_JUDGED_ELSEWHERE.has(key) || isExtensionKey(key)) continue;
    const reasoned = PRIVILEGE_BEARING_KEYS.find((k) => k.key === key);
    if (reasoned) {
      if (!carriesValue(svc[key])) continue;
      issues.push(
        issue(
          'PRIVILEGED_KEY_NOT_ALLOWED',
          'error',
          `Service '${name}' sets '${key}', which ${reasoned.why}. Apps run with the platform's default confinement; this key is not available.`,
          `services.${name}.${key}`,
        ),
      );
      continue;
    }
    issues.push(
      issue(
        'UNKNOWN_SERVICE_KEY',
        'error',
        `Service '${name}' sets '${key}', which is not a Compose key Hola supports for apps. Remove it (supported keys: ${[...ALLOWED_SERVICE_KEYS].join(', ')}).`,
        `services.${name}.${key}`,
      ),
    );
  }
}

/** The Compose lifecycle hooks an app may declare. */
const HOOK_KEYS = ['post_start', 'pre_stop'] as const;

/**
 * The keys a lifecycle hook entry may set (#887). A hook runs a command inside
 * the service's own container; `privileged` and `user` would run it with more
 * authority than the service itself has, so they are refused with their own
 * message, as is anything outside this list.
 */
export const ALLOWED_HOOK_KEYS: ReadonlySet<string> = new Set(['command', 'working_dir', 'environment']);

const HOOK_KEY_REASONS: Readonly<Record<string, string>> = {
  privileged: 'would run the hook with all capabilities and host devices, whatever the service itself is granted',
  user: "would run the hook as a different user from the service's own",
};

/** Check each `post_start` / `pre_stop` entry against {@link ALLOWED_HOOK_KEYS}. */
function validateHooks(svc: RawService, name: string, issues: ValidationIssue[]): void {
  for (const hook of HOOK_KEYS) {
    const entries = svc[hook];
    if (entries === undefined || entries === null) continue;
    const base = `services.${name}.${hook}`;
    if (!Array.isArray(entries)) {
      issues.push(issue('INVALID_HOOK', 'error', `Service '${name}': '${hook}' must be a list of hook entries`, base));
      continue;
    }
    entries.forEach((entry, i) => {
      const path = `${base}[${i}]`;
      if (!isPlainObject(entry)) {
        issues.push(issue('INVALID_HOOK', 'error', `Service '${name}': each '${hook}' entry must be a mapping`, path));
        return;
      }
      for (const key of Object.keys(entry)) {
        if (ALLOWED_HOOK_KEYS.has(key) || isExtensionKey(key)) continue;
        const why = HOOK_KEY_REASONS[key] ?? 'is not a hook key Hola supports';
        issues.push(
          issue(
            'HOOK_KEY_NOT_ALLOWED',
            'error',
            `Service '${name}' sets '${key}' in a '${hook}' hook, which ${why}. A hook may set only: ${[...ALLOWED_HOOK_KEYS].join(', ')}.`,
            `${path}.${key}`,
          ),
        );
      }
      validateEnvironment(entry.environment, `${path}.environment`, issues);
    });
  }
}

/** The one `security_opt` entry an app may state: the platform's own hardening. */
const ALLOWED_SECURITY_OPT = 'no-new-privileges:true';

/**
 * True when a guarded key actually carries a value. `cap_add:` with nothing
 * after it parses to `null` and grants nothing, and an empty list is the same;
 * refusing those would reject a comment-shaped no-op rather than a privilege.
 */
function carriesValue(value: unknown): boolean {
  if (value === undefined || value === null) return false;
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === 'string') return value.trim().length > 0;
  if (isPlainObject(value)) return Object.keys(value).length > 0;
  return value !== false;
}

/** Context a caller with the app's manifest supplies (spec 012). */
export interface ComposeValidationOptions {
  /**
   * The services the manifest declares under a `privileged` elevated
   * permission. When given, a `privileged: true` service NOT in this list is an
   * error (`PRIVILEGED_UNDECLARED`): privilege is a declared, consented grant,
   * never something a compose line can take. When omitted (a caller with no
   * manifest in hand, e.g. catalog CI over a bare compose), the pre-012
   * warning is all that is reported.
   */
  declaredPrivilegedServices?: readonly string[];
}

function validatePrivileges(
  svc: RawService,
  name: string,
  issues: ValidationIssue[],
  opts: ComposeValidationOptions = {},
): void {
  // The keys in `PRIVILEGE_BEARING_KEYS` are refused by `validateServiceKeys`.

  // `security_opt` is the one privilege key with a legitimate app-authored
  // form: an app may restate the platform's own `no-new-privileges:true`.
  // Everything else here WIDENS (`seccomp:unconfined`,
  // `apparmor:unconfined`, `systempaths=unconfined`, `label:disable`,
  // `no-new-privileges:false`), so the check is an allowlist of one rather
  // than a deny-list of the forms known today.
  //
  // A bare string instead of a list is checked too. Compose's own schema wants
  // a list and would reject it, but a rule that only looks at the shape it
  // expects is not a rule.
  if (carriesValue(svc.security_opt)) {
    const entries = Array.isArray(svc.security_opt) ? svc.security_opt : [svc.security_opt];
    const suffix = Array.isArray(svc.security_opt) ? (i: number) => `[${i}]` : () => '';
    entries.forEach((entry, i) => {
      if (typeof entry === 'string' && entry.trim() === ALLOWED_SECURITY_OPT) return;
      issues.push(
        issue(
          'SECURITY_OPT_NOT_ALLOWED',
          'error',
          `Service '${name}' sets security_opt '${String(entry)}'; the only permitted entry is '${ALLOWED_SECURITY_OPT}' (the platform applies it anyway). Loosening seccomp/AppArmor/system paths is not available.`,
          `services.${name}.security_opt${suffix(i)}`,
        ),
      );
    });
  }

  // `privileged: true` disables essentially all confinement. It is NOT an
  // error, deliberately: two shipped catalog apps (Gitea's Actions runner and
  // running-man's Docker-in-Docker sidecar) depend on it precisely because the
  // rules above forbid them the host socket, and refusing it here would
  // uninstallably break them. Warning so it is visible in catalog CI, in the
  // draft `/validate` report, and to the operator — and so the eventual
  // declared-and-consented grant has something to replace.
  if (svc.privileged !== undefined && svc.privileged !== null && svc.privileged !== false) {
    if (opts.declaredPrivilegedServices && !opts.declaredPrivilegedServices.includes(name)) {
      issues.push(
        issue(
          'PRIVILEGED_UNDECLARED',
          'error',
          `Service '${name}' runs privileged but the app's manifest does not declare it under a 'privileged' elevated permission. Declare it (with a reason) so the operator can consent, or remove 'privileged'.`,
          `services.${name}.privileged`,
        ),
      );
      return;
    }
    issues.push(
      issue(
        'PRIVILEGED_SERVICE',
        'warning',
        `Service '${name}' runs privileged, which disables container confinement (all capabilities, all host devices). Only apps that genuinely cannot work otherwise (e.g. Docker-in-Docker) should do this.`,
        `services.${name}.privileged`,
      ),
    );
  }
}

/**
 * A top-level `secrets`/`configs` definition whose source is a host file mounts
 * that file's content into the container.
 * `file: /data/apps/<other-app>/config/admin-api-key` is a cross-app secret
 * read with no bind mount to show for it, so the bind-source containment rules
 * never see it.
 *
 * Only `file:` is refused. `environment:` and inline `content:` carry no host
 * path, and `external: true` names an object the platform never creates — it
 * resolves to nothing rather than to host content, and has always been accepted
 * here, so refusing it now would be a rule about a different problem.
 */
function validateFileSources(block: unknown, kind: 'secrets' | 'configs', issues: ValidationIssue[]): void {
  if (!isPlainObject(block)) return;
  for (const [name, def] of Object.entries(block)) {
    if (!isPlainObject(def)) continue;
    if (typeof def.file === 'string' && def.file.trim().length > 0) {
      issues.push(
        issue(
          'FILE_SOURCE_NOT_ALLOWED',
          'error',
          `Top-level ${kind} '${name}' reads host file '${def.file}'. A file-backed ${kind.slice(0, -1)} mounts host content into the container outside the '${APP_DATA_TOKEN}' containment rules; use an 'environment:' source instead.`,
          `${kind}.${name}.file`,
        ),
      );
    }
  }
}

/**
 * Validate a parsed Compose object. Returns all issues found (errors + warnings).
 */
export function validateComposeObject(parsed: unknown, opts: ComposeValidationOptions = {}): ValidationIssue[] {
  const issues: ValidationIssue[] = [];

  if (!isPlainObject(parsed)) {
    issues.push(issue('INVALID_YAML', 'error', 'Compose document must be a mapping at the top level'));
    return issues;
  }

  const doc = parsed as RawCompose;

  // Unsupported top-level keys → advisory warnings, except `include`, which
  // Compose acts on: it merges services from another file, which this
  // validator never sees (the top-level counterpart of `extends`).
  for (const key of Object.keys(doc)) {
    if (key === 'include') {
      if (carriesValue(doc.include)) {
        issues.push(
          issue(
            'INCLUDE_NOT_ALLOWED',
            'error',
            "Top-level 'include' merges services from another Compose file, which is never validated. Declare every service in this file.",
            'include',
          ),
        );
      }
      continue;
    }
    if (!SUPPORTED_TOP_LEVEL_KEYS.has(key)) {
      issues.push(issue('UNSUPPORTED_KEY', 'warning', `Unsupported top-level key '${key}'`, key));
    }
  }

  if (!isPlainObject(doc.services) || Object.keys(doc.services).length === 0) {
    issues.push(
      issue('NO_SERVICES', 'error', "Compose document must define at least one service under 'services'", 'services'),
    );
    return issues;
  }

  const volumeNames = definedNames(doc.volumes);
  const networkNames = definedNames(doc.networks);
  const secretNames = definedNames(doc.secrets);

  // Host-file-backed secrets/configs are a container read of host content that
  // no bind-source rule sees — checked once, at the top level where they are
  // defined, rather than per reference.
  validateFileSources(doc.secrets, 'secrets', issues);
  validateFileSources(doc.configs, 'configs', issues);

  // Reserved platform network names (spec 010): declared only by the injection.
  for (const netName of networkNames) {
    if (RESERVED_NETWORK_NAMES.has(netName.toLowerCase())) {
      issues.push(
        issue(
          'RESERVED_NETWORK_NAME',
          'error',
          `Network name '${netName}' is reserved for a platform-injected component`,
          `networks.${netName}`,
        ),
      );
    }
  }

  validateNetworkDefinitions(doc.networks, issues);
  validateNetworkDefinitionKeys(doc.networks, issues);

  for (const [name, rawSvc] of Object.entries(doc.services)) {
    if (!SERVICE_NAME_RE.test(name)) {
      issues.push(issue('INVALID_SERVICE_NAME', 'error', `Invalid service name '${name}'`, `services.${name}`));
    }
    if (!isPlainObject(rawSvc)) {
      // The key is still a DNS name: check it even when the body is unusable.
      validateDnsNames({}, name, issues);
      issues.push(issue('INVALID_SERVICE', 'error', `Service '${name}' must be a mapping`, `services.${name}`));
      continue;
    }
    const svc = rawSvc as RawService;
    // The key, `container_name`, `hostname` and aliases (DNS is
    // case-insensitive, so `Traefik` answers as `traefik`). A reserved key
    // also covers the platform's own post-validation injections
    // (`hola-docker-proxy`, spec 004): an app service of that name would
    // collide with it or spoof its identity to a collector.
    validateDnsNames(svc, name, issues);
    validateImage(svc, name, issues);
    validatePorts(svc, name, issues);
    validateNetworkMode(svc, name, issues);
    validateServiceKeys(svc, name, issues);
    validateHooks(svc, name, issues);
    validatePrivileges(svc, name, issues, opts);
    validateEnvironment(svc.environment, `services.${name}.environment`, issues);
    validateVolumes(svc.volumes, `services.${name}.volumes`, volumeNames, issues);
    validateNetworks(svc.networks, `services.${name}.networks`, networkNames, issues);
    validateSecrets(svc.secrets, `services.${name}.secrets`, secretNames, issues);
  }

  // Across services: one bind source may not contain another.
  validateNestedBindSources(doc.services, issues);

  return issues;
}

/**
 * Parse and validate a Compose YAML document.
 *
 * @param yamlText raw Compose YAML
 * @returns all validation issues; a YAML parse failure yields a single
 *          `INVALID_YAML` error and no further checks are attempted.
 */
export function validateComposeDocument(yamlText: string, opts: ComposeValidationOptions = {}): ValidationIssue[] {
  let parsed: unknown;
  try {
    // Resolve YAML merge keys (`<<: *anchor`) so fields inherited via an anchor
    // are validated exactly as Docker Compose materializes them; otherwise a
    // host port (or any guarded field) hidden behind a merge would slip past.
    parsed = parseYAML(yamlText, { merge: true });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown parse error';
    return [issue('INVALID_YAML', 'error', `Invalid Compose YAML: ${message}`)];
  }
  if (parsed === null || parsed === undefined) {
    return [
      issue(
        'NO_SERVICES',
        'error',
        "Compose document is empty; define at least one service under 'services'",
        'services',
      ),
    ];
  }
  const issues = validateComposeObject(parsed, opts);
  validatePlatformTokens(yamlText, issues);
  return issues;
}
