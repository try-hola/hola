#!/usr/bin/env node
import sade from 'sade';

import { CLI_VERSION } from './version';
import { camelKeys, parseOpts, streamOpts } from './lib/opts';
import { loadSavedCredentialsIntoEnv } from './lib/saved-credentials';

// Lazy command loaders to avoid unnecessary dependencies until invoked
const load = async <T>(p: Promise<T>): Promise<T> => p;

const prog = sade('hola');

prog
  .version(CLI_VERSION)
  .describe('Hola CLI — set up a server, browse the catalog, install apps, and manage deployments');

// init — guided first-time setup (writes .env on this machine; no server needed)
// Optional: `hola bootstrap` does the wizard + install in one step. init is for
// when you want the validated .env on its own (review/edit, secrets manager, CI).
prog
  .command('init')
  .describe('Optional: generate a validated .env locally (bootstrap does this + installs)')
  .option('--out', 'Path to write the .env (default <compose-dir>/.env)')
  .option('--compose-dir', 'Path to the packages/compose directory')
  .option('--force', 'Update an existing .env in place', false)
  .option('--skip-checks', 'Skip live DNS/credential/catalog validation', false)
  .option('--keep-env', 'Keep the local .env after a successful remote install', false)
  .option('--json', 'Print the resolved config as JSON (secrets redacted)', false)
  .action(async (opts) => {
    const { runInit } = await load(import('./commands/init/init'));
    await runInit(camelKeys(opts));
  });

// bootstrap — wizard + SSH into the host and run the full install
prog
  .command('bootstrap')
  .describe('Install Hola on a host over SSH — the one-step setup (wizard + install)')
  .option('--host', 'Target host, e.g. user@vm (required)')
  .option('--repo', 'Hola repo to download release assets from', 'https://github.com/try-hola/hola.git')
  .option('--ref', `Release tag to install (default cli-v${CLI_VERSION})`)
  .option('--tarball-url', 'Override the compose-bundle download URL (advanced)')
  .option('--dir', 'Install directory on the host', '/opt/hola')
  .option('--env-file', 'Use an existing .env (skip the wizard)')
  .option('--skip-checks', 'Skip live DNS/credential/catalog validation', false)
  .option('--reinstall', 'Wipe an existing install (volumes + data) and reinstall from scratch', false)
  .option(
    '--allow-unverified',
    'Install a release that is unsigned or cannot be verified (a FAILED verification is never allowed)',
    false,
  )
  .option('--dry-run', 'Print the plan without connecting', false)
  .option('--json', 'Print the result as JSON', false)
  .action(async (opts) => {
    const { runBootstrap } = await load(import('./commands/bootstrap/bootstrap'));
    await runBootstrap(camelKeys(opts));
  });

// update — upgrade an existing install to this CLI's version (config-preserving, no wizard)
prog
  .command('update')
  .describe('Upgrade the CLI to the latest release, then the host to match, over SSH — preserves .env')
  .option('--host', 'Target host, e.g. user@vm (required)')
  .option('--repo', 'Hola repo to download release assets from', 'https://github.com/try-hola/hola.git')
  .option('--ref', `Release tag to install (default cli-v${CLI_VERSION}); pinning a ref skips the CLI self-update`)
  .option('--no-self-update', 'Don’t upgrade the CLI binary; only update the server to this CLI’s version')
  .option('--tarball-url', 'Override the compose-bundle download URL (advanced)')
  .option('--dir', 'Install directory on the host', '/opt/hola')
  .option('--enable-sso', 'For a HOLA_AUTH_MODE=none host: enable Authentik SSO (the new standard)', false)
  .option('--keep-auth-mode', 'For a HOLA_AUTH_MODE=none host: keep SSO off (no prompt)', false)
  .option('--no-backup', 'Skip the pre-upgrade snapshot (.env + traefik/acme + hola-data volume)')
  .option('--backup-app-data', 'Also include the (large) app-data bind root in the pre-upgrade snapshot', false)
  .option('--check', 'Report CLI / installed / latest versions without changing anything', false)
  .option(
    '--allow-unverified',
    'Proceed when a release is unsigned or cannot be verified (a FAILED verification is never allowed)',
    false,
  )
  .option(
    '--yes, -y',
    'Step Authentik through its release lines without asking (runs without a terminal never ask)',
    false,
  )
  .option('--dry-run', 'Print the plan without connecting', false)
  .option('--json', 'Print the result as JSON', false)
  .action(async (opts) => {
    const { runUpdate } = await load(import('./commands/update/update'));
    await runUpdate(camelKeys(opts));
  });

