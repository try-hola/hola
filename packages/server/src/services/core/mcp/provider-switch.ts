/**
 * The operator switch (spec 002, slice 05, D05-1, D05-4): `config/mcp/provider.json` decides, on top
 * of the host gate (`HOLA_MCP_ENABLED`, read at boot because the containers exist only under the
 * `mcp` Compose profile), whether MCP is on and whether its route is private or public.
 *
 *   effective on = host gate on AND the file does not say off AND the file is readable
 *
 * An absent file leaves the host gate alone. An unreadable file is OFF with the reason
 * `operator-switch-unreadable`, never on. The file is parsed exhaustively (unknown keys refused),
 * written `0600` through `McpFileStore.writePrivateFile` (temp + rename), and travels in `hola-data`
 * backups, where a restore turns it off (`quarantine`).
 */
import type { McpExposure, McpProviderUpdate, McpStatusResponse } from '@hola/shared';

import { getLogger } from '../../../lib/logger';
import { resolveMcpProvider } from '../mcp-aggregation';
import { McpAccessError } from './access-store';
import type { McpFileStore, McpOffReason, McpPaths, McpProviderSwitch } from './types';

const FILE_VERSION = 1;
const KEYS = new Set([
  'version',
  'enabled',
  'exposure',
  'publicAcknowledgedAt',
  'publicAcknowledgedBy',
  'changedAt',
  'changedBy',
  'reason',
]);

/** The document on disk (data-model.md § 16). */
export interface McpSwitchFile {
  version: 1;
  enabled: boolean;
  exposure?: McpExposure;
  publicAcknowledgedAt?: string;
  publicAcknowledgedBy?: string;
  changedAt: string;
  changedBy?: string;
  reason: 'operator' | 'restore';
}

type Loaded = { kind: 'absent' } | { kind: 'file'; file: McpSwitchFile } | { kind: 'unreadable' };

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const optionalString = (v: unknown): boolean =>
  v === undefined || (typeof v === 'string' && v.length > 0 && v.length <= 256);

/** Strict parse; `undefined` for anything that is not exactly what this code writes. */
export function parseSwitchFile(text: string): McpSwitchFile | undefined {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!isRecord(raw)) return undefined;
  for (const key of Object.keys(raw)) if (!KEYS.has(key)) return undefined;
  if (raw.version !== FILE_VERSION || typeof raw.enabled !== 'boolean') return undefined;
  if (typeof raw.changedAt !== 'string' || Number.isNaN(Date.parse(raw.changedAt))) return undefined;
  if (raw.reason !== 'operator' && raw.reason !== 'restore') return undefined;
  if (raw.exposure !== undefined && raw.exposure !== 'private' && raw.exposure !== 'public') return undefined;
  if (
    !optionalString(raw.publicAcknowledgedAt) ||
    !optionalString(raw.publicAcknowledgedBy) ||
    !optionalString(raw.changedBy)
  )
    return undefined;
  return raw as unknown as McpSwitchFile;
}

const iso = (d: Date): string => d.toISOString().replace(/\.\d{3}Z$/, 'Z');
const clean = (raw: string | undefined): string | undefined => {
  const v = raw?.trim();
  return v ? v : undefined;
};

const NOT_INSTALLED_ACTION = 'Set HOLA_MCP_ENABLED=true, add `mcp` to COMPOSE_PROFILES, run `hola update`';

export interface McpProviderSwitchOptions {
  env?: NodeJS.ProcessEnv;
  now?: () => Date;
}

/** The rules both implementations share; subclasses supply persistence. */
abstract class SwitchBase implements McpProviderSwitch {
  protected loaded: Loaded = { kind: 'absent' };
  private serial: Promise<unknown> = Promise.resolve();

  constructor(
    protected readonly env: NodeJS.ProcessEnv,
    protected readonly now: () => Date,
  ) {}

  /**
   * Through the write queue, so a write that arrives while the file is still being read waits for it
   * and decides on what the file says, not on the `absent` this starts from.
   */
  load(): Promise<void> {
    return this.queue(() => this.read());
  }

  protected abstract read(): Promise<void>;
  protected abstract persist(file: McpSwitchFile): Promise<void>;
  protected abstract hostGateOn(): boolean;

  hostGate(): McpStatusResponse['hostGate'] {
    const warning = resolveMcpProvider(this.env.HOLA_MCP_ENABLED).warning;
    return { enabled: this.hostGateOn(), ...(warning && !this.hostGateOn() ? { warning } : {}) };
  }

