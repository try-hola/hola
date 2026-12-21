import { describe, it, expect } from 'vitest';
import { needsFallbackPoll } from '../../hooks/useDeploymentsApi';

// The list and detail hooks fall back to polling while this is true, so a
// "Waiting for SSO" indicator (#774) clears even when SSE is not driving it.
describe('needsFallbackPoll', () => {
  const waitingOn = { dependency: 'sso' as const, since: '2026-12-21T10:00:00.000Z', message: 'm' };

  it('polls while installing or updating', () => {
    expect(needsFallbackPoll({ status: 'installing' })).toBe(true);
    expect(needsFallbackPoll({ status: 'updating' })).toBe(true);
  });

  it('polls while queued work waits on SSO, whatever the status', () => {
    expect(needsFallbackPoll({ status: 'running', waitingOn })).toBe(true);
    expect(needsFallbackPoll({ status: 'stopped', waitingOn })).toBe(true);
  });

  it('does not poll a settled deployment, or before the first fetch', () => {
    expect(needsFallbackPoll({ status: 'running' })).toBe(false);
    expect(needsFallbackPoll({ status: 'error' })).toBe(false);
    expect(needsFallbackPoll(undefined)).toBe(false);
  });
});