// teardown — remove a Hola deployment from a host over SSH (inverse of bootstrap)
prog
  .command('teardown')
  .describe('Tear down Hola on a host over SSH — destructive (removes containers, volumes, data)')
  .option('--host', 'Target host, e.g. user@vm (required)')
  .option('--dir', 'Install directory on the host', '/opt/hola')
  .option('--keep-data', 'Only stop/remove containers; keep volumes and the data/install dirs', false)
  .option('--images', 'Also remove the ghcr.io/try-hola/* images', false)
  .option('--include-certs', 'Also wipe the Let’s Encrypt cert store (kept by default to avoid re-issuance)', false)
  .option('--yes, -y', 'Skip the confirmation prompt', false)
  .option('--dry-run', 'Print the plan without connecting', false)
  .option('--json', 'Print the result as JSON', false)
  .action(async (opts) => {
    const { runTeardown } = await load(import('./commands/teardown/teardown'));
    await runTeardown(camelKeys(opts));
  });

// credentials — retrieve post-install credentials for a host (re-run anytime)
prog
  .command('credentials')
  .describe('Fetch a host’s credentials: save the CLI API key locally and surface the SSO admin link')
  .option('--host', 'Target host, e.g. user@vm (required)')
  .option('--dir', 'Install directory on the host', '/opt/hola')
  .option('--show-password', 'Reveal the akadmin fallback password (only when there is no named admin)', false)
  .option('--wait', 'Minutes to wait for the SSO password-setup link (0 = check once)', 10)
  .option('--json', 'Print the result as JSON', false)
  .action(async (opts) => {
    const { runCredentials } = await load(import('./commands/credentials/credentials'));
    await runCredentials(camelKeys(opts));
  });

// catalog — browse the app catalog
prog
  .command('catalog [query]')
  .describe('Browse the app catalog (optionally filter by query)')
  .example('catalog --refresh          # re-fetch the sources first (the server caches for 24h)')
  .option('--refresh', 'Force the server to re-fetch its catalog sources first', false)
  .option('--category', 'Filter by category')
  .option('--source', 'Only list apps from this catalog source id')
  .option('--limit', 'Max apps to list', 100)
  .option('--json', 'Print raw JSON output', false)
  .action(async (query, opts) => {
    const { runCatalog } = await load(import('./commands/catalog/catalog'));
    await runCatalog(query, camelKeys(opts));
  });

// refresh — re-fetch the catalog sources now (spec 016, #615)
prog
  .command('refresh')
  .describe('Force the server to re-fetch its catalog sources now (the index is otherwise cached for 24h)')
  .example('refresh                    # every source')
  .example('refresh --source myorg     # judge only one source')
  .option('--source', 'Only report this catalog source id')
  .option('--json', 'Print the result as JSON', false)
  .action(async (opts) => {
    const { runRefresh } = await load(import('./commands/refresh/refresh'));
    await runRefresh(camelKeys(opts));
  });

// doctor — measured diagnostics from this machine, the server and the host (spec 016)
prog
  .command('doctor')
  .describe('Check this machine, the server and (with --host) the host; print what to do about each problem')
  .example('doctor                                  # client + server checks')
  .example('doctor --host admin@203.0.113.10        # also host requirements and containers over SSH')
  .example('doctor --export hola-support.json       # review, then write a redacted support bundle')
  .option('--host', 'Also check the host over SSH, e.g. user@host')
  .option('--dir', 'Install directory on the host', '/opt/hola')
  .option('--json', 'Print the report as JSON', false)
  .option('--export', 'Write a redacted support bundle to this file after you review it')
  .option('--yes, -y', 'Write the support bundle without asking (required non-interactively)', false)
  .option('--force', 'Overwrite an existing support bundle file', false)
  .action(async (opts) => {
    const { runDoctor } = await load(import('./commands/doctor/doctor'));
    await runDoctor(camelKeys(opts));
  });

