import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  ConfirmationDeclined,
  ConfirmationRefused,
  reportConfirmationError,
  requireConfirmation,
} from '../lib/confirm';
import { PromptCancelled, type Prompter } from '../install/prompter';

const answering = (a: string): Prompter => ({ prompt: vi.fn(async () => a), note: vi.fn() });

describe('requireConfirmation (spec 016, #616)', () => {
  let errs: string[];
  beforeEach(() => {
    process.exitCode = 0;
    errs = [];
    vi.spyOn(console, 'error').mockImplementation((m?: unknown) => { errs.push(String(m)); });
  });
  afterEach(() => { vi.restoreAllMocks(); process.exitCode = 0; });

  it('proceeds without prompting when --yes is passed, even without a terminal', async () => {
    const prompter = answering('false');
    await expect(requireConfirmation({ yes: true, action: 'uninstall x', message: '?', prompter, isTTY: false })).resolves.toBeUndefined();
    expect(prompter.prompt).not.toHaveBeenCalled();
  });

  it('refuses non-interactively without --yes, never prompting', async () => {
    const prompter = answering('true');
    const p = requireConfirmation({ action: 'uninstall gitea-1', message: '?', prompter, isTTY: false });
    await expect(p).rejects.toBeInstanceOf(ConfirmationRefused);
    await expect(p).rejects.toThrow('refusing to uninstall gitea-1 non-interactively; pass --yes');
    expect(prompter.prompt).not.toHaveBeenCalled();
  });

  it('proceeds on an interactive yes', async () => {
    await expect(requireConfirmation({ action: 'a', message: '?', prompter: answering('true'), isTTY: true })).resolves.toBeUndefined();
  });

  it('declines on an interactive no or Ctrl-C', async () => {
    await expect(requireConfirmation({ action: 'a', message: '?', prompter: answering('false'), isTTY: true })).rejects.toBeInstanceOf(ConfirmationDeclined);
    const cancelling: Prompter = { prompt: vi.fn(async () => { throw new PromptCancelled(); }), note: vi.fn() };
    await expect(requireConfirmation({ action: 'a', message: '?', prompter: cancelling, isTTY: true })).rejects.toBeInstanceOf(ConfirmationDeclined);
  });

  it('reports a confirmation outcome with exit code 1 (text and JSON)', () => {
    expect(reportConfirmationError(new ConfirmationDeclined())).toBe(true);
    expect(process.exitCode).toBe(1);
    expect(errs).toContain('Aborted.');
    process.exitCode = 0;
    expect(reportConfirmationError(new ConfirmationRefused('refusing to x non-interactively; pass --yes'), true)).toBe(true);
    expect(process.exitCode).toBe(1);
    expect(JSON.parse(errs[errs.length - 1]).error.code).toBe('CONFIRMATION_REQUIRED');
    expect(reportConfirmationError(new Error('other'))).toBe(false);
  });
});
