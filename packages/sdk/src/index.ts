import {
  API,
  // Settings
  GetSettingsResponse,
  PatchSettingsRequest,
  PatchSettingsResponse,
  // Phase 7 Draft types
  CreateDraftRequest,
  CreateDraftResponse,
  GetDraftResponse,
  PatchDraftRequest,
  PatchDraftResponse,
  UploadDraftFileResponse,
  DeleteDraftFileResponse,
  ValidateDraftResponse,
  EnhancedPreflightResponse,
  FinalizeDraftResponse,
  PreflightDraftRequest,
  // Phase 7 Deployment types
  CreateDeploymentFromDraftRequest,
  CreateDeploymentFromDraftResponse,
  GetDeploymentsRequest,
  GetDeploymentsResponse,
  GetDeploymentResponse,
  PatchDeploymentRequest,
  PatchDeploymentResponse,
  PostDeploymentActionRequest,
  PostDeploymentActionResponse,
  GetTailscaleIngressResponse,
  SetTailscaleIngressRequest,
  SetTailscaleIngressResponse,
  DisableTailscaleIngressResponse,
  GetDeploymentProfilesResponse,
  SetDeploymentProfilesRequest,
  SetDeploymentProfilesResponse,
  RollbackRequest,
  RollbackResponse,
  GetDeploymentHistoryResponse,
  PromoteDeploymentRequest,
  PromoteDeploymentResponse,
  AddDeploymentGrantsRequest,
  DeploymentGrantChangeResponse,
  GetDeploymentConfigResponse,
  GetDeploymentUpdateCheckResponse,
  GetDeploymentPushTargetsResponse,
  PostDeploymentPushHookRequest,
  PostDeploymentPushHookResponse,
  GetSubdomainAvailabilityResponse,
  // Catalog types
  GetCatalogAppsRequest,
  GetCatalogAppsResponse,
  GetCatalogAppResponse,
  GetCatalogAppVersionsResponse,
  GetCatalogAppVersionDetailResponse,
  // Registry credentials + install-by-ref (multi-catalog Slice 1)
  RegistryCredentialRecord,
  AddRegistryCredentialRequest,
  ListRegistryCredentialsResponse,
  InstallFromRefRequest,
  InstallFromRefResponse,
  // Catalog sources (multi-catalog Slice 2)
  CatalogSourceRecord,
  AddCatalogSourceRequest,
  UpdateCatalogSourceRequest,
  ListCatalogSourcesResponse,
  PreviewCatalogSourceRequest,
  PreviewCatalogSourceResponse,
  RefreshCatalogResponse,
  // Capability contracts (ADR 0004)
  GetContractsResponse,
  // Job types
  DeleteJobsRequest,
  DeleteJobsResponse,
  // Shared response shapes
  GetMeResponse,
  GetLogsResponse,
  // System types
  GetUpdateCheckResponse,
  GetDiagnosticsResponse,
  GetJobsRequest,
  GetJobsResponse,
  // Restore-on-install (spec 007)
  ListRestoreCandidatesResponse,
  // Browser sessions (spec 012)
  AUTH_API,
  ListSessionsResponse,
  // MCP control plane (spec 002, slice 05)
  McpStatusResponse,
  McpTargetRow,
  McpProviderUpdate,
  McpProviderUpdateResponse,
  McpReconcileResponse,
  McpProfile,
  McpProfileGrant,
  McpSubjectBinding,
  McpTokenMetadata,
  McpTokenCreated,
  McpCreateTokenRequest,
  McpToolListing,
  McpToolObservations,
  McpAuditPage,
  McpClientSetup,
} from '@hola/shared';

export type SdkInitOptions = {
  baseUrl?: string;
  token?: string;
  fetchImpl?: typeof fetch;
};

// Structured error thrown for every non-2xx SDK response (spec 005, R6). When
// the response body is a `{ error: { code, message, details, requestId } }`
// envelope (the server's standard shape, see `middleware/error-mapping.ts`),
// `message` is the server's own message and `code`/`details`/`requestId` are
// populated from it. Otherwise `message` falls back to the legacy
// `HTTP <status> <statusText>: <text>` form and only `status` is set — but the
// thrown value is always a `HolaApiError`, so `instanceof HolaApiError` works
// uniformly regardless of body shape.
export class HolaApiError extends Error {
  status: number;
  code?: string;
  details?: unknown;
  requestId?: string;
  /** What to do next, when the server says (MCP refusals). */
  action?: string;
  /** A short kebab-case cause, when the server says. */
  reason?: string;