// source — manage catalog sources (the Homebrew-tap model)
prog
  .command('source <action> [id]')
  .describe('Manage catalog sources: add | list | update | rm')
  .example('source add acme --url https://raw.githubusercontent.com/acme/hola-apps/main/catalog.json')
  .example('source add acme --url <catalog.json> --registry ghcr.io --cred acme')
  .example('source add acme --url <catalog.json> --allow-registry ghcr.io/acme/*')
  .example('source list')
  .example('source update acme --allow-registry ghcr.io/acme/*')
  .example('source rm acme')
  .option('--id', 'Source id (alternative to the positional id)')
  .option('--name', 'Human-readable source name')
  .option('--url', 'URL of the source catalog.json')
  .option('--registry', 'Registry host for private packages (with --cred)')
  .option('--cred', 'Stored registry credential id (with --registry)')
  .option(
    '--allow-registry',
    'Registry glob to permit for this source (repeatable or comma-separated; e.g. ghcr.io/acme/*)',
  )
  // update-only: `--clear-allow-registry` is how you empty the list, since an
  // omitted --allow-registry means "leave it alone" (a patch, not a replace).
  .option('--clear-allow-registry', "On update: clear this source's allowed registries", false)
  .option('--enable', 'On update: re-enable a disabled source', false)
  .option('--disable', "On update: stop aggregating this source's apps", false)
  .option('--json', 'Print raw JSON output', false)
  .action(async (action, id, opts) => {
    const { runSource } = await load(import('./commands/source/source'));
    await runSource(action, camelKeys(opts), { args: id ? [id] : [] });
  });

// install — install a catalog app by id (draft from catalog → finalize → deploy)
// Note: the app version is `--app-version`, not `--version` — the latter is sade's
// global flag (prints the CLI version), so it can never reach this handler. You can
// also pin a version inline as `hola install <appId>@<version>`.
prog
  .command('install <appId>')
  .describe('Install a catalog app, or a package by OCI reference: draft → validate → finalize → deploy → watch')
  .example('install uptime-kuma@1.2.1')
  .example('install ghcr.io/acme/hola-cms:0.1.0 --registry-cred acme')
  .example('install my-app --source acme --registry-cred acme   # catalog app whose image is private')
  .example('install hangar --channel rc --as hangar-beta')
  .example('install hangar@2.0.0-rc.2 --name hangar-beta     # channel implied: rc')
  .option('--app-version', 'App version to install (or use <appId>@<version>; default: latest)')
  .option('--name', 'Deployment name (default: the app id); sets the subdomain <name>.<base>')
  .option('--as', 'Alias of --name')
  .option('--channel', "Release channel to follow (default: stable, or the pinned version's channel)")
  .option('--set', 'Override an env var, KEY=VALUE (repeatable)')
  .option(
    '--profile',
    'Enable an optional Compose profile the app declares, e.g. elasticsearch (repeatable, or comma-separated)',
  )
  .option(
    '--grant',
    'Consent to a privileged capability contract the app declares, e.g. backup@1 (repeatable, or comma-separated)',
  )
  .option(
    '--accept-elevated',
    'Consent to an elevated container permission the app declares, e.g. privileged:gitea-runner (repeatable, or comma-separated)',
  )
  .option(
    '--restore-from',
    'Restore from an existing deployment of this app: a deployment id, or "latest" (refuses across two+ unrelated lineages)',
  )
  .option(
    '--no-restore',
    'Explicitly install with no restore (the default when no restore flag is given at all)',
    false,
  )
  .option('--restore-list', 'List restore candidates for this app and exit — installs nothing', false)
  // Deliberately DEFAULTLESS, unlike every other boolean flag here: `carryEnv`
  // is tri-state and a `false` default would collapse "not asked" into "no"
  // (#488). The `parseOpts()` handed to `prog.parse` at the bottom of this file
  // is what stops mri treating it as value-taking; don't add a default here.
  .option('--carry-env', "Carry the restore candidate's configuration (default: on when it has an environment record)")
  .option(
    '--no-carry-env',
    "Do not carry the restore candidate's configuration (needs --ack restore-env-not-carried)",
    false,
  )
  .option('--ack', 'Acknowledge a restore risk by code, e.g. restore-env-not-carried (repeatable, or comma-separated)')
  .option('--allow-multiple', 'Install a second instance of a single-instance app (needs a distinct --name)', false)
  .option(
    '--allow-superseded',
    'Install a version whose waived vulnerability a newer catalog version fixes (otherwise refused)',
    false,
  )
  .option(
    '--allow-exploited',
    'Operator only (manage:system): install a superseded version whose finding is known exploited; logged',
    false,
  )
  .option('--source', 'Catalog source id to install from (default: hola)')
  .option(
    '--registry-cred',
    "Stored registry credential id for the app's private image (catalog or OCI reference install)",
  )
  .option('--strict', 'Fail on validation warnings', false)
  .option('--refresh', 'Refresh the catalog before resolving the app and version', false)
  .option('--no-stream', 'Do not watch the deployment job', false)
  .option(
    '--no-generate-secrets',
    'Do not auto-fill empty secrets that have a generate recipe; fail validation instead',
    false,
  )
  .option('--json', 'Print the result as JSON', false)
  .action(async (appId, opts) => {
    const { runInstall } = await load(import('./commands/install/install'));
    await runInstall(appId, streamOpts(opts));
  });

