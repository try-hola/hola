// Explicit confirmation for destructive commands (spec 016, FR-010, #616).
//
// A destructive command must never look successful when it did nothing. Two
// cases used to: a prompt on a non-interactive input (a script or an agent) that
// defaulted to No, and an interactive "No" — both printed "Aborted." and exited
// 0. Now:
//   - `--yes`                         → proceed, no prompt;
//   - not a terminal, no `--yes`      → refuse, change nothing, exit non-zero;
//   - a terminal, operator says No    → "Aborted.", change nothing, exit non-zero.

import { clackPrompter, PromptCancelled, type Prompter } from '../install/prompter';

/** Thrown when a destructive command was run without a terminal and without `--yes`. */
export class ConfirmationRefused extends Error {}
/** Thrown when the operator declined (or cancelled) the confirmation. */
export class ConfirmationDeclined extends Error {
  constructor() {
    super('Aborted.');
  }
}

export interface ConfirmOptions {
  /** `--yes` was passed. */
  yes?: boolean;
  /** Verb phrase for the refusal, e.g. "uninstall gitea-ab12cd34". */
  action: string;
  /** The question asked on a terminal. */
  message: string;
  prompter?: Prompter;
  /** Defaults to whether both stdin and stdout are terminals. */
  isTTY?: boolean;
}

export function isInteractive(): boolean {
  return Boolean(process.stdin.isTTY && process.stdout.isTTY);
}

/**
 * Resolve when the destructive action may proceed; throw `ConfirmationRefused`
 * or `ConfirmationDeclined` otherwise. Callers report the error message and set
 * a non-zero exit code (see `reportConfirmationError`).
 */
export async function requireConfirmation(opts: ConfirmOptions): Promise<void> {
  if (opts.yes) return;
  const tty = opts.isTTY ?? isInteractive();
  if (!tty) {
    throw new ConfirmationRefused(`refusing to ${opts.action} non-interactively; pass --yes`);
  }
  const prompter = opts.prompter ?? clackPrompter();
  let answer: string;
  try {
    answer = await prompter.prompt({ key: 'confirm', type: 'confirm', message: opts.message, default: 'false' });
  } catch (err) {
    if (err instanceof PromptCancelled) throw new ConfirmationDeclined();
    throw err;
  }
  if (answer !== 'true') throw new ConfirmationDeclined();
}

/**
 * If `err` is a confirmation outcome, print it (as JSON on stderr under
 * `--json`), set exit code 1 and return true; otherwise return false.
 */
export function reportConfirmationError(err: unknown, json?: boolean): boolean {
  if (!(err instanceof ConfirmationRefused) && !(err instanceof ConfirmationDeclined)) return false;
  const code = err instanceof ConfirmationRefused ? 'CONFIRMATION_REQUIRED' : 'ABORTED';
  if (json) console.error(JSON.stringify({ error: { code, message: err.message } }));
  else console.error(err.message);
  process.exitCode = 1;
  return true;
}