  operator(): McpStatusResponse['operatorSwitch'] {
    const l = this.loaded;
    if (l.kind === 'absent') return { state: 'absent' };
    if (l.kind === 'unreadable') return { state: 'unreadable' };
    const f = l.file;
    return {
      state: f.enabled ? 'on' : 'off',
      reason: f.reason,
      changedAt: f.changedAt,
      ...(f.changedBy ? { changedBy: f.changedBy } : {}),
    };
  }

  operatorAllows(): { allows: boolean; reason?: Exclude<McpOffReason, 'not-installed'> } {
    const l = this.loaded;
    if (l.kind === 'unreadable') return { allows: false, reason: 'operator-switch-unreadable' };
    if (l.kind === 'file' && !l.file.enabled) return { allows: false, reason: 'operator-disabled' };
    return { allows: true };
  }

  effective(): { on: boolean; reason?: McpOffReason } {
    if (!this.hostGateOn()) return { on: false, reason: 'not-installed' };
    const operator = this.operatorAllows();
    return operator.allows ? { on: true } : { on: false, reason: operator.reason! };
  }

  exposure(): McpStatusResponse['exposure'] {
    const file = this.loaded.kind === 'file' ? this.loaded.file : undefined;
    const acknowledged = file?.publicAcknowledgedAt ? { publicAcknowledgedAt: file.publicAcknowledgedAt } : {};
    if (file?.exposure) return { mode: file.exposure, source: 'operator', ...acknowledged };
    const seed = clean(this.env.HOLA_MCP_EXPOSURE);
    if (seed === 'public' || seed === 'private') return { mode: seed, source: 'environment', ...acknowledged };
    return { mode: 'private', source: 'default', ...acknowledged };
  }

  set(update: McpProviderUpdate, by?: string): Promise<void> {
    return this.queue(async () => {
      const wantsEnabled = update.enabled;
      const wantsExposure = update.exposure;
      if (wantsEnabled !== undefined && typeof wantsEnabled !== 'boolean')
        throw new McpAccessError('VALIDATION_ERROR', 'enabled must be true or false', 400);
      if (wantsExposure !== undefined && wantsExposure !== 'private' && wantsExposure !== 'public')
        throw new McpAccessError('VALIDATION_ERROR', "exposure must be 'private' or 'public'", 400);
      if (update.acknowledgePublicExposure !== undefined && typeof update.acknowledgePublicExposure !== 'boolean') {
        throw new McpAccessError('VALIDATION_ERROR', 'acknowledgePublicExposure must be true or false', 400);
      }
      if (wantsEnabled === undefined && wantsExposure === undefined)
        throw new McpAccessError('VALIDATION_ERROR', 'Give enabled, exposure or both', 400);
      if (!this.hostGateOn()) {
        throw new McpAccessError(
          'MCP_NOT_INSTALLED',
          'MCP aggregation is not installed on this host: the host gate (HOLA_MCP_ENABLED) is not true.',
          409,
          undefined,
          { action: NOT_INSTALLED_ACTION },
        );
      }
      if (wantsExposure === 'public') this.checkPublic(update);

      const previous = this.loaded.kind === 'file' ? this.loaded.file : undefined;
      const at = iso(this.now());
      // An unreadable switch reads as off (fail closed): an exposure-only change must not turn it on.
      const enabledNow = previous?.enabled ?? this.loaded.kind !== 'unreadable';
      const next: McpSwitchFile = {
        version: FILE_VERSION,
        enabled: wantsEnabled ?? enabledNow,
        ...(wantsExposure ? { exposure: wantsExposure } : previous?.exposure ? { exposure: previous.exposure } : {}),
        ...(wantsExposure === 'public'
          ? { publicAcknowledgedAt: at, ...(by ? { publicAcknowledgedBy: by } : {}) }
          : previous?.publicAcknowledgedAt
            ? {
                publicAcknowledgedAt: previous.publicAcknowledgedAt,
                ...(previous.publicAcknowledgedBy ? { publicAcknowledgedBy: previous.publicAcknowledgedBy } : {}),
              }
            : {}),
        changedAt: at,
        ...(by ? { changedBy: by } : {}),
        reason: 'operator',
      };
      await this.write(next);
    });
  }

  recordOnIfAbsent(by?: string): Promise<boolean> {
    // Decided inside the queue: a quarantine, exposure write or load queued ahead of this one wins (#820).
    return this.queue(async () => {
      if (!this.hostGateOn() || this.loaded.kind !== 'absent') return false;
      await this.write({
        version: FILE_VERSION,
        enabled: true,
        changedAt: iso(this.now()),
        ...(by ? { changedBy: by } : {}),
        reason: 'operator',
      });
      return true;
    });
  }

