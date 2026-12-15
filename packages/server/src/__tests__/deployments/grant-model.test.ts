/**
 * The pure grant model (spec 012, US2 + US3): how a manifest declares elevated
 * permissions, how the validator and the deploy-time gate read that
 * declaration, and how an upgrade's grant delta is computed and applied.
 *
 * These are the decisions; `grant-lifecycle.test.ts` drives them end to end
 * through the deployment service.
 */

import { describe, test, expect } from 'bun:test';

import { validateComposeDocument } from '@hola/shared/compose-validate';
import { coerceManifestSecurity, declaredPrivilegedServices } from '../../services/core/manifest-security';
import {
  assertElevatedGranted,
  declaredElevatedGrants,
  ElevatedGrantMissingError,
  heldElevated,
  missingElevatedConsents,
  privilegedServices,
  unknownElevatedConsents,
} from '../../services/core/elevated-grants';
import {
  applyUpgradeGrants,
  computeGrantDelta,
  LEGACY_APPS_DATA_GRANT,
  unansweredAdded,
  unknownAnswers,
} from '../../services/core/grant-lifecycle';
import type { AppSecurityConfig } from '@hola/shared';

const RUNNER_COMPOSE = `
services:
  app:
    image: gitea/gitea:1.22
  runner:
    image: docker:27-dind
    privileged: true
`;

const PRIVILEGED_RUNNER: AppSecurityConfig = {
  elevated: [{ type: 'privileged', reason: 'Runs CI jobs in Docker-in-Docker.', services: ['runner'] }],
};

describe('manifest declaration of privileged services', () => {
  test('a privileged entry must name the services it applies to', () => {
    expect(coerceManifestSecurity({ elevated: [{ type: 'privileged', reason: 'dind' }] })).toBeUndefined();
    expect(coerceManifestSecurity({ elevated: [{ type: 'privileged', reason: 'dind', services: [] }] })).toBeUndefined();
    expect(coerceManifestSecurity({ elevated: [{ type: 'privileged', reason: 'dind', services: ['runner'] }] })).toEqual({
      elevated: [{ type: 'privileged', reason: 'dind', services: ['runner'] }],
    });
  });

  test('invalid service names are dropped and a service is claimed by one entry only', () => {
    const out = coerceManifestSecurity({
      elevated: [
        { type: 'privileged', reason: 'first', services: ['runner', '../etc', 7, 'runner'] },
        { type: 'privileged', reason: 'second', services: ['runner', 'builder'] },
      ],
    });
    expect(out).toEqual({
      elevated: [
        { type: 'privileged', reason: 'first', services: ['runner'] },
        { type: 'privileged', reason: 'second', services: ['builder'] },
      ],
    });
    expect(declaredPrivilegedServices(out)).toEqual(['runner', 'builder']);
  });
});

describe('validator: privileged must be declared', () => {
  test('without a declaration list the old warning stands (back-compat for callers with no manifest)', () => {
    const issues = validateComposeDocument(RUNNER_COMPOSE);
    expect(issues.find((i) => i.code === 'PRIVILEGED_SERVICE')?.severity).toBe('warning');
    expect(issues.some((i) => i.code === 'PRIVILEGED_UNDECLARED')).toBe(false);
  });

  test('an undeclared privileged service is an error when the manifest declaration is known', () => {
    const issues = validateComposeDocument(RUNNER_COMPOSE, { declaredPrivilegedServices: [] });
    const err = issues.find((i) => i.code === 'PRIVILEGED_UNDECLARED');
    expect(err?.severity).toBe('error');
    expect(err?.path).toBe('services.runner.privileged');
  });

  test('a declared privileged service passes with the warning only', () => {
    const issues = validateComposeDocument(RUNNER_COMPOSE, { declaredPrivilegedServices: ['runner'] });
    expect(issues.filter((i) => i.severity === 'error')).toEqual([]);
    expect(issues.some((i) => i.code === 'PRIVILEGED_SERVICE')).toBe(true);
  });
});

