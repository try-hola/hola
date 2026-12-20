import { render, screen, cleanup } from '@testing-library/react';
import { describe, it, expect, afterEach } from 'vitest';
import type { DeploymentSignature } from '@hola/shared';

import { SignatureBadge } from '../../components/ui/SignatureBadge';
import { SIGNATURE_LABEL, signatureDetail } from '../../components/ui/signature-labels';

afterEach(cleanup);

const base = {
  reason: 'r',
  digest: 'sha256:' + 'a'.repeat(64),
  trustSource: 'official' as const,
  policy: 'optional' as const,
  fromCache: false,
  checkedAt: '2026-12-15T00:00:00.000Z',
  trustChanged: false,
};

function sig(over: Partial<Exclude<DeploymentSignature, { status: 'not-recorded' }>>): DeploymentSignature {
  return { ...base, status: 'verified', ...over } as DeploymentSignature;
}

describe('SignatureBadge (spec 013 vocabulary)', () => {
  it('renders each state with its fixed label', () => {
    for (const status of ['verified', 'unsigned', 'unverifiable'] as const) {
      render(<SignatureBadge signature={sig({ status })} />);
      expect(screen.getByText(SIGNATURE_LABEL[status])).toBeTruthy();
      cleanup();
    }
    render(<SignatureBadge signature={{ status: 'not-recorded' }} />);
    expect(screen.getByText('Signature not recorded')).toBeTruthy();
  });

  it('only `verified` ever says verified', () => {
    for (const status of ['unsigned', 'unverifiable'] as const) {
      const { container } = render(<SignatureBadge signature={sig({ status })} />);
      expect(container.textContent?.toLowerCase()).not.toContain('verified');
      cleanup();
    }
    const { container } = render(<SignatureBadge signature={{ status: 'not-recorded' }} />);
    expect(container.textContent?.toLowerCase()).not.toContain('verified');
  });

  it('`unverifiable` is neutral, never error-styled', () => {
    const { container } = render(<SignatureBadge signature={sig({ status: 'unverifiable' })} />);
    const pill = container.querySelector('[data-status="unverifiable"]')!;
    expect(pill.className).not.toMatch(/danger|error|red/);
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });

  it('shows the trust-changed warning only when trust changed', () => {
    render(<SignatureBadge signature={sig({ trustChanged: true })} />);
    expect(screen.getByText('Trust changed since recorded')).toBeTruthy();
    cleanup();
    render(<SignatureBadge signature={sig({ trustChanged: false })} />);
    expect(screen.queryByText('Trust changed since recorded')).toBeNull();
  });

  it('the detail names the trust root and cache provenance', () => {
    const text = signatureDetail(sig({ fromCache: true, trustSource: 'operator', trustDescription: 'key /k.pub' }));
    expect(text).toContain('operator-configured trust root (key /k.pub)');
    expect(text).toContain('persisted verification');
  });

  it('the detail reports the effective policy and where it came from', () => {
    expect(signatureDetail(sig({ policy: 'required', policySource: 'default' }))).toContain(
      'Policy: required (server default: HOLA_SIGNATURE_POLICY is unset).',
    );
    expect(signatureDetail(sig({ policy: 'optional', policySource: 'operator' }))).toContain(
      'Policy: optional (set by the operator in HOLA_SIGNATURE_POLICY).',
    );
    // A record written before the source was recorded says only the policy.
    expect(signatureDetail(sig({ policy: 'optional' }))).toContain('Policy: optional. Checked');
  });

  it('renders nothing without a signature', () => {
    const { container } = render(<SignatureBadge />);
    expect(container.textContent).toBe('');
  });
});