// registry-cred — manage stored credentials for private OCI pulls
prog
  .command('registry-cred <action> [id]')
  .describe('Manage private registry credentials: add | list | rm')
  .example('registry-cred add --registry ghcr.io --username acme --token <PAT> --id acme')
  .example('registry-cred list')
  .example('registry-cred rm acme')
  .option('--id', 'Credential id (for add; generated when omitted)')
  .option('--registry', 'Registry host the credential authorizes, e.g. ghcr.io')
  .option('--username', 'Registry username')
  .option('--token', 'Registry token/password (e.g. a GHCR PAT with read:packages)')
  .option('--json', 'Print raw JSON output', false)
  .action(async (action, id, opts) => {
    const { runRegistryCred } = await load(import('./commands/registry/registry'));
    await runRegistryCred(action, camelKeys(opts), { args: id ? [id] : [] });
  });

// show — one deployment, including its bundle signature verdict (spec 013)
prog
  .command('show <deploymentId>')
  .describe('Show one deployment, including the signature verdict of its active release')
  .option('--json', 'Print raw JSON output', false)
  .action(async (deploymentId, opts) => {
    const { runShow } = await load(import('./commands/deployments/show'));
    await runShow(deploymentId, camelKeys(opts));
  });

// deployments — list installed deployments
prog
  .command('deployments')
  .describe('List deployments')
  .option('--status', 'Filter by status (running, stopped, error, …)')
  .option('--json', 'Print raw JSON output', false)
  .action(async (opts) => {
    const { runDeploymentsList } = await load(import('./commands/deployments/deployments'));
    await runDeploymentsList(camelKeys(opts));
  });

// logs — print recent logs for a deployment (or live-tail with --follow)
prog
  .command('logs <deploymentId>')
  .describe('Print recent logs for a deployment')
  .option('--follow, -f', 'Live-tail logs over SSE until Ctrl-C', false)
  .option('--json', 'Print raw JSON output', false)
  .action(async (deploymentId, opts) => {
    const { runDeploymentLogs } = await load(import('./commands/deployments/deployments'));
    await runDeploymentLogs(deploymentId, camelKeys(opts));
  });

// start / stop / restart — lifecycle actions on a deployment
prog
  .command('start <deploymentId>')
  .describe('Start a deployment')
  .option('--no-stream', 'Do not watch the action job', false)
  .option('--json', 'Print the result as JSON', false)
  .action(async (deploymentId, opts) => {
    const { runDeploymentAction } = await load(import('./commands/deployments/actions'));
    await runDeploymentAction('start', deploymentId, streamOpts(opts));
  });

prog
  .command('stop <deploymentId>')
  .describe('Stop a deployment')
  .option('--no-stream', 'Do not watch the action job', false)
  .option('--json', 'Print the result as JSON', false)
  .action(async (deploymentId, opts) => {
    const { runDeploymentAction } = await load(import('./commands/deployments/actions'));
    await runDeploymentAction('stop', deploymentId, streamOpts(opts));
  });

prog
  .command('restart <deploymentId>')
  .describe('Restart a deployment')
  .option('--no-stream', 'Do not watch the action job', false)
  .option('--json', 'Print the result as JSON', false)
  .action(async (deploymentId, opts) => {
    const { runDeploymentAction } = await load(import('./commands/deployments/actions'));
    await runDeploymentAction('restart', deploymentId, streamOpts(opts));
  });

// uninstall — remove a deployment (containers, data, auth) — destructive
prog
  .command('uninstall <deploymentId>')
  .describe('Uninstall a deployment: stop it and remove its containers, data, and auth')
  .option('--yes, -y', 'Skip the confirmation prompt (required without a terminal)', false)
  .option('--force', 'Remove the deployment even if its containers cannot be stopped (may orphan containers)', false)
  .option('--json', 'Print the result as JSON', false)
  .action(async (deploymentId, opts) => {
    const { runUninstall } = await load(import('./commands/deployments/actions'));
    await runUninstall(deploymentId, camelKeys(opts));
  });

