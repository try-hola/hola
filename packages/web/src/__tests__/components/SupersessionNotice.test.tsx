import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import { describe, it, expect, afterEach, vi } from 'vitest';
import type { SupersessionAssessment } from '@hola/shared';

import { SupersessionNotice } from '../../components/SupersessionNotice';

afterEach(() => cleanup());

const assessment = (over: Partial<SupersessionAssessment> = {}): SupersessionAssessment => ({
  status: 'superseded',
  version: '1.4.10',
  fixedVersion: '1.4.11',
  findings: [
    {
      id: 'CVE-2026-1000',
      repository: 'docker.io/example/app',
      reason: 'Pinned image.',
      issue: 'https://github.com/try-hola/apps/issues/1',
      exploited: null,
    },
  ],
  assessedAt: '2026-12-23T00:00:00Z',
  ...over,
});

describe('SupersessionNotice (spec 024)', () => {
  it('renders nothing without an assessment', () => {
    const { container } = render(<SupersessionNotice assessment={undefined} kind="install" />);
    expect(container.innerHTML).toBe('');
  });

  it('install: names versions, finding, issue and the unrecorded KEV status; the checkbox reports the acknowledgement', () => {
    const onAck = vi.fn();
    render(<SupersessionNotice assessment={assessment()} kind="install" acknowledged={false} onAcknowledge={onAck} />);
    expect(screen.getByText('1.4.10 has a waived vulnerability that 1.4.11 fixes.')).toBeTruthy();
    expect(screen.getByText(/CVE-2026-1000 \(docker\.io\/example\/app\) — waived: Pinned image\./)).toBeTruthy();
    expect(screen.getByText('tracking issue').getAttribute('href')).toBe('https://github.com/try-hola/apps/issues/1');
    expect(screen.getByText('Known-exploited status was not recorded for these versions.')).toBeTruthy();
    expect(screen.queryByText(/not exploited/i)).toBeNull();
    fireEvent.click(screen.getByTestId('supersession-acknowledge'));
    expect(onAck).toHaveBeenCalledWith(true);
  });

  it('known exploited offers the operator override', () => {
    render(
      <SupersessionNotice
        assessment={assessment({
          status: 'superseded-exploited',
          findings: [{ ...assessment().findings[0]!, exploited: true }],
          kev: { catalogVersion: '2026.12.20', dateReleased: '2026-12-20T00:00:00Z', stale: true },
        })}
        kind="install"
        onAcknowledge={() => undefined}
      />,
    );
    expect(screen.getByTestId('supersession-notice').getAttribute('data-status')).toBe('superseded-exploited');
    expect(screen.getByText(/Operator override/)).toBeTruthy();
    expect(screen.getByText(/more than 30 days old/)).toBeTruthy();
  });

  it('rollback dialog and post-rollback wording', () => {
    render(<SupersessionNotice assessment={assessment()} kind="rollback-target" />);
    expect(screen.getByText(/Rolling back onto 1\.4\.10 — a warning, not a refusal\./)).toBeTruthy();
    expect(screen.queryByTestId('supersession-acknowledge')).toBeNull();
    cleanup();
    render(<SupersessionNotice assessment={assessment()} kind="rollback" />);
    expect(screen.getByText(/Rolled back onto 1\.4\.10/)).toBeTruthy();
  });

  it('installed (rule 3) wording says nothing is updated automatically', () => {
    render(<SupersessionNotice assessment={assessment()} kind="installed" />);
    expect(screen.getByText('Update 1.4.11 fixes a waived vulnerability in the installed 1.4.10.')).toBeTruthy();
    expect(screen.getByText('Nothing is updated automatically.')).toBeTruthy();
  });
});