describe('elevated grants', () => {
  test('escalation with no services applies to the ingress service; privileged applies per named service', () => {
    const declared = declaredElevatedGrants(
      { elevated: [{ type: 'allow-privilege-escalation', reason: 'sudo' }, ...PRIVILEGED_RUNNER.elevated] },
      'app',
    );
    expect(declared.map((d) => d.id)).toEqual(['allow-privilege-escalation:app', 'privileged:runner']);
    expect(declared.every((d) => d.impact.length > 0)).toBe(true);
  });

  test('consent answers a declaration: missing and unknown consents are both reported', () => {
    const declared = declaredElevatedGrants(PRIVILEGED_RUNNER, 'app');
    expect(missingElevatedConsents(declared, [])).toEqual(['privileged:runner']);
    expect(missingElevatedConsents(declared, ['privileged:runner'])).toEqual([]);
    expect(unknownElevatedConsents(declared, ['privileged:app'])).toEqual(['privileged:app']);
  });

  test('the deploy gate refuses a privileged service that is not declared, or declared but not held', () => {
    expect(privilegedServices(RUNNER_COMPOSE)).toEqual(['runner']);
    expect(() => assertElevatedGranted(RUNNER_COMPOSE, [], new Set(['privileged:runner']))).toThrow(ElevatedGrantMissingError);
    const declared = declaredElevatedGrants(PRIVILEGED_RUNNER, 'app');
    expect(() => assertElevatedGranted(RUNNER_COMPOSE, declared, new Set())).toThrow(/privileged:runner/);
    expect(assertElevatedGranted(RUNNER_COMPOSE, declared, new Set(['privileged:runner']))).toEqual({ escalationServices: [] });
  });

  test('escalation is dropped only for a declared AND held grant', () => {
    const declared = declaredElevatedGrants({ elevated: [{ type: 'allow-privilege-escalation', reason: 'sudo' }] }, 'app');
    const compose = 'services:\n  app:\n    image: nginx:1.27\n';
    expect(assertElevatedGranted(compose, declared, new Set()).escalationServices).toEqual([]);
    expect(assertElevatedGranted(compose, declared, new Set(['allow-privilege-escalation:app'])).escalationServices).toEqual(['app']);
  });

  test('a legacy record counts only while the release it was recorded for is running', () => {
    const record = {
      legacyElevated: { releaseId: 'r1', grants: [{ type: 'privileged' as const, service: 'runner' }], migratedAt: 'x' },
    };
    expect([...heldElevated(record, 'r1')]).toEqual(['privileged:runner']);
    expect([...heldElevated(record, 'r2')]).toEqual([]);
  });
});

describe('upgrade grant delta', () => {
  test('carried, added and removed provider and elevated grants', () => {
    const delta = computeGrantDelta(
      {
        grantedContracts: ['backup@1'],
        grantedElevated: [
          { id: 'privileged:old', type: 'privileged', service: 'old', reason: 'r', consentedAt: 'x' },
        ],
      },
      { provides: ['restore@1', 'backup@1'], security: PRIVILEGED_RUNNER, ingressService: 'app' },
    );
    expect(delta.carried.map((g) => g.id)).toEqual(['backup@1']);
    expect(delta.added.map((g) => g.id).sort()).toEqual(['privileged:runner', 'restore@1']);
    expect(delta.removed.map((g) => g.id)).toEqual(['privileged:old']);
  });

  test('legacy grants are never carried: the apps-data stamp and legacy elevated use are removed', () => {
    const delta = computeGrantDelta(
      {
        legacyGrantedPrivileges: ['apps-data'],
        legacyElevated: { releaseId: 'r1', grants: [{ type: 'privileged', service: 'runner' }], migratedAt: 'x' },
      },
      { provides: ['backup@1'], security: PRIVILEGED_RUNNER, ingressService: 'app' },
    );
    // Still needed by the target → asked again, not silently kept.
    expect(delta.added.map((g) => g.id).sort()).toEqual(['backup@1', 'privileged:runner']);
    expect(delta.carried).toEqual([]);
    expect(delta.removed.map((g) => g.id)).toEqual([LEGACY_APPS_DATA_GRANT]);
  });

  test('every added grant needs an answer; an answer must name an added grant', () => {
    const delta = computeGrantDelta({}, { provides: ['backup@1'], security: PRIVILEGED_RUNNER, ingressService: 'app' });
    expect(unansweredAdded(delta, {}).map((g) => g.id).sort()).toEqual(['backup@1', 'privileged:runner']);
    expect(unansweredAdded(delta, { grants: ['backup@1'], declinedElevated: ['privileged:runner'] })).toEqual([]);
    expect(unknownAnswers(delta, { grants: ['restore@1'] })).toEqual(['restore@1']);
  });

  test('applying the answers records consent, declines and drops in history', () => {
    const held = { grantedContracts: ['restore@1'] };
    const target = { provides: ['backup@1'], security: PRIVILEGED_RUNNER, ingressService: 'app' };
    const delta = computeGrantDelta(held, target);
    const applied = applyUpgradeGrants(held, target, delta, { grants: ['backup@1'], declinedElevated: ['privileged:runner'] }, {
      at: '2026-12-15T00:00:00.000Z',
      principal: 'admin@example.test',
      releaseId: 'r2',
    });
    expect(applied.grantedContracts).toEqual(['backup@1']);
    expect(applied.grantedElevated).toEqual([]);
    expect(applied.history.map((h) => `${h.action}:${h.grant}`).sort()).toEqual([
      'consented:backup@1',
      'declined:privileged:runner',
      'dropped:restore@1',
    ]);
    expect(applied.history.every((h) => h.principal === 'admin@example.test' && h.releaseId === 'r2')).toBe(true);
  });
});