// rollback — roll a deployment back to a previous release
prog
  .command('rollback <deploymentId>')
  .describe('Roll a deployment back to a previous release')
  .example('rollback gitea-ab12cd34                  # to the previous release')
  .example('rollback gitea-ab12cd34 --restore-data   # and restore its pre-upgrade data snapshot')
  .option('--to', 'Target release id (default: the previous release)')
  .option('--reason', 'Reason recorded with the rollback')
  .option(
    '--restore-data',
    'Also restore the pre-upgrade data snapshot taken when the target release was last active',
    false,
  )
  .option(
    '--image-only',
    'Roll back the containers only, even across a one-way (data-migrating) upgrade the server would otherwise refuse',
    false,
  )
  .option('--yes, -y', 'Skip the confirmation --restore-data asks for (required without a terminal)', false)
  .option('--no-stream', 'Do not watch the rollback job', false)
  .option('--json', 'Print the result as JSON', false)
  .action(async (deploymentId, opts) => {
    const { runRollback } = await load(import('./commands/deployments/actions'));
    await runRollback(deploymentId, streamOpts(opts));
  });

// upgrade — promote a deployment to a newer catalog version (carries env forward,
// runs the upgrade skip-guard + pre-upgrade snapshot)
prog
  .command('upgrade <deploymentId>')
  .describe('Upgrade a deployment to a newer catalog version')
  .example('upgrade guacamole-ab12cd34            # to the latest available version')
  .example('upgrade guacamole-ab12cd34 --app-version 2.0.0')
  .option('--app-version', 'Target catalog version (default: the latest available)')
  .option('--snapshot', 'Force a pre-upgrade data snapshot even if the target does not require one', false)
  .option('--grant', 'Consent to a provider role the new version adds, e.g. backup@1 (repeatable, or comma-separated)')
  .option('--decline-grant', 'Decline a provider role the new version adds (repeatable, or comma-separated)')
  .option(
    '--accept-elevated',
    'Consent to an elevated permission the new version adds, e.g. privileged:runner (repeatable)',
  )
  .option('--decline-elevated', 'Decline an elevated permission the new version adds (repeatable)')
  .option(
    '--allow-superseded',
    'Upgrade to an --app-version whose waived vulnerability a newer catalog version fixes (otherwise refused)',
    false,
  )
  .option(
    '--allow-exploited',
    'Operator only (manage:system): upgrade to a superseded version whose finding is known exploited; logged',
    false,
  )
  .option('--no-stream', 'Do not watch the upgrade job', false)
  .option('--json', 'Print the result as JSON', false)
  .action(async (deploymentId, opts) => {
    const { runUpgrade } = await load(import('./commands/deployments/actions'));
    await runUpgrade(deploymentId, streamOpts(opts));
  });

// grants — what a deployment holds, and administrator-only grant/revoke (spec 012)
prog
  .command('grants <action> <deploymentId> [grantId]')
  .describe("Show, grant or revoke a deployment's privileges: list | add | revoke")
  .example('grants list gitea-ab12cd34')
  .example('grants add gitea-ab12cd34 privileged:gitea-runner')
  .example('grants revoke backrest-ab12cd34 backup@1')
  .option('--yes, -y', 'Skip the confirmation revoke asks for (required without a terminal)', false)
  .option('--no-stream', 'Do not watch the restart job', false)
  .option('--json', 'Print the result as JSON', false)
  .action(async (action, deploymentId, grantId, opts) => {
    const { runGrants } = await load(import('./commands/deployments/grants'));
    await runGrants(action, deploymentId, grantId, streamOpts(opts));
  });

// config — view or edit a deployment's environment variables. Merge-by-key:
// --set upserts, --unset removes, and vars not mentioned are left untouched.
prog
  .command('config <deploymentId>')
  .describe("View or edit a deployment's environment variables")
  .example('config gitea-ab12cd34                                  # show current env')
  .example('config gitea-ab12cd34 --set LOG_LEVEL=debug            # upsert one var')
  .example('config gitea-ab12cd34 --set A=1 --set B=2 --unset OLD  # combined, one restart')
  .option('--set', 'Upsert a KEY=VALUE env var (repeatable)')
  .option('--unset', 'Remove an env var by key (repeatable)')
  .option('--no-stream', 'Do not watch the restart job', false)
  .option('--json', 'Print raw JSON output', false)
  .action(async (deploymentId, opts) => {
    const { runConfig } = await load(import('./commands/deployments/config'));
    await runConfig(deploymentId, streamOpts(opts));
  });

