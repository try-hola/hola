// Shared plumbing of the `hola mcp …` commands (spec 002, slice 05, contracts/mcp-cli.md): options,
// injection points for tests, error reporting, confirmation and plain-text tables.

import { HolaApiError, HolaSdk } from '@hola/sdk';

import type { Prompter } from '../../install/prompter';
import { reportConfirmationError, requireConfirmation } from '../../lib/confirm';
import { JobOutcomeUnknownError, printJsonError, reportDeployError } from '../../lib/deploy-flow';
import { redactForDisplay } from '../../lib/redact';

export interface McpOptions {
  json?: boolean;
  yes?: boolean;
  noStream?: boolean;
  name?: string;
  profile?: string;
  tools?: string | string[];
  allTools?: boolean;
  acceptAllToolsRisk?: boolean;
  acceptPublicExposure?: boolean;
  allDeclared?: boolean;
  /** A path, or `-` for standard input. sade/mri drops a bare `-` after the flag and yields `true`; that means standard input. */
  tokenFile?: string | boolean;
  expiresInDays?: number | string;
  source?: string;
  limit?: number | string;
  before?: string;
}

/** The deliberate place a token may be written: one sink, written once, by create and rotate only. */
export interface TokenSink {
  write(text: string): Promise<void>;
}

export interface McpInjected {
  sdk?: HolaSdk;
  prompter?: Prompter;
  /** Whether a human can answer a prompt. Defaults to stdin and stdout both being terminals. */
  isTTY?: boolean;
  /** Where the one-time token goes (default: standard output). */
  stdout?: TokenSink;
  /** Reads standard input to the end (default: the process's stdin). */
  readStdin?: () => Promise<string>;
  now?: () => Date;
}

export interface McpContext {
  sdk: HolaSdk;
  opts: McpOptions;
  injected: McpInjected;
  json: boolean;
  out(line: string): void;
  err(line: string): void;
}

/** A failure the CLI itself decided (not the server): usage, refusals before any request, file problems. */
export class McpCliError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly action?: string,
  ) {
    super(message);
  }
}

export const usage = (message: string): McpCliError => new McpCliError('USAGE', message);

/**
 * Report a failure and set exit code 1. A confirmation outcome follows `reportConfirmationError`;
 * under `--json` everything else is one error document on stdout (`printJsonError`), in text mode it
 * is stderr only. Messages are redacted, so a credential that reached one never prints.
 */
export function reportMcpError(err: unknown, json: boolean): void {
  if (reportConfirmationError(err, json)) return;
  // A followed job whose outcome could not be learned (hola#790) is not a failure: the same
  // report, code and exit status as every other command that follows a job.
  if (err instanceof JobOutcomeUnknownError) {
    reportDeployError(err, { json });
    return;
  }
  process.exitCode = 1;
  const message = redactForDisplay(err instanceof Error ? err.message : String(err));
  let code: string | undefined;
  let action: string | undefined;
  let reason: string | undefined;
  let status: number | undefined;
  let requestId: string | undefined;
  if (err instanceof McpCliError) {
    code = err.code;
    action = err.action;
  } else if (err instanceof HolaApiError) {
    code = err.code;
    action = err.action;
    reason = err.reason;
    status = err.status;
    requestId = err.requestId;
  }
  if (json) {
    printJsonError({
      ...(status !== undefined ? { status } : {}),
      ...(code ? { code } : {}),
      message,
      ...(requestId ? { requestId } : {}),
      ...(action ? { action: redactForDisplay(action) } : {}),
      ...(reason ? { reason: redactForDisplay(reason) } : {}),
    });
    return;
  }
  console.error(code ? `Failed [${code}]: ${message}` : `Failed: ${message}`);
  if (reason) console.error(`Reason: ${redactForDisplay(reason)}`);
  if (action) console.error(`Hint: ${redactForDisplay(action)}`);
  if (requestId) console.error(`Request id: ${requestId}`);
}

/** Ask for (or require `--yes` to skip) confirmation of a destructive action. */
export async function confirmDestructive(ctx: McpContext, action: string, message: string): Promise<void> {
  await requireConfirmation({
    yes: ctx.opts.yes,
    action,
    message,
    prompter: ctx.injected.prompter,
    isTTY: ctx.injected.isTTY,
  });
}

/** Print a JSON document (one, on stdout) or the text lines. */
export function emit(ctx: McpContext, document: unknown, text: () => string[]): void {
  if (ctx.json) {
    ctx.out(JSON.stringify(document, null, 2));
    return;
  }
  for (const line of text()) ctx.out(line);
}

/** Columns padded to the widest cell, two spaces apart; the first row is the header. */
export function table(rows: string[][]): string[] {
  if (rows.length === 0) return [];
  const widths = rows[0]!.map((_, i) => Math.max(...rows.map((r) => (r[i] ?? '').length)));
  return rows.map((r) =>
    r
      .map((cell, i) => (i === r.length - 1 ? cell : cell.padEnd(widths[i]!)))
      .join('  ')
      .trimEnd(),
  );
}

/** A positive whole number from a flag value that may arrive as a number or a numeric string. */
export function wholeNumber(raw: unknown, flag: string, max?: number): number {
  const n =
    typeof raw === 'number'
      ? raw
      : typeof raw === 'string' && /^\d+$/.test(raw.trim())
        ? Number(raw.trim())
        : Number.NaN;
  if (!Number.isInteger(n) || n < 1 || (max !== undefined && n > max)) {
    throw usage(`${flag} must be a whole number${max !== undefined ? ` from 1 to ${max}` : ' of at least 1'}.`);
  }
  return n;
}

export const requireArg = (value: string | undefined, what: string, example: string): string => {
  if (!value) throw usage(`Usage: ${example} (missing ${what}).`);
  return value;
};
