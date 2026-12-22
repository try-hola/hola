import { readFileSync } from 'fs';
import { join } from 'path';
import { parse as parseYAML } from 'yaml';
import { getLogger } from '../../lib/logger';
import { ValidationError } from '../../middleware/error-mapping';
import type { DraftDefaults, AppEnvVar } from '@hola/shared';

export interface ComposeService {
  image?: string;
  ports?: Array<string | { target: number; published?: number; protocol?: string }>;
  volumes?: Array<string | { source: string; target: string; readonly?: boolean }>;
  environment?: Record<string, string> | Array<string>;
  [key: string]: unknown;
}

export interface ComposeFile {
  version?: string;
  services?: Record<string, ComposeService>;
  [key: string]: unknown;
}

export interface ParsedDefaults {
  ports: Array<{ host?: number; container: number; protocol: 'tcp' | 'udp' }>;
  volumes: Array<{ hostPath?: string; containerPath: string; readOnly?: boolean }>;
  environment: AppEnvVar[];
}

/**
 * Parse compose.yaml to extract default ports, volumes, and environment variables
 */
export function parseComposeDefaults(bundlePath: string): ParsedDefaults {
  let composeContent: string;
  try {
    composeContent = readFileSync(join(bundlePath, 'compose.yaml'), 'utf8');
  } catch (error) {
    getLogger()
      .child({ service: 'ComposeParser' })
      .warn('Failed to parse compose.yaml', {
        bundlePath,
        error: error instanceof Error ? error.message : String(error),
      });
    return { ports: [], volumes: [], environment: [] };
  }
  return parseComposeDefaultsFromText(composeContent, bundlePath);
}

/**
 * The same harvest as `parseComposeDefaults`, from compose TEXT rather than a
 * bundle directory. A release stores the compose it was installed from
 * (`FinalizedManifest.composeOverride`), so this is how the upgrade path learns
 * which `autoDetected` rows a release was seeded with (hola#781).
 * `bundlePath` only labels the log lines.
 */
