// `hola mcp <group> [action] [args…]` (spec 002, slice 05, contracts/mcp-cli.md): one command per control-plane
// operation, through `@hola/sdk`. A "connection profile" here is an MCP client's access profile; it is not
// `hola profiles <deploymentId>` (an app's Compose profiles).

import { HolaSdk } from '@hola/sdk';

import { runAudit } from './audit';
import { runBindingAdd, runBindingList, runBindingRemove } from './bindings';
import { runClientSetup } from './client-setup';
import { runDisable, runEnable, runExposure, runReconcile } from './provider';
import { runProfileCreate, runProfileDelete, runProfileGrant, runProfileList, runProfileRename, runProfileRevoke } from './profiles';
import { reportMcpError, usage, type McpContext, type McpInjected, type McpOptions } from './shared';
import { runStatus } from './status';
import { runTargetDisable, runTargetEnable, runTargetList } from './targets';
import { runTokenCreate, runTokenList, runTokenRevoke, runTokenRotate } from './tokens';
import { runToolsList, runToolsShow } from './tools';

export type { McpInjected, McpOptions } from './shared';

type Handler = (ctx: McpContext, args: string[]) => Promise<void>;

/** Every command, by the words that name it. A group with actions is `<group> <action>`. */
const COMMANDS: Record<string, Handler> = {
  status: (ctx) => runStatus(ctx),
  enable: (ctx) => runEnable(ctx),
  disable: (ctx) => runDisable(ctx),
  exposure: (ctx, a) => runExposure(ctx, a[0]),
  reconcile: (ctx) => runReconcile(ctx),
  'target list': (ctx) => runTargetList(ctx),
  'target enable': (ctx, a) => runTargetEnable(ctx, a[0], a.slice(1)),
  'target disable': (ctx, a) => runTargetDisable(ctx, a[0], a.slice(1)),
  'profile list': (ctx) => runProfileList(ctx),
  'profile create': (ctx, a) => runProfileCreate(ctx, a[0]),
  'profile rename': (ctx, a) => runProfileRename(ctx, a[0]),
  'profile grant': (ctx, a) => runProfileGrant(ctx, a[0], a[1]),
  'profile revoke': (ctx, a) => runProfileRevoke(ctx, a[0], a[1]),
  'profile delete': (ctx, a) => runProfileDelete(ctx, a[0]),
  'token list': (ctx) => runTokenList(ctx),
  'token create': (ctx, a) => runTokenCreate(ctx, a[0]),
  'token rotate': (ctx, a) => runTokenRotate(ctx, a[0]),
  'token revoke': (ctx, a) => runTokenRevoke(ctx, a[0]),
  'binding list': (ctx) => runBindingList(ctx),
  'binding add': (ctx, a) => runBindingAdd(ctx, a[0]),
  'binding remove': (ctx, a) => runBindingRemove(ctx, a[0]),
  'tools list': (ctx) => runToolsList(ctx),
  'tools show': (ctx) => runToolsShow(ctx),
  audit: (ctx) => runAudit(ctx),
  'client-setup': (ctx) => runClientSetup(ctx),
};

/** The command names the CLI registers (the parity test in `sdk-mcp.test.ts` compares them with the routes). */
export const MCP_COMMANDS: readonly string[] = Object.keys(COMMANDS);

const GROUPS = new Set(['target', 'profile', 'token', 'binding', 'tools']);

export const MCP_USAGE = [
  'Usage: hola mcp <command>',
  '  status | enable | disable | exposure private|public | reconcile',
  '  target list | target enable <deploymentId> (<endpointId>… | --all-declared) | target disable <deploymentId> [<endpointId>…]',
  '  profile list | create | rename | grant | revoke | delete   (connection profiles, not `hola profiles`)',
  '  token list | create | rotate | revoke',
  '  binding list | add | remove',
  '  tools list --token-file <path|-> | tools show',
  '  audit [--source control|decisions] [--limit N] | client-setup',
].join('\n');

/**
 * Run one `hola mcp` command. `words` are the positionals after `mcp` (group, action, arguments).
 * Every failure is reported through `reportMcpError` and sets exit code 1.
 */
export async function runMcp(words: string[], opts: McpOptions, injected: McpInjected = {}): Promise<void> {
  const json = opts.json === true;
  try {
    const [group, ...rest] = words;
    if (!group) throw usage(MCP_USAGE);
    let name = group;
    let args = rest;
    if (GROUPS.has(group)) {
      name = `${group} ${rest[0] ?? ''}`.trim();
      args = rest.slice(1);
    }
    const handler = Object.hasOwn(COMMANDS, name) ? COMMANDS[name] : undefined;
    if (!handler) throw usage(MCP_USAGE);
    const ctx: McpContext = {
      sdk: injected.sdk ?? new HolaSdk(),
      opts,
      injected,
      json,
      out: (line) => console.log(line),
      err: (line) => console.error(line),
    };
    await handler(ctx, args);
  } catch (err) {
    reportMcpError(err, json);
  }
}
