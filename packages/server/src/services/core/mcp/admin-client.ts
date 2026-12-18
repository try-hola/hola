/**
 * The gateway's admin client (spec 002, slice 03, FR-052): the reload state and the generation
 * marker, read over the admin unix socket (`/run/agentgateway/admin.sock` in the gateway,
 * `<data>/runtime/mcp/sockets/admin.sock` here). Anything but a clean 200 is a failure: a
 * timeout, an odd shape or a non-200 answer is never read as a confirmation.
 */

/** The `mcp` route's name for a generation; the confirmation marker in `/config_dump`. */
export function mcpGenerationMarker(generation: number): string {
  return `hola-mcp-g${generation}`;
}

export interface McpReloadState {
  synchronized: boolean;
  lastError: string | undefined;
}

/** What the apply loop needs from the gateway's admin surface. */
export interface McpGatewayAdmin {
  runtime(): Promise<McpReloadState>;
  hasMarker(generation: number): Promise<boolean>;
}

export class McpGatewayAdminClient implements McpGatewayAdmin {
  constructor(
    private readonly socketPath: string,
    private readonly timeoutMs = 2000,
  ) {}

  async runtime(): Promise<McpReloadState> {
    const body = JSON.parse(await this.get('/api/runtime')) as unknown;
    const reload = (body as { configReload?: { synchronized?: unknown; lastError?: unknown } } | null)?.configReload;
    if (!reload || typeof reload.synchronized !== 'boolean') throw new Error('the gateway admin answered with an unexpected runtime shape');
    const lastError = reload.lastError;
    if (lastError !== null && lastError !== undefined && typeof lastError !== 'string') throw new Error('the gateway admin answered with an unexpected runtime shape');
    return { synchronized: reload.synchronized, lastError: lastError ?? undefined };
  }

  async hasMarker(generation: number): Promise<boolean> {
    if (!Number.isInteger(generation) || generation < 1) return false;
    const dump = await this.get('/config_dump');
    const marker = mcpGenerationMarker(generation);
    for (let at = dump.indexOf(marker); at !== -1; at = dump.indexOf(marker, at + 1)) {
      const next = dump[at + marker.length];
      if (next === undefined || !/[0-9]/.test(next)) return true;
    }
    return false;
  }

  private async get(path: string): Promise<string> {
    const response = await fetch(`http://localhost${path}`, { unix: this.socketPath, signal: AbortSignal.timeout(this.timeoutMs) } as RequestInit & { unix: string });
    if (response.status !== 200) throw new Error(`the gateway admin answered ${response.status} for ${path}`);
    return response.text();
  }
}
