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
  captureGrantState,
  computeGrantDelta,
  LEGACY_APPS_DATA_GRANT,
  parsePromoteGrantRevert,
  planGrantRevert,
  sameGrantState,
  unansweredAdded,
  unknownAnswers,
  type GrantState,
  type PromoteGrantRevert,
} from '../../services/core/grant-lifecycle';
import { grantKindsFor } from '@hola/shared/contracts';
import type { AppSecurityConfig, GrantHistoryEntry } from '@hola/shared';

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

describe('reverting the grants of an upgrade that never started', () => {
  const ELEVATED = { id: 'privileged:runner', type: 'privileged' as const, service: 'runner', reason: 'dind', consentedAt: 't0', releaseId: 'r1' };
  const LEGACY = { releaseId: 'r1', grants: [{ type: 'privileged' as const, service: 'builder' }], migratedAt: 't0' };
  const HELD: GrantState = {
    grantedContracts: ['backup@1', 'container-logs@1'],
    grantedPrivileges: ['apps-data', 'container-logs'],
    legacyGrantedPrivileges: ['apps-data'],
    grantedElevated: [ELEVATED],
    legacyElevated: LEGACY,
  };
  const h = (action: GrantHistoryEntry['action'], grant: string): GrantHistoryEntry => ({ at: 't', action, grant });
  const revertOf = (held: GrantState, historyStart: number, historyMark: number): PromoteGrantRevert => ({ held: captureGrantState(held), historyStart, historyMark });

  test('a snapshot is a deep, JSON-safe copy in which an absent field stays absent', () => {
    const live: GrantState & { other?: string } = { grantedContracts: ['backup@1'], grantedElevated: [{ ...ELEVATED, consentedBy: undefined }], other: 'x' };
    const snap = captureGrantState(live);
    expect(snap).toEqual({ grantedContracts: ['backup@1'], grantedElevated: [ELEVATED] });
    expect(Object.keys(snap)).toEqual(['grantedContracts', 'grantedElevated']);
    expect('consentedBy' in snap.grantedElevated![0]).toBe(false);
    live.grantedContracts!.push('restore@1');
    expect(snap.grantedContracts).toEqual(['backup@1']);
    expect(JSON.parse(JSON.stringify(snap))).toEqual(snap);
    expect(sameGrantState(snap, { grantedContracts: ['backup@1'], grantedElevated: [ELEVATED] })).toBe(true);
    expect(sameGrantState(snap, { grantedContracts: [], grantedElevated: [ELEVATED] })).toBe(false);
  });

  test('a payload round-trips through JSON and parses back to the same grants', () => {
    const revert = revertOf(HELD, 2, 5);
    const parsed = parsePromoteGrantRevert(JSON.parse(JSON.stringify(revert)));
    expect(parsed).toEqual({ ok: true, value: revert });
    expect(parsePromoteGrantRevert({ held: {}, historyStart: 0, historyMark: 0 })).toEqual({ ok: true, value: { held: {}, historyStart: 0, historyMark: 0 } });
  });

  test('a malformed payload is refused whole', () => {
    const valid = revertOf(HELD, 0, 1);
    const bad: Array<[string, unknown]> = [
      ['not an object', 'held'],
      ['null', null],
      ['array', []],
      ['unknown top-level field', { ...valid, extra: 1 }],
      ['missing bounds', { held: valid.held }],
      ['negative bound', { ...valid, historyStart: -1 }],
      ['fractional bound', { ...valid, historyMark: 1.5 }],
      ['bounds out of order', { ...valid, historyStart: 2, historyMark: 1 }],
      ['held not an object', { ...valid, held: ['backup@1'] }],
      ['unknown grant field', { ...valid, held: { ...valid.held, grantedEverything: true } }],
      ['contracts not a list', { ...valid, held: { grantedContracts: 'backup@1' } }],
      ['empty contract ref', { ...valid, held: { grantedContracts: [''] } }],
      ['unknown privilege kind', { ...valid, held: { grantedPrivileges: ['docker-socket'] } }],
      ['unknown legacy kind', { ...valid, held: { legacyGrantedPrivileges: ['root'] } }],
      ['elevated record of unknown type', { ...valid, held: { grantedElevated: [{ ...ELEVATED, type: 'host-pid' }] } }],
      ['elevated id not matching type and service', { ...valid, held: { grantedElevated: [{ ...ELEVATED, id: 'privileged:other' }] } }],
      ['elevated record with an unknown key', { ...valid, held: { grantedElevated: [{ ...ELEVATED, devices: ['/dev/kvm'] }] } }],
      ['elevated record missing consentedAt', { ...valid, held: { grantedElevated: [{ ...ELEVATED, consentedAt: undefined }] } }],
      ['legacy record without a release', { ...valid, held: { legacyElevated: { ...LEGACY, releaseId: 7 } } }],
      ['legacy grant of unknown type', { ...valid, held: { legacyElevated: { ...LEGACY, grants: [{ type: 'cap-add', service: 'x' }] } } }],
    ];
    for (const [label, value] of bad) {
      const parsed = parsePromoteGrantRevert(value);
      if (parsed.ok) throw new Error(`accepted a malformed payload: ${label}`);
      expect(parsed.reason.length).toBeGreaterThan(0);
    }
  });

  test('with nothing changed since the promote, the snapshot is restored exactly', () => {
    const history = [h('consented', 'backup@1'), h('carried', 'backup@1'), h('dropped', 'privileged:runner'), h('dropped', LEGACY_APPS_DATA_GRANT)];
    // The upgrade's own drops (entries 1..3) are what the revert undoes, not removals to keep.
    const plan = planGrantRevert(revertOf(HELD, 1, 4), history, (refs) => grantKindsFor(refs));
    expect(plan).toEqual({ ok: true, value: { restored: captureGrantState(HELD), withheld: [] } });
  });

  test('a grant revoked after the promote is withheld; one granted again afterwards is restored', () => {
    const history = [
      h('carried', 'backup@1'),
      h('revoked', 'backup@1'),
      h('revoked', 'privileged:runner'),
      h('consented', 'privileged:runner'),
      h('revoked', 'container-logs@1'),
    ];
    const plan = planGrantRevert(revertOf(HELD, 0, 1), history, (refs) => grantKindsFor(refs));
    if (!plan.ok) throw new Error(plan.reason);
    expect(plan.value.withheld.sort()).toEqual(['backup@1', 'container-logs@1']);
    expect(plan.value.restored.grantedContracts).toBeUndefined();
    expect(plan.value.restored.grantedPrivileges).toBeUndefined();
    expect(plan.value.restored.grantedElevated).toEqual([ELEVATED]);
  });

  test('a revoke that interleaved with the promote itself still counts; the upgrade\'s own consent does not undo it', () => {
    const history = [h('revoked', 'privileged:runner'), h('consented', 'privileged:runner')];
    const plan = planGrantRevert(revertOf(HELD, 0, 2), history, (refs) => grantKindsFor(refs));
    if (!plan.ok) throw new Error(plan.reason);
    expect(plan.value.withheld).toEqual(['privileged:runner']);
    expect(plan.value.restored.grantedElevated).toBeUndefined();
  });

  test('withholding one provider role narrows the frozen privileges, never widens them', () => {
    const plan = planGrantRevert(revertOf(HELD, 0, 0), [h('revoked', 'container-logs@1')], () => ['apps-data', 'restore-staging']);
    if (!plan.ok) throw new Error(plan.reason);
    expect(plan.value.restored.grantedContracts).toEqual(['backup@1']);
    expect(plan.value.restored.grantedPrivileges).toEqual(['apps-data']);
  });

  test('legacy grants revoked after the promote are withheld too', () => {
    const history = [h('revoked', LEGACY_APPS_DATA_GRANT), h('revoked', 'legacy:privileged:builder')];
    const plan = planGrantRevert(revertOf(HELD, 0, 0), history, (refs) => grantKindsFor(refs));
    if (!plan.ok) throw new Error(plan.reason);
    expect(plan.value.withheld.sort()).toEqual([LEGACY_APPS_DATA_GRANT, 'legacy:privileged:builder']);
    expect(plan.value.restored.legacyGrantedPrivileges).toBeUndefined();
    expect(plan.value.restored.legacyElevated).toBeUndefined();
  });

  test('a history that no longer reaches the promote\'s mark is refused, not guessed at', () => {
    const plan = planGrantRevert(revertOf(HELD, 1, 3), [h('carried', 'backup@1')], (refs) => grantKindsFor(refs));
    expect(plan.ok).toBe(false);
  });
});
