import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import { describe, it, expect, afterEach, vi } from 'vitest';
import type { CatalogQualification } from '@hola/shared';

import { QualificationBadge } from '../../components/ui/QualificationBadge';
import { QUALIFICATION_LABEL } from '../../components/ui/qualification-labels';

afterEach(cleanup);

const q = (over: Partial<CatalogQualification> = {}): CatalogQualification => ({
  level: 'community',
  criteriaVersion: 1,
  assessedVersion: '2.1.4',
  assessedAt: '2026-12-15',
  assessedBy: 'registry-api',
  platform: null,
  limitations: [],
  evidenceUrl: 'https://github.com/try-hola/apps/blob/main/qualification/immich.json',
  ...over,
});

const pill = () => screen.getByTestId('qualification-badge').querySelector('summary') as HTMLElement;

describe('QualificationBadge (spec 017 vocabulary)', () => {
  it('renders each level with its fixed label and data-level', () => {
    for (const level of ['verified', 'community', 'experimental'] as const) {
      render(<QualificationBadge qualification={q({ level })} />);
      expect(pill().getAttribute('data-level')).toBe(level);
      expect(pill().textContent).toBe(QUALIFICATION_LABEL[level]);
      cleanup();
    }
    render(<QualificationBadge />);
    expect(pill().getAttribute('data-level')).toBe('none');
    expect(pill().textContent).toBe('Not assessed');
  });

  it('only a verified level ever says Verified; a lowered one says "previously verified"', () => {
    render(<QualificationBadge qualification={q({ declaredLevel: 'verified', invalidated: 'Verified at 2.1.3; bundle 2.1.4 has not been qualified' })} />);
    expect(pill().textContent).toBe('Community(previously verified)');
    expect(pill().textContent).not.toContain('Verified');
    expect(screen.getByText('Verified at 2.1.3; bundle 2.1.4 has not been qualified')).toBeTruthy();
    cleanup();
    for (const level of ['community', 'experimental'] as const) {
      const { container } = render(<QualificationBadge qualification={q({ level })} />);
      expect(container.textContent).not.toMatch(/\bVerified\b/);
      cleanup();
    }
  });

  it('counts limitations on Experimental and lists each with its severity and issue link', () => {
    render(
      <QualificationBadge
        qualification={q({
          level: 'experimental',
          limitations: [
            { summary: 'Backend dies on host boot', severity: 'blocking', issues: ['https://github.com/try-hola/apps/issues/134'] },
            { summary: 'SSO rollup', severity: 'informational', issues: [] },
          ],
        })}
      />
    );
    expect(pill().textContent).toBe('Experimental · 2 limitations');
    expect(screen.getByText('Blocking:')).toBeTruthy();
    expect(screen.getByText('Backend dies on host boot')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'apps#134' }).getAttribute('href')).toBe('https://github.com/try-hola/apps/issues/134');
  });

  it('shows the evidence: bundle, date, method and the record link', () => {
    render(<QualificationBadge qualification={q()} />);
    expect(screen.getByText('2.1.4')).toBeTruthy();
    expect(screen.getByText('2026-12-15')).toBeTruthy();
    expect(screen.getByText('registry check (no Hola host)')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Evidence' }).getAttribute('href')).toContain('/qualification/immich.json');
  });

  it('is a native disclosure whose clicks and keys never reach the card', () => {
    const onCardClick = vi.fn();
    const onCardKey = vi.fn();
    render(
      <div onClick={onCardClick} onKeyDown={onCardKey}>
        <QualificationBadge qualification={q()} />
      </div>
    );
    const details = screen.getByTestId('qualification-badge') as HTMLDetailsElement;
    expect(details.tagName).toBe('DETAILS');
    fireEvent.click(pill());
    fireEvent.keyDown(pill(), { key: 'Enter' });
    expect(onCardClick).not.toHaveBeenCalled();
    expect(onCardKey).not.toHaveBeenCalled();
  });
});