export function parseComposeDefaultsFromText(composeContent: string, bundlePath = '<compose text>'): ParsedDefaults {
  const logger = getLogger().child({ service: 'ComposeParser' });

  const result: ParsedDefaults = {
    ports: [],
    volumes: [],
    environment: [],
  };

  try {
    const compose: ComposeFile = parseYAML(composeContent) as ComposeFile;

    if (!compose.services || typeof compose.services !== 'object') {
      logger.warn('No services found in compose.yaml', { bundlePath });
      return result;
    }

    // Aggregate defaults from all services
    for (const [serviceName, service] of Object.entries(compose.services)) {
      if (!service || typeof service !== 'object') continue;

      // Parse ports
      if (Array.isArray(service.ports)) {
        for (const port of service.ports) {
          try {
            if (typeof port === 'string') {
              // Parse "host:container" or "container" format
              const match = port.match(/^(?:(\d+):)?(\d+)(?:\/(tcp|udp))?$/);
              if (match) {
                const [, hostStr, containerStr, protocol] = match;
                result.ports.push({
                  host: hostStr ? parseInt(hostStr, 10) : undefined,
                  container: parseInt(containerStr, 10),
                  protocol: protocol === 'udp' ? 'udp' : 'tcp',
                });
              }
            } else if (typeof port === 'object' && port.target) {
              result.ports.push({
                host: port.published,
                container: port.target,
                protocol: port.protocol === 'udp' ? 'udp' : 'tcp',
              });
            }
          } catch (error) {
            logger.debug('Failed to parse port', {
              serviceName,
              port,
              error: error instanceof Error ? error.message : String(error),
            });
          }
        }
      }

      // Parse volumes
      if (Array.isArray(service.volumes)) {
        for (const volume of service.volumes) {
          try {
            if (typeof volume === 'string') {
              // Parse "host:container" or "host:container:ro" format
              const parts = volume.split(':');
              if (parts.length >= 2) {
                result.volumes.push({
                  hostPath: parts[0].startsWith('/') || parts[0].startsWith('./') ? parts[0] : `./${parts[0]}`,
                  containerPath: parts[1],
                  readOnly: parts[2] === 'ro',
                });
              }
            } else if (typeof volume === 'object' && volume.target) {
              result.volumes.push({
                hostPath: volume.source,
                containerPath: volume.target,
                readOnly: volume.readonly === true,
              });
            }
          } catch (error) {
            logger.debug('Failed to parse volume', {
              serviceName,
              volume,
              error: error instanceof Error ? error.message : String(error),
            });
          }
        }
      }

      // Parse environment variables
      if (service.environment) {
        try {
          if (Array.isArray(service.environment)) {
            // Array format: ["KEY=value", "KEY2=value2"]
            for (const envVar of service.environment) {
              if (typeof envVar === 'string') {
                const [key, ...valueParts] = envVar.split('=');
                if (key) {
                  const value = valueParts.join('=');
                  // `- KEY` with no `=` passes the project environment through, so it is not fixed.
                  const literal = valueParts.length > 0 && !hasComposeInterpolation(value);
                  result.environment.push({
                    key,
                    value: value || '',
                    isSecret: isLikelySecret(key),
                    description: generateEnvDescription(key),
                    autoDetected: true,
                    ...(literal ? { composeLiteral: true as const } : {}),
                  });
                }
              }
            }
          } else if (typeof service.environment === 'object') {
            // Object format: { KEY: "value", KEY2: "value2" }
            for (const [key, value] of Object.entries(service.environment)) {
              // `KEY:` with no value passes the project environment through, so it is not fixed.
              const literal = value !== null && value !== undefined && !hasComposeInterpolation(String(value));
              result.environment.push({
                key,
                value: String(value ?? ''),
                isSecret: isLikelySecret(key),
                description: generateEnvDescription(key),
                autoDetected: true,
                ...(literal ? { composeLiteral: true as const } : {}),
              });
            }
          }
        } catch (error) {
          logger.debug('Failed to parse environment', {
            serviceName,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
    }

    // Remove duplicates
    result.ports = removeDuplicatePorts(result.ports);
    result.volumes = removeDuplicateVolumes(result.volumes);
    result.environment = markComposeLiterals(result.environment, composeContent);
    result.environment = removeDuplicateEnvVars(result.environment);

    logger.debug('Parsed compose defaults', {
      bundlePath,
      ports: result.ports.length,
      volumes: result.volumes.length,
      environment: result.environment.length,
    });
  } catch (error) {
    logger.warn('Failed to parse compose.yaml', {
      bundlePath,
      error: error instanceof Error ? error.message : String(error),
    });
  }

  return result;
}

/**
 * Merge compose defaults with manifest defaults, preferring manifest
 */
export function mergeDefaults(
  composeDefaults: ParsedDefaults,
  manifestDefaults: DraftDefaults,
  manifestEnv: AppEnvVar[],
): { defaults: DraftDefaults; defaultEnv: AppEnvVar[] } {
  // Start with compose defaults, overlay manifest
  const ports = [...composeDefaults.ports];
  const volumes = [...composeDefaults.volumes];
  const environment = [...composeDefaults.environment];

  // Add manifest ports (prefer manifest if same container port)
  for (const manifestPort of manifestDefaults.ports || []) {
    const existingIndex = ports.findIndex((p) => p.container === manifestPort.container);
    if (existingIndex >= 0) {
      ports[existingIndex] = manifestPort; // Replace with manifest version
    } else {
      ports.push(manifestPort);
    }
  }

  // Add manifest volumes (prefer manifest if same container path)
  for (const manifestVolume of manifestDefaults.volumes || []) {
    const existingIndex = volumes.findIndex((v) => v.containerPath === manifestVolume.containerPath);
    if (existingIndex >= 0) {
      volumes[existingIndex] = manifestVolume; // Replace with manifest version
    } else {
      volumes.push(manifestVolume);
    }
  }

  // Add manifest environment (prefer manifest if same key)
  for (const manifestEnvVar of manifestEnv || []) {
    const existingIndex = environment.findIndex((e) => e.key === manifestEnvVar.key);
    if (existingIndex >= 0) {
      environment[existingIndex] = manifestEnvVar; // Replace with manifest version
    } else {
      environment.push(manifestEnvVar);
    }
  }

  return {
    defaults: { ports, volumes },
    defaultEnv: environment,
  };
}

// Helper functions

function isLikelySecret(key: string): boolean {
  const secretPatterns = /password|secret|token|key|credential|auth|api_key|private/i;
  return secretPatterns.test(key);
}

function generateEnvDescription(key: string): string | undefined {
  const descriptions: Record<string, string> = {
    // Database
    POSTGRES_DB: 'Database name',
    POSTGRES_USER: 'Database user',
    POSTGRES_PASSWORD: 'Database password',
    MYSQL_DATABASE: 'MySQL database name',
    MYSQL_USER: 'MySQL user',
    MYSQL_PASSWORD: 'MySQL password',
    MYSQL_ROOT_PASSWORD: 'MySQL root password',
    REDIS_PASSWORD: 'Redis password',

    // Common app settings
    TZ: 'Timezone',
    DOMAIN: 'Domain name',
    BASE_URL: 'Base URL',
    APP_URL: 'Application URL',
    APP_NAME: 'Application name',
    APP_ENV: 'Application environment',
    DEBUG: 'Debug mode',

    // Authentication
    ADMIN_USER: 'Admin username',
    ADMIN_PASSWORD: 'Admin password',
    ADMIN_EMAIL: 'Admin email',
    JWT_SECRET: 'JWT secret key',
    SESSION_SECRET: 'Session secret key',

    // Email/SMTP
    SMTP_HOST: 'SMTP server host',
    SMTP_PORT: 'SMTP server port',
    SMTP_USER: 'SMTP username',
    SMTP_PASSWORD: 'SMTP password',
    MAIL_FROM: 'Email from address',

    // SSL/TLS
    SSL_CERT: 'SSL certificate path',
    SSL_KEY: 'SSL private key path',
  };

  return descriptions[key.toUpperCase()];
}

function removeDuplicatePorts(
  ports: Array<{ host?: number; container: number; protocol: 'tcp' | 'udp' }>,
): Array<{ host?: number; container: number; protocol: 'tcp' | 'udp' }> {
  const seen = new Set<string>();
  return ports.filter((port) => {
    const key = `${port.container}:${port.protocol}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function removeDuplicateVolumes(
  volumes: Array<{ hostPath?: string; containerPath: string; readOnly?: boolean }>,
): Array<{ hostPath?: string; containerPath: string; readOnly?: boolean }> {
  const seen = new Set<string>();
  return volumes.filter((volume) => {
    const key = volume.containerPath;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function removeDuplicateEnvVars(envVars: AppEnvVar[]): AppEnvVar[] {
  const seen = new Set<string>();
  return envVars.filter((envVar) => {
    if (seen.has(envVar.key)) return false;
    seen.add(envVar.key);
    return true;
  });
}

// --- Compose-literal settings (hola#788) ---

/**
 * Whether a Compose value is interpolated: it names a variable as `${NAME...}`
 * or `$NAME`. `$$` is Compose's escape for a literal `$` and is not.
 */
export function hasComposeInterpolation(value: string): boolean {
  return /\$(\{|[A-Za-z_])/.test(value.replaceAll('$$', ''));
}

/** Whether `composeText` interpolates the variable `key` anywhere (`${KEY}`, `${KEY:-x}`, `$KEY`). */
function interpolatesVariable(composeText: string, key: string): boolean {
  const name = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`\\$(\\{${name}(?=[}:?+-])|${name}(?![A-Za-z0-9_]))`).test(composeText.replaceAll('$$', ''));
}

/**
 * Keep `composeLiteral` only on the keys the compose really fixes: every
 * `environment:` entry for the key is a literal, and the compose does not
 * interpolate the key anywhere else (where `.env` would still reach it).
 */
function markComposeLiterals(rows: AppEnvVar[], composeText: string): AppEnvVar[] {
  const notFixed = new Set(rows.filter((r) => r.composeLiteral !== true).map((r) => r.key));
  return rows.map((row) => {
    if (row.composeLiteral !== true) return row;
    if (!notFixed.has(row.key) && !interpolatesVariable(composeText, row.key)) return row;
    const { composeLiteral: _literal, ...rest } = row;
    void _literal;
    return rest;
  });
}

/** The settings `composeText` fixes to a literal, by key, with the value the container runs with. */
export function composeLiteralEnv(composeText: string | undefined): Map<string, string> {
  const out = new Map<string, string>();
  if (!composeText?.trim()) return out;
  for (const row of parseComposeDefaultsFromText(composeText, 'compose literals').environment) {
    if (row.composeLiteral === true) out.set(row.key, row.value);
  }
  return out;
}

/**
 * Make every compose-harvested row agree with what runs (hola#788): a row
 * whose key `composeText` fixes to a literal takes the literal as its value,
 * is marked `composeLiteral`, and loses `operatorSet` — an operator value
 * stored before Hola refused such edits never reached the container, so
 * keeping it would go on claiming a value that does not run. Every other row
 * loses a stale `composeLiteral` (the compose changed). Applied to every value
 * Hola writes itself (seeding, upgrade carry-forward, restore-on-install) and
 * to every read, so it corrects rather than refuses.
 *
 * Only `autoDetected` rows are judged: a manifest-declared setting is the
 * packager's curated contract and is left as declared.
 */
export function pinComposeLiteralEnv(rows: AppEnvVar[], composeText: string | undefined): AppEnvVar[] {
  const fixed = composeLiteralEnv(composeText);
  return rows.map((row) => {
    const literal = row.autoDetected === true ? fixed.get(row.key) : undefined;
    if (literal !== undefined) {
      const { operatorSet: _mark, ...rest } = row;
      void _mark;
      return { ...rest, value: literal, composeLiteral: true as const };
    }
    if (row.composeLiteral === undefined) return row;
    const { composeLiteral: _literal, ...rest } = row;
    void _literal;
    return rest;
  });
}

/**
 * The message an operator gets for a refused edit of a setting the bundle's
 * compose fixes (hola#788). Names the key and the bundle-side fix; never the
 * value, which may be a secret.
 */
export function composeLiteralEditMessage(keys: string[]): string {
  const list = keys.join(', ');
  const example = keys[0];
  return (
    `${list} ${keys.length === 1 ? 'is' : 'are'} fixed by the bundle: its Compose file sets ` +
    `${keys.length === 1 ? 'the value' : 'each value'} directly, so a value changed here would never reach the app. ` +
    `The bundle author can make it editable by writing ${example}: \${${example}:-<default>} in compose.yaml.`
  );
}

/**
 * The keys of an operator's write that change a setting the compose fixes
 * (hola#788): an `incoming` row whose key `composeText` fixes to a literal,
 * stored as a harvested row (or not stored at all), with a value other than
 * the literal. Writing the literal back (the wizard and the Configuration tab
 * send every row on save) and a row whose value was withheld (`valueRedacted`)
 * are not edits.
 */
export function composeLiteralEdits(
  storedEnv: AppEnvVar[],
  incomingEnv: AppEnvVar[],
  composeText: string | undefined,
): string[] {
  const fixed = composeLiteralEnv(composeText);
  if (fixed.size === 0) return [];
  const stored = new Map(storedEnv.map((e) => [e.key, e]));
  const keys: string[] = [];
  for (const row of incomingEnv) {
    const literal = fixed.get(row.key);
    if (literal === undefined || row.valueRedacted === true) continue;
    const current = stored.get(row.key);
    if (current && current.autoDetected !== true) continue;
    if (row.value !== literal && !keys.includes(row.key)) keys.push(row.key);
  }
  return keys;
}

/**
 * Refuse an operator's write that changes a setting the compose fixes
 * (hola#788) — `400 ENV_FIXED_BY_BUNDLE`, `details.keys` naming them. Values
 * Hola writes itself are never passed here; `pinComposeLiteralEnv` corrects
 * those instead.
 */
export function assertNoComposeLiteralEdits(
  storedEnv: AppEnvVar[],
  incomingEnv: AppEnvVar[],
  composeText: string | undefined,
): void {
  const keys = composeLiteralEdits(storedEnv, incomingEnv, composeText);
  if (keys.length === 0) return;
  const err = new ValidationError(composeLiteralEditMessage(keys), { keys });
  err.code = 'ENV_FIXED_BY_BUNDLE';
  throw err;
}