// channel — show or change the release channel a deployment follows (spec
// 005). With no [channel], prints what it follows and what it's running;
// with one, PATCHes it (metadata-only — no job, no restart).
prog
  .command('channel <deploymentId> [channel]')
  .describe('Show or change the release channel a deployment follows')
  .example('channel gitea-ab12cd34         # show')
  .example('channel gitea-ab12cd34 beta    # follow beta')
  .option('--json', 'Print raw JSON output', false)
  .action(async (deploymentId, channel, opts) => {
    const { runChannel } = await load(import('./commands/deployments/channel'));
    await runChannel(deploymentId, channel, camelKeys(opts));
  });

// profiles — show or change the optional Compose profiles an installed app
// runs (#702). With no flags, lists them; --enable/--disable send the complete
// new set and watch the job that applies it.
prog
  .command('profiles <deploymentId>')
  .describe(
    'Show or change the optional Compose profiles (services) an installed app runs (MCP connection profiles are `hola mcp profile`)',
  )
  .example('profiles open-webui-ab12cd34                    # show')
  .example('profiles open-webui-ab12cd34 --enable ollama    # turn the bundled Ollama on')
  .example('profiles open-webui-ab12cd34 --disable ollama --yes')
  .option('--enable', 'Turn on a profile the app declares (repeatable, or comma-separated)')
  .option(
    '--disable',
    'Turn off a profile; its services are stopped and removed, their data kept (repeatable, or comma-separated)',
  )
  .option('--yes', 'Skip the confirmation when turning a profile off on a running app', false)
  .option('--no-stream', 'Do not watch the job that applies the change', false)
  .option('--json', 'Print the result as JSON', false)
  .action(async (deploymentId, opts) => {
    const { runProfiles } = await load(import('./commands/deployments/profiles'));
    await runProfiles(deploymentId, streamOpts(opts));
  });

// mcp — the operator surface of MCP aggregation (spec 002, slice 05): status and switch, exposure, targets,
// connection profiles (an MCP client's access; NOT the Compose profiles `hola profiles` manages), tokens, audit.
prog
  .command('mcp <group> [action] [arg1] [arg2]')
  .describe(
    'MCP aggregation: status, enable, disable, exposure, reconcile, target, profile, token, binding, tools, audit, client-setup',
  )
  .example('mcp status')
  .example('mcp disable --yes      # with the host gate on, MCP is on until this turns it off')
  .example('mcp enable             # turn MCP back on, or record the choice when it is already on')
  .example('mcp target enable gitea-ab12cd34 api')
  .example('mcp profile create dev --name Developers      # a connection profile, not `hola profiles`')
  .example('mcp profile grant dev gitea-ab12cd34/api --tools search,read')
  .example('mcp token create laptop --profile dev --token-file ./mcp.token')
  .example('mcp tools list --token-file ./mcp.token')
  .option('--yes, -y', 'Skip the confirmation a destructive command asks for (required without a terminal)', false)
  .option('--name', 'Profile name (profile create | rename)')
  .option('--profile', 'Connection profile id (token create | binding add)')
  .option('--tools', 'Exact tool names to grant, comma-separated (profile grant)')
  .option('--all-tools', 'Grant every tool of the target (profile grant); needs --accept-all-tools-risk', false)
  .option('--accept-all-tools-risk', 'Acknowledge the all-tools risk; --yes does not', false)
  .option('--accept-public-exposure', 'Acknowledge public exposure (exposure public); --yes does not', false)
  .option('--all-declared', 'Consent to every declared endpoint waiting for consent (target enable)', false)
  .option(
    '--token-file',
    'Write a new token to this new file (token create | rotate), or read a credential from it or - (tools list)',
  )
  .option('--expires-in-days', 'Token lifetime in days (token create)')
  .option('--source', 'Audit source: control | decisions (audit)')
  .option('--limit', 'Audit page size, 1 to 500 (audit)')
  .option('--before', 'Audit: only entries before this RFC 3339 time')
  .option('--no-stream', 'Do not watch the restart job (target enable | disable)', false)
  .option('--json', 'Print the result as JSON', false)
  .action(async (group, action, arg1, arg2, opts) => {
    const { runMcp } = await load(import('./commands/mcp'));
    const { _, ...flags } = streamOpts(opts) as Record<string, unknown> & { _?: unknown[] };
    const words = [group, action, arg1, arg2, ...(Array.isArray(_) ? _ : [])].filter(
      (w): w is string => typeof w === 'string' && w !== '',
    );
    await runMcp(words, flags);
  });

