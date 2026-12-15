import { fireEvent, screen } from '@testing-library/react';
import { expect } from 'vitest';

/**
 * Shared InstallWizard test helpers (hola#543).
 *
 * `clickNext` used to click Next and then `waitFor` the draft-save call count to grow, with
 * testing-library's default 1000 ms budget. Under a loaded combined run the transition can take
 * longer than that and the assertion failed with "expected 2 to be greater than 2". The call
 * count is the wrong thing to WAIT on: it is a side effect of the transition, not the
 * transition. This helper waits for the observable condition, the next step actually rendering,
 * and only then asserts the original condition, unchanged. `handleNext` saves the draft before it
 * advances, so once the step has changed the call count has necessarily grown.
 */

/** The slice of a drafts API mock the helper needs. */
export interface DraftsUpdateMock {
  update: { mock: { calls: unknown[] } };
}

/**
 * A render budget for a loaded machine, NOT a correctness wait: the assertion is about presence,
 * and 1000 ms is below the ~2.5 s a step takes under load (hola#543).
 */
export const STEP_RENDER_BUDGET_MS = 5000;

/** Wait until the wizard header reports `name` as the current step ("Step N — <name>"). */
export async function findStep(name: string): Promise<HTMLElement> {
  return screen.findByText((content) => content.trimEnd().endsWith(`— ${name}`), undefined, {
    timeout: STEP_RENDER_BUDGET_MS,
  });
}

/** Click Next, wait for `expectStep` to render, then assert the pre-advance draft save happened. */
export async function clickNext({ draftsApi, expectStep }: { draftsApi: DraftsUpdateMock; expectStep: string }): Promise<void> {
  const before = draftsApi.update.mock.calls.length;
  fireEvent.click(screen.getByRole('button', { name: /next/i }));
  await findStep(expectStep);
  expect(draftsApi.update.mock.calls.length).toBeGreaterThan(before);
}

/** The five steps after Configuration, in order, ending at Summary. */
export const STEPS_AFTER_CONFIGURATION = [
  'Compose Override',
  'Additional Files',
  'Advanced Options',
  'Validate & Preflight',
  'Summary & Confirm',
] as const;
