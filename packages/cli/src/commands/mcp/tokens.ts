// Connection tokens and the one deliberate secret output of the whole `hola mcp` tree (contracts/mcp-cli.md
// § The one-time token output). Nothing else prints a token; a failure after the server minted one revokes it.

import { constants } from 'node:fs';
import { open, unlink, type FileHandle } from 'node:fs/promises';

import type { McpTokenCreated, McpTokenMetadata } from '@hola/shared';

import { confirmDestructive, emit, McpCliError, requireArg, table, usage, wholeNumber, type McpContext, type TokenSink } from './shared';

const defaultSink: TokenSink = {
  write: (text) => new Promise<void>((resolve, reject) => process.stdout.write(text, (err) => (err ? reject(err) : resolve()))),
};

export async function runTokenList(ctx: McpContext): Promise<void> {
  const tokens = await ctx.sdk.mcp.tokens.list();
  emit(ctx, tokens, () => {
    if (tokens.length === 0) return ['No connection tokens. Create one with: hola mcp token create <name> --profile <id>'];
    return [
      ...table([['ID', 'NAME', 'PROFILE', 'STATE', 'EXPIRES', 'LAST USED'], ...tokens.map((t) => [t.id, t.name, t.profile, t.revokedReason ? `${t.state} (${t.revokedReason})` : t.state, t.expiresAt, t.lastUsedAt ?? 'never'])]),
      '',
      'Last used is recorded about every two minutes, not on every request.',
    ];
  });
}

/** Open the token file exclusively, mode 0600, before any request is made. */
async function openTokenFile(path: string): Promise<FileHandle> {
  try {
    const handle = await open(path, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, 0o600);
    await handle.chmod(0o600).catch(() => undefined);
    return handle;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EEXIST') {
      throw new McpCliError('TOKEN_FILE_EXISTS', `${path} already exists; Hola will not overwrite it.`, 'Choose a path that does not exist yet');
    }
    throw new McpCliError('TOKEN_FILE_UNWRITABLE', `Cannot create ${path}: ${(err as NodeJS.ErrnoException).code ?? 'write error'}.`);
  }
}

const metadataOf = (created: McpTokenCreated): McpTokenMetadata => {
  const { token: _token, ...metadata } = created;
  void _token;
  return metadata;
};

const describeMetadata = (m: McpTokenMetadata): string => `name ${m.name}, profile ${m.profile}, id ${m.id}, expires ${m.expiresAt}`;

/** Create or rotate: `make` performs the request. The token leaves this function by one route only. */
async function issue(ctx: McpContext, make: () => Promise<McpTokenCreated>, extraNote?: string): Promise<void> {
  const path = ctx.opts.tokenFile;
  if (path !== undefined && (typeof path !== 'string' || !path)) throw usage('--token-file needs a path that does not exist yet.');
  const file = typeof path === 'string' ? await openTokenFile(path) : undefined;
  let created: McpTokenCreated;
  try {
    created = await make();
  } catch (err) {
    if (file) {
      await file.close().catch(() => undefined);
      await unlink(path as string).catch(() => undefined);
    }
    throw err;
  }
  try {
    if (file) {
      await file.writeFile(`${created.token}\n`);
      await file.close();
    } else {
      const sink = ctx.injected.stdout ?? defaultSink;
      await sink.write(ctx.json ? `${JSON.stringify(created, null, 2)}\n` : `${created.token}\n`);
    }
  } catch (err) {
    // The server created a token that was never shown: take it back rather than leave it unreachable.
    if (file) {
      await file.close().catch(() => undefined);
      await unlink(path as string).catch(() => undefined);
    }
    let revoked = true;
    try {
      await ctx.sdk.mcp.tokens.revoke(created.id);
    } catch {
      revoked = false;
    }
    throw new McpCliError(
      'TOKEN_OUTPUT_FAILED',
      `The token could not be written (${(err as NodeJS.ErrnoException).code ?? 'write error'}), so it was ${revoked ? 'revoked' : 'NOT revoked'}.`,
      revoked ? 'Run the command again' : `Revoke it: hola mcp token revoke ${created.id}`,
    );
  }
  if (file) {
    const metadata = metadataOf(created);
    emit(ctx, metadata, () => [`Token ${created.id} created: ${describeMetadata(metadata)}.`]);
    ctx.err(`Token written to ${path}. Shown once; it cannot be shown again.`);
  } else if (!ctx.json) {
    ctx.err(`Token created: ${describeMetadata(metadataOf(created))}.`);
    ctx.err('Shown once. Store it now; it cannot be shown again.');
  }
  if (extraNote && (!ctx.json || file)) ctx.err(extraNote);
}

export async function runTokenCreate(ctx: McpContext, name: string | undefined): Promise<void> {
  const example = 'hola mcp token create <name> --profile <id> [--expires-in-days N] [--token-file <path>]';
  const tokenName = requireArg(name, 'token name', example);
  const profile = ctx.opts.profile;
  if (typeof profile !== 'string' || !profile) throw usage(`Usage: ${example} (missing --profile).`);
  const days = ctx.opts.expiresInDays === undefined ? undefined : wholeNumber(ctx.opts.expiresInDays, '--expires-in-days');
  await issue(ctx, () => ctx.sdk.mcp.tokens.create({ name: tokenName, profile, ...(days !== undefined ? { expiresInDays: days } : {}) }));
}

export async function runTokenRotate(ctx: McpContext, id: string | undefined): Promise<void> {
  const tokenId = requireArg(id, 'token id', 'hola mcp token rotate <id> [--token-file <path>]');
  await issue(ctx, () => ctx.sdk.mcp.tokens.rotate(tokenId), 'The old token stops working at once.');
}

export async function runTokenRevoke(ctx: McpContext, id: string | undefined): Promise<void> {
  const tokenId = requireArg(id, 'token id', 'hola mcp token revoke <id>');
  await confirmDestructive(ctx, `revoke token ${tokenId}`, `Revoke token ${tokenId}? Clients using it lose access at once.`);
  await ctx.sdk.mcp.tokens.revoke(tokenId);
  emit(ctx, { revoked: tokenId }, () => [`Revoked token ${tokenId}.`]);
}