  constructor(
    message: string,
    status: number,
    opts?: { code?: string; details?: unknown; requestId?: string; action?: string; reason?: string },
  ) {
    super(message);
    this.name = 'HolaApiError';
    this.status = status;
    this.code = opts?.code;
    this.details = opts?.details;
    this.requestId = opts?.requestId;
    this.action = opts?.action;
    this.reason = opts?.reason;
  }
}

export class HolaSdk {
  private baseUrl: string;
  private token?: string;
  private fetchImpl: typeof fetch;

  constructor(opts: SdkInitOptions = {}) {
    this.baseUrl = opts.baseUrl ?? inferBaseUrl();
    this.token = opts.token ?? inferToken();
    this.fetchImpl = opts.fetchImpl ?? (globalThis.fetch as typeof fetch);
    if (!this.fetchImpl) {
      throw new Error('fetch is not available. Provide fetchImpl or use a runtime with fetch.');
    }
  }

  private url(path: string) {
    return `${this.baseUrl}${path}`;
  }

  private headers(extra?: HeadersInit): HeadersInit {
    const h: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (extra) Object.assign(h, extra as Record<string, string>);
    if (this.token) h['Authorization'] = `Bearer ${this.token}`;
    return h;
  }

  async get<T>(path: string): Promise<T> {
    const res = await this.fetchImpl(this.url(path), { method: 'GET', headers: this.headers() });
    return parseJson<T>(res);
  }

  /** A non-JSON body (a document download); errors are thrown as for any other call. */
  async getText(path: string): Promise<string> {
    const res = await this.fetchImpl(this.url(path), { method: 'GET', headers: this.headers() });
    if (!res.ok) await parseJson<never>(res);
    return res.text();
  }