// tailscale — opt-in private Tailscale ingress (spec 010), EXPERIMENTAL until
// real-tailnet validation runs (spec 015). The credential is
// read from a file or stdin ONLY; there is deliberately no flag that takes it
// as a value.
prog
  .command('tailscale <deploymentId>')
  .describe('[Experimental] Show private Tailscale ingress status and setup guidance')
  .example('tailscale omnigraph-ab12cd34')
  .option('--refresh', 'Bypass the 30-second status cache', false)
  .option('--json', 'Print raw JSON output', false)
  .action(async (deploymentId, opts) => {
    const { runTailscaleShow } = await load(import('./commands/deployments/tailscale'));
    await runTailscaleShow(deploymentId, camelKeys(opts));
  });

prog
  .command('tailscale enable <deploymentId>')
  .describe('[Experimental] Enable (or replace) private Tailscale ingress for a deployment')
  .example(
    'tailscale enable omnigraph-ab12cd34 --service svc:omnigraph --tag tag:hola-ingress --auth-key-file ./ts.key',
  )
  .example(
    'tailscale enable omnigraph-ab12cd34 --service svc:omnigraph --tag tag:hola-ingress --auth-key-stdin --yes < ./ts.key',
  )
  .example(
    'tailscale enable omnigraph-ab12cd34 --service svc:omnigraph --tag tag:hola-ingress --exposure tailscale-only --ack-tailscale-only --yes',
  )
  .option('--service', 'Tailscale Service name (svc:<name>)')
  .option('--tag', 'Tag the device joins with (tag:<name>)')
  .option('--backend', 'Backend as <service>:<port> (default: the app ingress service)')
  .option('--mode', 'https (default) or tcp')
  .option('--port', 'Port the Service listens on (default 443)')
  .option('--auth-key-file', 'Read the Tailscale credential from this file')
  .option('--auth-key-stdin', 'Read the Tailscale credential from standard input', false)
  .option('--ack-forward-auth', 'Acknowledge the private address bypasses forward-auth', false)
  .option(
    '--exposure',
    'both (default: normal address plus Tailscale) or tailscale-only (no public hostname; needs the ingress already connected)',
  )
  .option(
    '--ack-tailscale-only',
    'Acknowledge Tailscale-only leaves no other way in if the private address fails',
    false,
  )
  .option('--yes', 'Skip the restart confirmation', false)
  .option('--no-stream', 'Do not watch the restart job', false)
  .option('--json', 'Print the result as JSON', false)
  .action(async (deploymentId, opts) => {
    const { runTailscaleEnable } = await load(import('./commands/deployments/tailscale'));
    await runTailscaleEnable(deploymentId, streamOpts(opts));
  });

prog
  .command('tailscale login <deploymentId>')
  .describe('[Experimental] Supply a new Tailscale credential, leaving the setting unchanged')
  .example('tailscale login omnigraph-ab12cd34 --auth-key-file ./ts.key')
  .option('--auth-key-file', 'Read the Tailscale credential from this file')
  .option('--auth-key-stdin', 'Read the Tailscale credential from standard input', false)
  .option('--no-stream', 'Do not watch the restart job', false)
  .option('--json', 'Print the result as JSON', false)
  .action(async (deploymentId, opts) => {
    const { runTailscaleLogin } = await load(import('./commands/deployments/tailscale'));
    await runTailscaleLogin(deploymentId, streamOpts(opts));
  });

prog
  .command('tailscale disable <deploymentId>')
  .describe('[Experimental] Disable private Tailscale ingress for a deployment')
  .example('tailscale disable omnigraph-ab12cd34 --yes')
  .option('--yes', 'Skip the confirmation', false)
  .option('--no-stream', 'Do not watch the restart job', false)
  .option('--json', 'Print the result as JSON', false)
  .action(async (deploymentId, opts) => {
    const { runTailscaleDisable } = await load(import('./commands/deployments/tailscale'));
    await runTailscaleDisable(deploymentId, streamOpts(opts));
  });

