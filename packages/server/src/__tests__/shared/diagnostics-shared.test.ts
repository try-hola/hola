/**
 * Diagnostics helpers (spec 016) — overallStatus and certificateStatus. Pure
 * @hola/shared helpers exercised from the server suite.
 */
import { describe, expect, it } from 'bun:test';

import { CERT_FAIL_DAYS, CERT_WARN_DAYS, certificateStatus, overallStatus } from '@hola/shared';

describe('overallStatus', () => {
  it('is unknown, never pass, when nothing was measured', () => {
    expect(overallStatus([])).toBe('unknown');
    expect(overallStatus([{ status: 'unknown' }, { status: 'unknown' }])).toBe('unknown');
  });

  it('is the worst status present (fail > warn > unknown > pass)', () => {
    expect(overallStatus([{ status: 'pass' }, { status: 'pass' }])).toBe('pass');
    expect(overallStatus([{ status: 'pass' }, { status: 'unknown' }])).toBe('unknown');
    expect(overallStatus([{ status: 'unknown' }, { status: 'warn' }])).toBe('warn');
    expect(overallStatus([{ status: 'warn' }, { status: 'fail' }, { status: 'pass' }])).toBe('fail');
  });
});

describe('certificateStatus', () => {
  it('uses the documented 21/7 day thresholds', () => {
    expect(CERT_WARN_DAYS).toBe(21);
    expect(CERT_FAIL_DAYS).toBe(7);
  });

  it('fails expired and nearly-expired certificates', () => {
    expect(certificateStatus(-1)).toBe('fail');
    expect(certificateStatus(0)).toBe('fail');
    expect(certificateStatus(6)).toBe('fail');
  });

  it('warns from 7 up to 21 days', () => {
    expect(certificateStatus(7)).toBe('warn');
    expect(certificateStatus(20)).toBe('warn');
  });

  it('passes at 21 days or more', () => {
    expect(certificateStatus(21)).toBe('pass');
    expect(certificateStatus(90)).toBe('pass');
  });

  it('is unknown when the certificate could not be read', () => {
    expect(certificateStatus(undefined)).toBe('unknown');
    expect(certificateStatus(Number.NaN)).toBe('unknown');
  });
});