  quarantine(by?: string): Promise<void> {
    return this.queue(async () => {
      const previous = this.loaded.kind === 'file' ? this.loaded.file : undefined;
      const next: McpSwitchFile = {
        version: FILE_VERSION,
        enabled: false,
        ...(previous?.exposure ? { exposure: previous.exposure } : {}),
        ...(previous?.publicAcknowledgedAt ? { publicAcknowledgedAt: previous.publicAcknowledgedAt } : {}),
        ...(previous?.publicAcknowledgedBy ? { publicAcknowledgedBy: previous.publicAcknowledgedBy } : {}),
        changedAt: iso(this.now()),
        ...(by ? { changedBy: by } : {}),
        reason: 'restore',
      };
      try {
        await this.persist(next);
      } catch (error) {
        // Fail closed: a restored host must not come up on, even if the file cannot be written.
        getLogger()
          .child({ service: 'mcp-provider-switch' })
          .warn('Could not persist the restore quarantine of the MCP switch; it stays off in memory', {
            error: error instanceof Error ? error.message : String(error),
          });
      }
      this.loaded = { kind: 'file', file: next };
    });
  }

  private checkPublic(update: McpProviderUpdate): void {
    if (update.acknowledgePublicExposure !== true) {
      throw new McpAccessError(
        'MCP_PUBLIC_UNACKNOWLEDGED',
        'Public exposure needs an explicit acknowledgement.',
        400,
        undefined,
        { action: 'Confirm public exposure explicitly' },
      );
    }
    if ((clean(this.env.HOLA_AUTH_MODE) ?? 'none') === 'none') {
      throw new McpAccessError(
        'MCP_PUBLIC_REFUSED',
        'Public MCP exposure is refused while HOLA_AUTH_MODE is none.',
        409,
        undefined,
        { action: 'Public exposure needs Authentik' },
      );
    }
    if (!clean(this.env.HOLA_MCP_DOMAIN)) {
      throw new McpAccessError(
        'MCP_DOMAIN_UNSET',
        'Public MCP exposure needs a domain: HOLA_MCP_DOMAIN is not set.',
        409,
        undefined,
        { action: 'Set HOLA_MCP_DOMAIN and run `hola update`' },
      );
    }
  }

  private async write(next: McpSwitchFile): Promise<void> {
    try {
      await this.persist(next);
    } catch {
      throw new McpAccessError(
        'MCP_OPERATOR_SWITCH_UNAVAILABLE',
        'The MCP operator switch could not be saved; nothing changed.',
        503,
        undefined,
        { action: 'See the mcp-provider check of `hola doctor`' },
      );
    }
    this.loaded = { kind: 'file', file: next };
  }

  private queue<T>(work: () => Promise<T>): Promise<T> {
    const run = this.serial.then(work, work);
    this.serial = run.catch(() => undefined);
    return run;
  }
}

export class RealMcpProviderSwitch extends SwitchBase {
  private readonly host: boolean;

  constructor(
    private readonly files: McpFileStore,
    private readonly paths: McpPaths,
    options: McpProviderSwitchOptions = {},
  ) {
    super(options.env ?? process.env, options.now ?? (() => new Date()));
    this.host = resolveMcpProvider(this.env.HOLA_MCP_ENABLED).enabled;
  }

  protected hostGateOn(): boolean {
    return this.host;
  }

  protected async read(): Promise<void> {
    try {
      const text = await this.files.read(this.paths.providerSwitch);
      if (text === undefined) {
        this.loaded = { kind: 'absent' };
        return;
      }
      const file = parseSwitchFile(text);
      this.loaded = file ? { kind: 'file', file } : { kind: 'unreadable' };
    } catch {
      this.loaded = { kind: 'unreadable' };
    }
  }

  protected async persist(file: McpSwitchFile): Promise<void> {
    await this.files.writePrivateFile(this.paths.providerSwitch, `${JSON.stringify(file, null, 2)}\n`);
  }
}

/** The same rules over memory, with a settable host gate and a record of what was written. */
export class MockMcpProviderSwitch extends SwitchBase {
  hostGateEnabled: boolean;
  readonly writes: McpSwitchFile[] = [];
  failWrites = false;

  constructor(options: { hostGate?: boolean; env?: NodeJS.ProcessEnv; now?: () => Date; file?: McpSwitchFile } = {}) {
    super(options.env ?? {}, options.now ?? (() => new Date()));
    this.hostGateEnabled = options.hostGate ?? false;
    if (options.file) this.loaded = { kind: 'file', file: options.file };
  }

  protected hostGateOn(): boolean {
    return this.hostGateEnabled;
  }

  protected async read(): Promise<void> {}

  protected async persist(file: McpSwitchFile): Promise<void> {
    if (this.failWrites) throw new Error('[mock] write failed');
    this.writes.push(file);
  }
}