  async post<T>(path: string, body?: unknown): Promise<T> {
    const res = await this.fetchImpl(this.url(path), {
      method: 'POST',
      headers: this.headers(),
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    return parseJson<T>(res);
  }

  async put<T>(path: string, body?: unknown): Promise<T> {
    const res = await this.fetchImpl(this.url(path), {
      method: 'PUT',
      headers: this.headers(),
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    return parseJson<T>(res);
  }

  async patch<T>(path: string, body?: unknown): Promise<T> {
    const res = await this.fetchImpl(this.url(path), {
      method: 'PATCH',
      headers: this.headers(),
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    return parseJson<T>(res);
  }

  async delete<T>(path: string): Promise<T> {
    const res = await this.fetchImpl(this.url(path), { method: 'DELETE', headers: this.headers() });
    return parseJson<T>(res);
  }

  // --- Convenience methods using shared API constants ---

  health() {
    return this.get(API.health);
  }
  me() {
    return this.get<GetMeResponse>(API.me);
  }
  summary() {
    return this.get(API.summary);
  }

  catalog = {
    apps: (qs?: GetCatalogAppsRequest) =>
      this.get<GetCatalogAppsResponse>(
        `${API.catalog.apps}${buildQuery(qs as Record<string, string | number | boolean | undefined>)}`,
      ),
    // `source` selects which catalog source the app comes from (default `hola`).
    app: (appId: string, source?: string) =>
      this.get<GetCatalogAppResponse>(`${API.catalog.appById(appId)}${buildQuery({ source })}`),
    versions: (appId: string, source?: string) =>
      this.get<GetCatalogAppVersionsResponse>(`${API.catalog.versions(appId)}${buildQuery({ source })}`),
    // `channel` (#428) restricts `latest`/an unspecified version to that
    // channel's newest eligible version, and validates a pinned `version`'s
    // eligibility on it. Default `stable` server-side when omitted.
    versionDetail: (appId: string, version: string, source?: string, channel?: string) =>
      this.get<GetCatalogAppVersionDetailResponse>(
        `${API.catalog.versionDetail(appId, version)}${buildQuery({ source, channel })}`,
      ),
    // A verified SBOM of one image and platform (spec 023), as SPDX JSON text.
    versionSbom: (
      appId: string,
      version: string,
      opts: { image: string; platform: string; source?: string; channel?: string },
    ) => this.getText(`${API.catalog.versionSbom(appId, version)}${buildQuery(opts)}`),
    // Force an immediate re-fetch of the remote catalog (bypasses the refresh-interval
    // TTL) so newly-published app versions surface as available updates right away.
    refresh: (force = true) => this.post<RefreshCatalogResponse>(`${API.catalog.refresh}${buildQuery({ force })}`),
  };

  // Managed catalog sources (Homebrew-tap model). Instance-level, admin-gated.
  catalogSources = {
    list: () => this.get<ListCatalogSourcesResponse>(API.catalogSources.base),
    add: (data: AddCatalogSourceRequest) => this.post<CatalogSourceRecord>(API.catalogSources.base, data),
    // Patch a source in place — chiefly to add `allowRegistries` after a
    // REF_NOT_ALLOWED pull, without deleting and re-adding the source.
    update: (id: string, data: UpdateCatalogSourceRequest) =>
      this.patch<CatalogSourceRecord>(API.catalogSources.byId(id), data),
    remove: (id: string) => this.delete<{ success: boolean }>(API.catalogSources.byId(id)),
    // Probe a catalog.json before adding it: what apps it lists and which
    // registries they publish from. Stores nothing.
    preview: (url: string) =>
      this.post<PreviewCatalogSourceResponse>(API.catalogSources.preview, {
        url,
      } satisfies PreviewCatalogSourceRequest),
  };

  // Capability contracts (ADR 0004). The read side only: who provides and who
  // accepts each contract, across every install. The broker routes in the same
  // API block are called by provider *containers* with a contract-scoped token,
  // never by an SDK client.
  contracts = {
    list: () => this.get<GetContractsResponse>(API.contracts.base),
  };

  // Registry credentials for private OCI pulls. The token is write-only: `add`
  // sends it, `list` never returns it. Instance-level, admin-gated server-side.
  registryCredentials = {
    list: () => this.get<ListRegistryCredentialsResponse>(API.registryCredentials.base),
    add: (data: AddRegistryCredentialRequest) =>
      this.post<RegistryCredentialRecord>(API.registryCredentials.base, data),
    remove: (id: string) => this.delete<{ success: boolean }>(API.registryCredentials.byId(id)),
  };

  // Install a package straight from an OCI reference (the escape hatch for
  // one-offs). Returns the created draft id; finalize + deploy it like any draft.
  installFromRef = (data: InstallFromRefRequest) => this.post<InstallFromRefResponse>(API.installFromRef, data);

  // Restore-on-install (spec 007): deployments of `appId` on this host that can
  // serve as a restore source. `version` (optional) judges each candidate's
  // version skew/acknowledgements against a specific install target; omitted,
  // every candidate's skew reports `unknown`. Reads with no draft created —
  // powers both the wizard's first step and `hola install --restore-list`.
  // `source`/`channel` ride along with `version` so the route resolves the SAME
  // catalog version the draft this call precedes will be created with — without
  // them a channel-pinned or alternate-source install is judged against the
  // default source's `latest`, and the skew verdict the caller renders can
  // disagree with the one `createDraft` enforces.
  restoreCandidates = (appId: string, version?: string, source?: string, channel?: string) =>
    this.get<ListRestoreCandidatesResponse>(
      `${API.restoreCandidates(appId)}${buildQuery({ version, source, channel })}`,
    );

  drafts = {
    create: (data: CreateDraftRequest) => this.post<CreateDraftResponse>(API.drafts.create, data),
    byId: (draftId: string) => this.get<GetDraftResponse>(API.drafts.byId(draftId)),
    update: (draftId: string, data: PatchDraftRequest) =>
      this.patch<PatchDraftResponse>(API.drafts.byId(draftId), data),
    remove: (draftId: string) => this.delete<void>(API.drafts.byId(draftId)),
    uploadFile: (draftId: string, filePath: string, content: string) =>
      this.post<UploadDraftFileResponse>(API.drafts.uploads(draftId), { filePath, content }),
    removeFile: (draftId: string, uploadId: string) =>
      this.delete<DeleteDraftFileResponse>(API.drafts.uploadById(draftId, uploadId)),
    validate: (draftId: string) => this.post<ValidateDraftResponse>(API.drafts.validate(draftId)),
    // `body` (spec 015): the intended install — name and multi-instance
    // override — so preflight judges the host and instance guard create will.
    preflight: (draftId: string, body?: PreflightDraftRequest) =>
      this.post<EnhancedPreflightResponse>(API.drafts.preflight(draftId), body),
    finalize: (draftId: string) => this.post<FinalizeDraftResponse>(API.drafts.finalize(draftId)),
  };

  deployments = {
    create: (data: CreateDeploymentFromDraftRequest) =>
      this.post<CreateDeploymentFromDraftResponse>(API.deployments.base, data),
    // Live check for the install wizard: is `<subdomain>.<base>` free (#246)?
    subdomainAvailable: (subdomain: string) =>
      this.get<GetSubdomainAvailabilityResponse>(`${API.deployments.subdomainAvailable}${buildQuery({ subdomain })}`),
    list: (qs?: GetDeploymentsRequest) => this.get<GetDeploymentsResponse>(`${API.deployments.base}${buildQuery(qs)}`),
    byId: (deploymentId: string) => this.get<GetDeploymentResponse>(API.deployments.byId(deploymentId)),
    // A verified SBOM of the active release (spec 023), as SPDX JSON text.
    sbom: (deploymentId: string, opts: { image: string; platform: string }) =>
      this.getText(`${API.deployments.sbom(deploymentId)}${buildQuery(opts)}`),
    update: (deploymentId: string, data: PatchDeploymentRequest) =>
      this.patch<PatchDeploymentResponse>(API.deployments.byId(deploymentId), data),
    // `force` is the explicit force-removal operation (F09): uninstall refuses
    // when the app's containers cannot be confirmed stopped, and this is the
    // separate, opt-in way past that for a genuinely wedged container. It can
    // leave orphaned containers behind.
    // `warnings` carries what the operator must still do by hand — today the
    // private-ingress device record to delete in the Tailscale admin console (spec 010).
    delete: (deploymentId: string, opts?: { force?: boolean }) =>
      this.delete<{ ok: true; warnings?: string[] } | undefined>(
        `${API.deployments.byId(deploymentId)}${opts?.force ? '?force=true' : ''}`,
      ),
    // Opt-in private Tailscale ingress (spec 010). The credential only ever
    // travels in `set`'s request body; no response contains it.
    tailscaleIngress: {
      get: (deploymentId: string, opts?: { refresh?: boolean }) =>
        this.get<GetTailscaleIngressResponse>(
          `${API.deployments.tailscaleIngress(deploymentId)}${buildQuery({ refresh: opts?.refresh })}`,
        ),
      set: (deploymentId: string, body: SetTailscaleIngressRequest) =>
        this.put<SetTailscaleIngressResponse>(API.deployments.tailscaleIngress(deploymentId), body),
      disable: (deploymentId: string) =>
        this.delete<DisableTailscaleIngressResponse>(API.deployments.tailscaleIngress(deploymentId)),
    },
    // Optional Compose profiles of an installed app (#702). `set` takes the
    // COMPLETE selection; the response carries the job that applies it.
    profiles: {
      get: (deploymentId: string) => this.get<GetDeploymentProfilesResponse>(API.deployments.profiles(deploymentId)),
      set: (deploymentId: string, body: SetDeploymentProfilesRequest) =>
        this.put<SetDeploymentProfilesResponse>(API.deployments.profiles(deploymentId), body),
    },
    history: (deploymentId: string, qs?: Record<string, string | number | boolean | undefined>) =>
      this.get<GetDeploymentHistoryResponse>(`${API.deployments.history(deploymentId)}${buildQuery(qs)}`),
    action: (deploymentId: string, action: PostDeploymentActionRequest) =>
      this.post<PostDeploymentActionResponse>(API.deployments.actions(deploymentId), action),
    rollback: (deploymentId: string, rollback: RollbackRequest) =>
      this.post<RollbackResponse>(API.deployments.rollback(deploymentId), rollback),
    promote: (deploymentId: string, promote: PromoteDeploymentRequest = {}) =>
      this.post<PromoteDeploymentResponse>(API.deployments.promote(deploymentId), promote),
    // Grant lifecycle on a running deployment (spec 012): grant what the active
    // release declares, or revoke one held grant by id (`backup@1`,
    // `privileged:<svc>`, `legacy:apps-data`, `legacy:<type>:<svc>`). Both
    // need the administrator-only `manage:grants` capability.
    grants: {
      add: (deploymentId: string, body: AddDeploymentGrantsRequest) =>
        this.post<DeploymentGrantChangeResponse>(API.deployments.grants(deploymentId), body),
      revoke: (deploymentId: string, grantId: string) =>
        this.delete<DeploymentGrantChangeResponse>(API.deployments.grant(deploymentId, grantId)),
    },
    logs: (deploymentId: string, qs?: Record<string, string | number | boolean | undefined>) =>
      this.get<GetLogsResponse>(`${API.deployments.logs(deploymentId)}${buildQuery(qs)}`),
    config: (deploymentId: string) => this.get<GetDeploymentConfigResponse>(API.deployments.config(deploymentId)),
    // On-demand richer update check for one deployment (#299): safe-bump vs.
    // guided-upgrade, with the target's breaking/backup/notes + a path verdict.
    updateCheck: (deploymentId: string) =>
      this.get<GetDeploymentUpdateCheckResponse>(API.deployments.updateCheck(deploymentId)),
    // Manifest-declared push targets (#409), each resolved to an absolute host
    // path already proven to sit inside the app's data root — the client rsyncs
    // to `destPath` verbatim rather than joining paths itself.
    pushTargets: (deploymentId: string) =>
      this.get<GetDeploymentPushTargetsResponse>(API.deployments.pushTargets(deploymentId)),
    // Run a push target's manifest-declared postHook after the push (#409).
    pushHook: (deploymentId: string, data: PostDeploymentPushHookRequest) =>
      this.post<PostDeploymentPushHookResponse>(API.deployments.pushHook(deploymentId), data),
  };

  // Browser sessions (spec 012): list, revoke one, revoke all. Administrator only.
  sessions = {
    list: () => this.get<ListSessionsResponse>(AUTH_API.sessions),
    revoke: (sessionId: string) => this.delete<{ ok: true }>(AUTH_API.session(sessionId)),
    revokeAll: () => this.delete<{ ok: true; revoked?: number }>(AUTH_API.sessions),
  };

  jobs = {
    /** List jobs, newest first, optionally by deployment/status (spec 016: last failure for `hola logs`). */
    list: (qs?: GetJobsRequest) =>
      this.get<GetJobsResponse>(
        `${API.jobs.base}${buildQuery(qs as Record<string, string | number | boolean | undefined>)}`,
      ),
    byId: (jobId: string) => this.get(API.jobs.byId(jobId)),
    logs: (jobId: string, qs?: Record<string, string | number | boolean | undefined>) =>
      this.get<GetLogsResponse>(`${API.jobs.logs(jobId)}${buildQuery(qs)}`),
    // Clear finished (completed/failed/cancelled) jobs, optionally scoped by
    // deployment and/or a single terminal status. Never removes running/queued jobs.
    clear: (qs?: DeleteJobsRequest) =>
      this.delete<DeleteJobsResponse>(
        `${API.jobs.base}${buildQuery(qs as Record<string, string | number | boolean | undefined>)}`,
      ),
  };

  // --- Core deployment functionality ---

  system = {
    status: () => this.get(API.system.status),
    health: () => this.get(API.system.health),
    updateCheck: () => this.get<GetUpdateCheckResponse>(API.system.updateCheck),
    /** Admin-only measured diagnostics (spec 016, `hola doctor`). */
    diagnostics: () => this.get<GetDiagnosticsResponse>(API.system.diagnostics),
  };

  // MCP control plane (admin and grant managers; see contracts/mcp-control-api.md).
  // A token value comes back once, from `tokens.create` and `tokens.rotate`, and never again.
  mcp = {
    status: () => this.get<McpStatusResponse>(API.mcp.status),
    targets: () => this.get<McpTargetRow[]>(API.mcp.targets),
    setProvider: (update: McpProviderUpdate) => this.put<McpProviderUpdateResponse>(API.mcp.provider, update),
    reconcile: () => this.post<McpReconcileResponse>(API.mcp.reconcile),
    profiles: {
      list: () => this.get<McpProfile[]>(API.mcp.profiles),
      create: (data: { id: string; name: string }) => this.post<McpProfile>(API.mcp.profiles, data),
      rename: (id: string, name: string) => this.patch<McpProfile>(API.mcp.profile(id), { name }),
      setGrants: (id: string, grants: McpProfileGrant[]) => this.put<McpProfile>(API.mcp.profileGrants(id), { grants }),
      remove: (id: string) => this.delete<void>(API.mcp.profile(id)),
    },
    bindings: {
      list: () => this.get<McpSubjectBinding[]>(API.mcp.bindings),
      bind: (userUuid: string, profile: string) => this.put<McpSubjectBinding>(API.mcp.binding(userUuid), { profile }),
      unbind: (userUuid: string) => this.delete<void>(API.mcp.binding(userUuid)),
    },
    tokens: {
      list: () => this.get<McpTokenMetadata[]>(API.mcp.tokens),
      create: (data: McpCreateTokenRequest) => this.post<McpTokenCreated>(API.mcp.tokens, data),
      rotate: (id: string) => this.post<McpTokenCreated>(API.mcp.tokenRotate(id)),
      revoke: (id: string) => this.delete<void>(API.mcp.token(id)),
    },
    tools: {
      /** Lists the tools through the gateway with the given client credential; the credential is never stored. */
      list: (credential: string) => this.post<McpToolListing>(API.mcp.toolListings, { credential }),
      observations: () => this.get<McpToolObservations>(API.mcp.toolListings),
    },
    audit: (qs?: { source?: 'control' | 'decisions'; limit?: number; before?: string }) =>
      this.get<McpAuditPage>(`${API.mcp.audit}${buildQuery(qs)}`),
    clientSetup: () => this.get<McpClientSetup>(API.mcp.clientSetup),
  };

  // Dashboard-wide system settings (env vars, docker/tls/notifications config,
  // and the pre-release-channel discovery gate, spec 005).
  settings = {
    get: () => this.get<GetSettingsResponse>(API.settings.base),
    update: (data: PatchSettingsRequest) => this.patch<PatchSettingsResponse>(API.settings.base, data),
  };
}

// --- helpers ---

// The SDK is consumed from Node (CLI, server) AND from the browser bundle
// (packages/web imports this source directly), so `process` may genuinely not
// exist. Read it off `globalThis` with its absence in the type rather than
// relying on an ambient Node declaration the browser consumer does not load.
function nodeEnv(): Record<string, string | undefined> | undefined {
  return (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env;
}

function inferBaseUrl() {
  // Prefer CLI/server env var first
  const apiUrl = nodeEnv()?.HOLA_API_URL;
  if (apiUrl) return apiUrl;
  // Vite-style for future web integration
  try {
    const viteUrl = (import.meta as { env?: { VITE_API_BASE_URL?: string } })?.env?.VITE_API_BASE_URL;
    if (typeof viteUrl === 'string' && viteUrl) return viteUrl;
  } catch {
    // ignore error
  }
  return 'http://localhost:3001';
}

function inferToken() {
  return nodeEnv()?.HOLA_TOKEN || undefined;
}

async function parseJson<T>(res: Response): Promise<T> {
  if (!res.ok) {
    const text = await safeText(res);
    const structured = parseStructuredError(text);
    if (structured) {
      throw new HolaApiError(structured.message, res.status, {
        code: structured.code,
        details: structured.details,
        requestId: structured.requestId,
        action: structured.action,
        reason: structured.reason,
      });
    }
    throw new HolaApiError(`HTTP ${res.status} ${res.statusText}${text ? `: ${text}` : ''}`, res.status);
  }
  // May be empty body (204)
  const ct = res.headers.get('content-type') ?? '';
  if (!ct.includes('application/json')) return undefined as unknown as T;
  return res.json() as Promise<T>;
}

// Recognizes the server's standard error envelope
// (`{ error: { code, message, details?, requestId? } }`, see
// `middleware/error-mapping.ts`). Returns `undefined` for anything else
// (plain text, unrelated JSON) so the caller falls back to the legacy message.
function parseStructuredError(
  text: string,
):
  | { code?: string; message: string; details?: unknown; requestId?: string; action?: string; reason?: string }
  | undefined {
  if (!text) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!parsed || typeof parsed !== 'object' || !('error' in parsed)) return undefined;
  const err = (parsed as { error?: unknown }).error;
  if (!err || typeof err !== 'object') return undefined;
  const { message } = err as { message?: unknown };
  if (typeof message !== 'string') return undefined;
  const { code, details, requestId, action, reason } = err as {
    code?: unknown;
    details?: unknown;
    requestId?: unknown;
    action?: unknown;
    reason?: unknown;
  };
  return {
    code: typeof code === 'string' ? code : undefined,
    message,
    details,
    requestId: typeof requestId === 'string' ? requestId : undefined,
    action: typeof action === 'string' ? action : undefined,
    reason: typeof reason === 'string' ? reason : undefined,
  };
}

async function safeText(res: Response) {
  try {
    return await res.text();
  } catch {
    return '';
  }
}

function buildQuery(qs?: Record<string, string | number | boolean | undefined>): string {
  if (!qs) return '';
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(qs)) {
    if (v !== undefined && v !== null) sp.append(k, String(v));
  }
  const s = sp.toString();
  return s ? `?${s}` : '';
}

export { buildQuery };
