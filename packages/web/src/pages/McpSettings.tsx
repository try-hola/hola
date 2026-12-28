import React from 'react';
import { Link } from 'react-router-dom';
import { ChevronLeft } from 'lucide-react';

import {
  useMcpActions,
  useMcpBindings,
  useMcpCapabilities,
  useMcpClientSetup,
  useMcpObservations,
  useMcpProfiles,
  useMcpStatus,
  useMcpTargets,
  useMcpTokens,
} from '../hooks/useMcpApi';
import { ProviderCard } from '../components/mcp/ProviderCard';
import { TargetsTable } from '../components/mcp/TargetsTable';
import { ProfilesPanel } from '../components/mcp/ProfilesPanel';
import { TokensPanel } from '../components/mcp/TokensPanel';
import { ToolListingForm } from '../components/mcp/ToolListingForm';
import { BindingsPanel } from '../components/mcp/BindingsPanel';
import { AuditTabs } from '../components/mcp/AuditTabs';
import { ClientSetup } from '../components/mcp/ClientSetup';

/**
 * Settings → MCP (spec 002, slice 05, D05-15). The status and the targets are
 * readable by any signed-in principal; everything else is administrator-only and is
 * neither shown nor requested for a principal without the capability (the server
 * refuses it anyway). Nothing here is shown healthy that the status did not say.
 */
export const McpSettings: React.FC = () => {
  const caps = useMcpCapabilities();
  const { status, stale, loading, error, refetch } = useMcpStatus();
  const actions = useMcpActions();

  const targets = useMcpTargets();
  const grants = caps.canManageGrants;
  const profiles = useMcpProfiles(grants);
  const tokens = useMcpTokens(grants);
  const observations = useMcpObservations(grants);
  const bindings = useMcpBindings(caps.canManageUsers);
  const off = status?.effective === 'off';
  const clientSetup = useMcpClientSetup(grants && !!status && !off);

  return (
    <div className="animate-fadein max-w-[980px]">
      <Link
        to="/settings"
        className="inline-flex items-center gap-1 max-sm:min-h-11 text-[13px] text-text-muted hover:text-text-strong mb-3 max-sm:mb-1"
      >
        <ChevronLeft className="w-4 h-4" />
        Settings
      </Link>
      <div className="mb-[22px]">
        <h1 className="m-0 text-2xl font-semibold tracking-[-0.02em]">MCP</h1>
        <p className="mt-1.5 text-text-muted text-sm">
          Let MCP clients reach the tools of the apps you choose, through one endpoint, with the access you grant to
          each connection profile.
        </p>
      </div>

      <div className="flex flex-col gap-5">
        {status ? (
          <ProviderCard
            status={status}
            stale={stale}
            statusError={error}
            canManage={caps.canManageSystem}
            onRefresh={() => void refetch()}
            setProvider={actions.setProvider}
            reconcile={actions.reconcile}
          />
        ) : (
          <div
            role={error ? 'alert' : undefined}
            className="bg-surface-1 border border-border rounded-card p-5 text-[13px] text-text-muted"
          >
            {error
              ? `The MCP status could not be read: ${error}. Nothing is assumed healthy.`
              : loading
                ? 'Loading the MCP status…'
                : 'No MCP status.'}
          </div>
        )}

        <div>
          <p data-testid="mcp-app-setting-note" className="mt-0 mb-2 text-[13px] text-text-muted">
            Some apps turn MCP on with their own setting, found on the app’s Configuration tab.{' '}
            <Link to="/apps" className="text-text-strong underline">
              Installed apps
            </Link>
          </p>
          <TargetsTable rows={targets.data} loading={targets.loading} error={targets.error} />
        </div>

        {grants && (
          <>
            <ProfilesPanel
              profiles={profiles.data}
              loading={profiles.loading}
              error={profiles.error}
              targets={targets.data ?? []}
              observations={observations.data}
              actions={actions}
            />
            <TokensPanel
              tokens={tokens.data}
              profiles={profiles.data}
              loading={tokens.loading}
              error={tokens.error}
              actions={actions}
            />
            <ToolListingForm
              listTools={actions.listTools}
              disabledReason={off ? 'Enable MCP first; a listing goes through the gateway.' : undefined}
            />
          </>
        )}

        {caps.canManageUsers && status && (
          <BindingsPanel
            bindings={bindings.data}
            profiles={profiles.data}
            oauth={status.auth.oauth}
            loading={bindings.loading}
            error={bindings.error}
            actions={actions}
          />
        )}

        {grants && (
          <>
            <AuditTabs />
            <ClientSetup
              data={clientSetup.data}
              loading={clientSetup.loading}
              error={clientSetup.errorValue}
              off={off}
            />
          </>
        )}
      </div>
    </div>
  );
};