// settings prerelease — the dashboard-wide gate that shows pre-release
// (beta, rc) catalog channels in discovery chrome (spec 005). Never changes
// what channel an installed copy follows — see `hola channel`.
prog
  .command('settings prerelease [value]')
  .describe('Show or set whether pre-release catalog channels are shown in discovery chrome')
  .example('settings prerelease       # show')
  .example('settings prerelease on')
  .option('--json', 'Print raw JSON output', false)
  .action(async (value, opts) => {
    const { runSettingsPrerelease } = await load(import('./commands/settings/prerelease'));
    await runSettingsPrerelease(value, camelKeys(opts));
  });

// app data push — bulk-load a local directory into a directory the app declares
// as pushable in its manifest (#409). rsync over SSH, so a re-push after local
// edits transfers only the delta. Multi-word so `app data pull` can join it later.
prog
  .command('app data push <deploymentId> [target] [localPath]')
  .describe('Push a local directory into an app data directory the app declares as pushable')
  .example('app data push calibre-web-ab12cd34 --list')
  .example('app data push calibre-web-ab12cd34 library ~/Calibre\\ Library --host user@server')
  .option('--list', 'List the push targets the app declares and exit', false)
  .option('--host', 'SSH target for the Hola server, e.g. user@server')
  .option('--dry-run', 'Print the plan without connecting', false)
  .option('--yes, -y', 'Skip the confirmation a mirror push requires', false)
  .option('--json', 'Print the result as JSON', false)
  .action(async (deploymentId, target, localPath, opts) => {
    const { runAppDataPush } = await load(import('./commands/deployments/data-push'));
    await runAppDataPush(deploymentId, target, localPath, camelKeys(opts));
  });

// app inspect / app sbom — what an app runs and what was found (spec 023)
prog
  .command('app inspect <appId>')
  .describe('Show a catalog version’s signature and supply-chain evidence before installing')
  .example('app inspect gitea')
  .example('app inspect gitea@1.4.1 --json')
  // Not `--version`: that is sade's global flag and never reaches a command (see `install`).
  .option('--app-version', 'Catalog version (or use <appId>@<version>; default latest)')
  .option('--source', 'Catalog source id (default hola)')
  .option('--channel', 'Release channel (default stable)')
  .option('--json', 'Print raw JSON output', false)
  .action(async (appId, opts) => {
    const { runAppInspect } = await load(import('./commands/app/inspect'));
    await runAppInspect(appId, camelKeys(opts));
  });

prog
  .command('app sbom <deploymentId>')
  .describe('Download the verified SBOM of one image an installed app runs')
  .example('app sbom gitea-ab12cd34 --image gitea/gitea:1.27.3@sha256:… --platform linux/amd64 -o gitea.spdx.json')
  .option('--image', 'Image reference, as `hola show` lists it (required)')
  .option('--platform', 'Platform, e.g. linux/amd64 (required)')
  .option('-o, --output', 'Write to a file instead of stdout')
  .action(async (deploymentId, opts) => {
    const { runAppSbom } = await load(import('./commands/app/sbom'));
    await runAppSbom(deploymentId, camelKeys(opts));
  });

const SSH_ONLY_COMMANDS = new Set(['init', 'bootstrap', 'update', 'teardown', 'credentials']);

// Fallback banner when no args
if (process.argv.length <= 2) {
  // Minimal banner when no args. Lead with setup for first-time users, then the
  // day-to-day commands for an installed server.
  console.log('Hola CLI. New here? Set up a server: hola bootstrap --host user@vm');
  console.log('Installed? Try: hola catalog · hola install <app> · hola deployments');
} else {
  // Commands that talk to the API use a single saved credentials file when
  // neither HOLA_API_URL nor HOLA_TOKEN is set (spec 016, #620). Host-side
  // commands (SSH) never need it.
  if (!SSH_ONLY_COMMANDS.has(process.argv[2] ?? '')) {
    try {
      loadSavedCredentialsIntoEnv();
    } catch {
      // an unreadable file just means no saved credentials; the hint names it
    }
  }
  // `parseOpts()` classifies the tri-state `--carry-env` as a boolean without
  // giving it a default, which a `.option(…, false)` registration cannot do
  // (#488). See lib/opts.ts.
  prog.parse(process.argv, parseOpts());
}
