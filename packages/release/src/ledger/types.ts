/**
 * Ledger types and the fixed task/gate catalogue (spec 011, data-model.md section 1).
 *
 * CATALOGUE is copied verbatim from specs/011-launch-baseline-qualification/plan-of-record.md.
 * Do not edit titles, anchors or gate mapping here without updating the plan of record.
 */

export const STATUSES = ['Not started', 'In progress', 'In review', 'Verified', 'Deferred'] as const;
export type Status = (typeof STATUSES)[number];

export const GROUPS = [
  'security-trust',
  'reliability-release',
  'first-time-ux',
  'catalog',
  'docs-governance',
  'marketing-community',
] as const;
export type Group = (typeof GROUPS)[number];

export type Priority = 'P0' | 'P1';
export type EvidenceResult = 'pass' | 'fail' | 'skip' | 'blocked';

export type RiskClass = 'security' | 'data-loss';
export type RiskSeverity = 'critical' | 'high' | 'medium' | 'low';

/** Spec 022 R2: what is at stake if the item is wrong; critical/high may never be Deferred. */
export interface Risk {
  class: RiskClass;
  severity: RiskSeverity;
  issues: string[];
}

export interface EvidenceItem {
  ref: string;
  command: string;
  environment: string;
  result: EvidenceResult;
  counts?: { pass?: number; fail?: number; skip?: number };
  date: string;
  links?: string[];
  summary?: string;
  /** Spec 022 R3: the freeze-record fingerprint this evidence was produced against. */
  candidate?: string;
}

export interface Blocker {
  what: string;
  removableBy: string;
  since: string;
  open: boolean;
}

export interface Deferral {
  reason: string;
  approvedBy: string;
  approvedOn: string;
}

export interface Task {
  id: string;
  title: string;
  group: Group;
  priority: Priority;
  owner: string;
  status: Status;
  owningPrompt: string;
  contributingPrompts: string[];
  anchors: string[];
  gates: string[];
  evidence: EvidenceItem[];
  blockers: Blocker[];
  deferral?: Deferral;
  notes?: string;
  risk?: Risk;
}

export interface Gate {
  id: string;
  title: string;
  status: Status;
  tasks: string[];
  evidence: EvidenceItem[];
  blockers: Blocker[];
  deferral?: Deferral;
  risk?: Risk;
}

/**
 * A release requirement the owner added after the plan of record (for example "MCP is a supported
 * feature"). It has the shape of a gate without linked tasks, so the decision evaluates it the way
 * it evaluates a gate. Requirements are not part of the plan-of-record catalogue below; which
 * decision needs each one is set in docs/release/decisions.json.
 */
export interface Requirement {
  id: string;
  title: string;
  owner: string;
  status: Status;
  evidence: EvidenceItem[];
  blockers: Blocker[];
  deferral?: Deferral;
  risk?: Risk;
  notes?: string;
}

export interface Ledger {
  schemaVersion: 1;
  planOfRecord: { url: string; reviewed: string };
  statusVocabulary: Status[];
  tasks: Task[];
  gates: Gate[];
  /** Optional: requirements outside the catalogue, ids `R01`, `R02`, ... */
  requirements?: Requirement[];
}

export interface CatalogueTask {
  readonly id: string;
  readonly title: string;
  readonly group: Group;
  readonly priority: Priority;
  readonly owningPrompt: string;
  readonly contributingPrompts: readonly string[];
  readonly anchors: readonly string[];
  readonly gates: readonly string[];
}

export interface CatalogueGate {
  readonly id: string;
  readonly title: string;
  readonly tasks: readonly string[];
}

export interface PromptBatch {
  readonly prompt: string;
  readonly workstream: string;
  readonly tasks: readonly string[];
  readonly dependsOn: readonly string[];
}

export const CATALOGUE: { readonly tasks: readonly CatalogueTask[]; readonly gates: readonly CatalogueGate[] } =
  Object.freeze({
    tasks: Object.freeze([
      Object.freeze({
        id: '01',
        title:
          'Isolate app networks and platform services; direct app-to-app and auth database access denied unless explicitly authorized; preserve ingress, scoped provider APIs and migration safety.',
        group: 'security-trust',
        priority: 'P0',
        owningPrompt: '02',
        contributingPrompts: [],
        anchors: ['hola#480'],
        gates: ['G03', 'G04'],
      }),
      Object.freeze({
        id: '02',
        title:
          'Replace privileged-container warning with declared, narrowly scoped operator consent; Gitea runner and Running Man need explicit policy or safe alternatives.',
        group: 'security-trust',
        priority: 'P0',
        owningPrompt: '02',
        contributingPrompts: [],
        anchors: ['hola#522'],
        gates: ['G03', 'G04'],
      }),
      Object.freeze({
        id: '03',
        title:
          'Review, grant and revoke provider privileges at install/upgrade/runtime; no silent Backrest loss or privilege gain; reconcile legacy grants.',
        group: 'security-trust',
        priority: 'P0',
        owningPrompt: '02',
        contributingPrompts: [],
        anchors: ['hola#531', 'hola#500'],
        gates: ['G03', 'G04'],
      }),
      Object.freeze({
        id: '04',
        title:
          'Close secret exposure through app-visible .hola/env.json, backups, logs, non-admin API and admin-key cookies; opaque revocable server sessions; redaction.',
        group: 'security-trust',
        priority: 'P0',
        owningPrompt: '02',
        contributingPrompts: [],
        anchors: ['hola#478', 'hola#525', 'hola#438'],
        gates: ['G03'],
      }),
      Object.freeze({
        id: '05',
        title:
          'Sign CLI, Compose archives, platform images and official catalog OCI bundles; publish checksums, SBOMs, provenance, image scans and visible verification verdicts; define custom vs official trust.',
        group: 'security-trust',
        priority: 'P0',
        owningPrompt: '03',
        contributingPrompts: [],
        anchors: ['hola#527', 'hola#528', 'hola#552', 'hola#551'],
        gates: ['G05'],
      }),
      Object.freeze({
        id: '06',
        title:
          'Revalidate all 16 September findings against release candidate; real-host negative tests, no unresolved high-impact risks.',
        group: 'security-trust',
        priority: 'P0',
        owningPrompt: '08',
        contributingPrompts: [],
        anchors: [],
        gates: ['G03'],
      }),
      Object.freeze({
        id: '07',
        title:
          'Refuse unavailable versions before activation; qualify migration waypoints, required snapshots and data-aware rollback.',
        group: 'reliability-release',
        priority: 'P0',
        owningPrompt: '04',
        contributingPrompts: [],
        anchors: ['hola#562', 'hola#284', 'apps#45'],
        gates: ['G03', 'G08'],
      }),
      Object.freeze({
        id: '08',
        title:
          'Coordinate backup prepare/finalize with lifecycle locks; immutable release targets; atomic provider restore with original retained on failure.',
        group: 'reliability-release',
        priority: 'P0',
        owningPrompt: '04',
        contributingPrompts: [],
        anchors: ['hola#539', 'hola#540', 'hola#538'],
        gates: ['G03'],
      }),
      Object.freeze({
        id: '09',
        title:
          'Reconcile interrupted deployment state with Docker at startup; actionable retry/recovery, host reboot behavior.',
        group: 'reliability-release',
        priority: 'P0',
        owningPrompt: '04',
        contributingPrompts: [],
        anchors: ['hola#542', 'apps#134'],
        gates: ['G08'],
      }),
      Object.freeze({
        id: '10',
        title:
          'Handle full disk, pull hangs, bounded cancellation, queue recovery, storage preflight and safe retention.',
        group: 'reliability-release',
        priority: 'P0',
        owningPrompt: '04',
        contributingPrompts: [],
        anchors: ['hola#573', 'hola#413'],
        gates: ['G03'],
      }),
      Object.freeze({
        id: '11',
        title:
          'Demonstrate full replacement-host recovery of app data, state, secrets and authentication; solve/document backup provider bootstrap.',
        group: 'reliability-release',
        priority: 'P0',
        owningPrompt: '04',
        contributingPrompts: [],
        anchors: ['hola#499'],
        gates: ['G06'],
      }),
      Object.freeze({
        id: '12',
        title:
          'Enforce per-bundle version platform compatibility via minHolaVersion; unknown required capabilities fail closed, optional extras documented.',
        group: 'reliability-release',
        priority: 'P0',
        owningPrompt: '05',
        contributingPrompts: [],
        anchors: ['hola#417'],
        gates: ['G08'],
      }),
      Object.freeze({
        id: '13',
        title: 'Gate release on real-Docker, browser, bootstrap, update and recovery tests; eliminate flakes.',
        group: 'reliability-release',
        priority: 'P0',
        owningPrompt: '01',
        contributingPrompts: [],
        anchors: ['hola#244', 'hola#543', 'hola#532'],
        gates: ['G02'],
      }),
      Object.freeze({
        id: '14',
        title:
          'Validate real-tailnet V1–V10 plus SC-001/009, or explicitly mark experimental and exclude from supported claims.',
        group: 'reliability-release',
        priority: 'P0',
        owningPrompt: '05',
        contributingPrompts: [],
        anchors: ['hola#593'],
        gates: ['G09'],
      }),
      Object.freeze({
        id: '15',
        title:
          'Select and qualify a stable-channel public beta release; pin documented installs to tested artifacts and publish notes, rollback instructions and known limits.',
        group: 'reliability-release',
        priority: 'P0',
        owningPrompt: '01',
        contributingPrompts: ['10'],
        anchors: [],
        gates: ['G02'],
      }),
      Object.freeze({
        id: '16',
        title: 'Guided first install with up-front Docker, DNS/TLS, resource and port checks.',
        group: 'first-time-ux',
        priority: 'P1',
        owningPrompt: '06',
        contributingPrompts: [],
        anchors: [],
        gates: ['G01'],
      }),
      Object.freeze({
        id: '17',
        title: 'Validate LAN-only installation with trusted TLS and SSO, no public IP/port-forward requirement.',
        group: 'first-time-ux',
        priority: 'P1',
        owningPrompt: '06',
        contributingPrompts: [],
        anchors: ['hola#452'],
        gates: ['G01'],
      }),
      Object.freeze({
        id: '18',
        title:
          'CLI usability sweep: stale catalog, refresh, credentials hangs, missing logs and job error, noninteractive uninstall, correct credentials hints.',
        group: 'first-time-ux',
        priority: 'P1',
        owningPrompt: '06',
        contributingPrompts: [],
        anchors: ['hola#614', 'hola#615', 'hola#616', 'hola#617', 'hola#618', 'hola#619', 'hola#620'],
        gates: [],
      }),
      Object.freeze({
        id: '19',
        title: 'Dashboard navigation, states, accessibility, mobile, job progress, destructive confirmations.',
        group: 'first-time-ux',
        priority: 'P1',
        owningPrompt: '06',
        contributingPrompts: [],
        anchors: [],
        gates: [],
      }),
      Object.freeze({
        id: '20',
        title: 'Correct named instance/hostname resolution and schema/CLI multi-instance consistency.',
        group: 'first-time-ux',
        priority: 'P1',
        owningPrompt: '05',
        contributingPrompts: [],
        anchors: ['hola#624', 'hola#453', 'apps#148'],
        gates: [],
      }),
      Object.freeze({
        id: '21',
        title: 'Hola-branded Authentik sign-in, understandable SSO modes and recovery.',
        group: 'first-time-ux',
        priority: 'P1',
        owningPrompt: '06',
        contributingPrompts: [],
        anchors: ['hola#408'],
        gates: ['G08'],
      }),
      Object.freeze({
        id: '22',
        title: 'Add doctor/diagnostic export with secrets removed, actionable errors.',
        group: 'first-time-ux',
        priority: 'P1',
        owningPrompt: '06',
        contributingPrompts: [],
        anchors: [],
        gates: [],
      }),
      Object.freeze({
        id: '23',
        title:
          'Consolidated operational visibility: failed jobs, app health, backup coverage, certificates and updates.',
        group: 'first-time-ux',
        priority: 'P1',
        owningPrompt: '06',
        contributingPrompts: [],
        anchors: [],
        gates: [],
      }),
      Object.freeze({
        id: '24',
        title: 'Traefik dashboard opt-in, base-domain landing, resource defaults.',
        group: 'first-time-ux',
        priority: 'P1',
        owningPrompt: '06',
        contributingPrompts: [],
        anchors: ['hola#546', 'hola#603'],
        gates: [],
      }),
      Object.freeze({
        id: '25',
        title: 'Qualify large uploads and safe scoped timeout/body settings.',
        group: 'first-time-ux',
        priority: 'P1',
        owningPrompt: '05',
        contributingPrompts: [],
        anchors: ['hola#623'],
        gates: [],
      }),
      Object.freeze({
        id: '26',
        title:
          'Qualify each of the 22 official catalog entries: anonymous pulls, install, ingress, auth, persistence, updates, backup/restore, privileges, resources, architecture and docs; record not applicable and not tested explicitly.',
        group: 'catalog',
        priority: 'P1',
        owningPrompt: '07',
        contributingPrompts: [],
        anchors: [],
        gates: ['G07'],
      }),
      Object.freeze({
        id: '27',
        title:
          'Define qualification status Verified / Community / Experimental independent of stable/RC/beta version channels; never label untested apps verified.',
        group: 'catalog',
        priority: 'P1',
        owningPrompt: '07',
        contributingPrompts: [],
        anchors: [],
        gates: ['G07', 'G09'],
      }),
      Object.freeze({
        id: '28',
        title:
          'Flagship deep qualification: Gitea, Immich, Paperless-ngx, Mealie, Backrest, Homepage, Dozzle, Omnigraph; keep Omnigraph private-ingress demo contingent on real-tailnet validation.',
        group: 'catalog',
        priority: 'P1',
        owningPrompt: '07',
        contributingPrompts: [],
        anchors: [],
        gates: ['G07'],
      }),
      Object.freeze({
        id: '29',
        title:
          'Harden publishing: protected main with catalog regeneration exception, SHA-pinned actions, immutable release versions, public GHCR visibility, signed bundles; Renovate notify-only.',
        group: 'catalog',
        priority: 'P1',
        owningPrompt: '03',
        contributingPrompts: [],
        anchors: [],
        gates: ['G05'],
      }),
      Object.freeze({
        id: '30',
        title:
          'Reconcile stale app requests and build contributor packaging tutorial, manifest/schema reference, update and review checklist.',
        group: 'catalog',
        priority: 'P1',
        owningPrompt: '07',
        contributingPrompts: [],
        anchors: ['apps#25', 'apps#27', 'apps#28', 'apps#33', 'apps#34'],
        gates: ['G12'],
      }),
      Object.freeze({
        id: '31',
        title:
          'Reconcile README, operations, architecture, PRD, ADR statuses and Notion against actual release; distinguish manual platform backup from provider restore, native/forward-auth/LDAP coverage and experimental features.',
        group: 'docs-governance',
        priority: 'P1',
        owningPrompt: '08',
        contributingPrompts: [],
        anchors: [],
        gates: ['G09', 'G11'],
      }),
      Object.freeze({
        id: '32',
        title: 'Tested public quickstart independent of maintainer knowledge.',
        group: 'docs-governance',
        priority: 'P1',
        owningPrompt: '08',
        contributingPrompts: [],
        anchors: [],
        gates: ['G01'],
      }),
      Object.freeze({
        id: '33',
        title:
          'Supported host OS, CPU architecture, Docker/Compose, RAM, disk, DNS/TLS matrix; distinguish tested from theoretical.',
        group: 'docs-governance',
        priority: 'P1',
        owningPrompt: '08',
        contributingPrompts: [],
        anchors: [],
        gates: ['G09'],
      }),
      Object.freeze({
        id: '34',
        title:
          'Operator handbook: install, update, backup, restore, migrate, credential rotation, troubleshoot, uninstall.',
        group: 'docs-governance',
        priority: 'P1',
        owningPrompt: '08',
        contributingPrompts: [],
        anchors: [],
        gates: ['G12'],
      }),
      Object.freeze({
        id: '35',
        title:
          'Security model: trusted operator, Docker socket, app isolation, grants, trust policy, exposure and authentication limits.',
        group: 'docs-governance',
        priority: 'P1',
        owningPrompt: '08',
        contributingPrompts: [],
        anchors: [],
        gates: ['G12'],
      }),
      Object.freeze({
        id: '36',
        title:
          'Extension docs: OCI bundles, manifests, capability contracts, custom catalogs, CLI/SDK/API, only existing MCP capabilities.',
        group: 'docs-governance',
        priority: 'P1',
        owningPrompt: '08',
        contributingPrompts: [],
        anchors: [],
        gates: ['G12'],
      }),
      Object.freeze({
        id: '37',
        title: 'Release, support, security maintenance, changelog, prerelease and breaking-change policies.',
        group: 'docs-governance',
        priority: 'P1',
        owningPrompt: '08',
        contributingPrompts: [],
        anchors: [],
        gates: ['G12'],
      }),
      Object.freeze({
        id: '38',
        title:
          'Run Hangar governance checks across both repos; verify protected main, code review, dependency/secret scanning, private disclosure, CODEOWNERS, community policies.',
        group: 'docs-governance',
        priority: 'P1',
        owningPrompt: '01',
        contributingPrompts: ['03', '08'],
        anchors: ['hola#375'],
        gates: ['G12'],
      }),
      Object.freeze({
        id: '39',
        title:
          'Public content audit incl. history, logs, images and examples; redact secrets/private infrastructure details, rotate any confirmed exposed credentials, escalate destructive history rewrite for approval.',
        group: 'docs-governance',
        priority: 'P1',
        owningPrompt: '08',
        contributingPrompts: [],
        anchors: [],
        gates: ['G12'],
      }),
      Object.freeze({
        id: '40',
        title:
          'Refresh positioning around consolidated and integrated home lab rather than a Compose wrapper; update September announcement.',
        group: 'marketing-community',
        priority: 'P1',
        owningPrompt: '09',
        contributingPrompts: [],
        anchors: [],
        gates: ['G11'],
      }),
      Object.freeze({
        id: '41',
        title:
          'Finish minimal public website with release-specific install CTA, features, documentation, GitHub links and catalog preview generated from official catalog.',
        group: 'marketing-community',
        priority: 'P1',
        owningPrompt: '09',
        contributingPrompts: [],
        anchors: [],
        gates: ['G11'],
      }),
      Object.freeze({
        id: '42',
        title:
          'Create sanitized current screenshots, architecture diagram, short install GIF, 2–3 minute workflow demo, social assets and announcement copy.',
        group: 'marketing-community',
        priority: 'P1',
        owningPrompt: '09',
        contributingPrompts: [],
        anchors: [],
        gates: ['G11'],
      }),
      Object.freeze({
        id: '43',
        title:
          'Prepare article series: introduction, one front door, capability contracts, upgrade safety, agents/private MCP (conditional), app contribution.',
        group: 'marketing-community',
        priority: 'P1',
        owningPrompt: '09',
        contributingPrompts: [],
        anchors: [],
        gates: [],
      }),
      Object.freeze({
        id: '44',
        title:
          'Establish GitHub Discussions or a documented community channel, support and moderation workflow; defer Discord until demand.',
        group: 'marketing-community',
        priority: 'P1',
        owningPrompt: '09',
        contributingPrompts: [],
        anchors: [],
        gates: ['G12'],
      }),
      Object.freeze({
        id: '45',
        title:
          'Invitation-only preview with about 5–10 users across hardware/experience; observe unaided installation, collect feedback, fix blockers, requalify before announcing.',
        group: 'marketing-community',
        priority: 'P1',
        owningPrompt: '10',
        contributingPrompts: [],
        anchors: [],
        gates: ['G01', 'G10'],
      }),
    ]),
    gates: Object.freeze([
      Object.freeze({
        id: 'G01',
        title: 'An unfamiliar user installs Hola from public instructions and opens their first app without help.',
        tasks: ['16', '17', '32', '45'],
      }),
      Object.freeze({
        id: 'G02',
        title:
          'Designated release passes real-host Docker, browser, bootstrap/update and recovery qualification; exact build pinned.',
        tasks: ['13', '15'],
      }),
      Object.freeze({
        id: 'G03',
        title: 'No unresolved critical/high-impact security or data-loss issues in supported configurations.',
        tasks: ['01', '02', '03', '04', '06', '07', '08', '10'],
      }),
      Object.freeze({
        id: 'G04',
        title: 'App/control-plane boundaries and privilege grants validated with positive and negative tests.',
        tasks: ['01', '02', '03'],
      }),
      Object.freeze({
        id: 'G05',
        title:
          'Official release artifacts and bundles have verifiable provenance; tampering refused according to documented policy.',
        tasks: ['05', '29'],
      }),
      Object.freeze({
        id: 'G06',
        title: 'Replacement-host disaster recovery demonstrated, including backup provider and SSO/secret handling.',
        tasks: ['11'],
      }),
      Object.freeze({
        id: 'G07',
        title: 'Each advertised catalog entry meets published qualification status with dated evidence.',
        tasks: ['26', '27', '28'],
      }),
      Object.freeze({
        id: 'G08',
        title: 'Authentication, upgrades, rollback and uninstall work as documented, including interruption/failure.',
        tasks: ['07', '09', '12', '21'],
      }),
      Object.freeze({
        id: 'G09',
        title: 'Experimental/unsupported features and known limitations are clearly identified.',
        tasks: ['14', '27', '31', '33'],
      }),
      Object.freeze({
        id: 'G10',
        title:
          'External preview users have successfully installed and operated Hola; critical feedback resolved and retested.',
        tasks: ['45'],
      }),
      Object.freeze({
        id: 'G11',
        title: 'Website, release, README, catalog and announcement describe the same qualified product.',
        tasks: ['31', '40', '41', '42'],
      }),
      Object.freeze({
        id: 'G12',
        title: 'Support, contribution and private vulnerability reporting are ready.',
        tasks: ['30', '34', '35', '36', '37', '38', '39', '44'],
      }),
    ]),
  });

/** Prompt batches 01-10 (plan-of-record batch table, verbatim task lists and dependencies). */
export const PROMPT_BATCHES: readonly PromptBatch[] = Object.freeze([
  Object.freeze({
    prompt: '01',
    workstream: 'Launch baseline and qualification harness',
    tasks: ['13', '15', '38'],
    dependsOn: [],
  }),
  Object.freeze({
    prompt: '02',
    workstream: 'Network and privilege boundaries',
    tasks: ['01', '02', '03', '04'],
    dependsOn: ['01'],
  }),
  Object.freeze({
    prompt: '03',
    workstream: 'Artifact trust and publishing',
    tasks: ['05', '29', '38'],
    dependsOn: ['01', '02'],
  }),
  Object.freeze({
    prompt: '04',
    workstream: 'Safe lifecycle and host recovery',
    tasks: ['07', '08', '09', '10', '11'],
    dependsOn: ['01', '02'],
  }),
  Object.freeze({
    prompt: '05',
    workstream: 'Compatibility and ingress qualification',
    tasks: ['12', '14', '20', '25'],
    dependsOn: ['01', '02'],
  }),
  Object.freeze({
    prompt: '06',
    workstream: 'First-run and operational UX',
    tasks: ['16', '17', '18', '19', '21', '22', '23', '24'],
    dependsOn: ['01', '02', '04', '05'],
  }),
  Object.freeze({
    prompt: '07',
    workstream: 'Catalog qualification and contribution',
    tasks: ['26', '27', '28', '30'],
    dependsOn: ['01', '02', '03', '04', '05'],
  }),
  Object.freeze({
    prompt: '08',
    workstream: 'Docs, governance and final security regression',
    tasks: ['06', '31', '32', '33', '34', '35', '36', '37', '38', '39'],
    dependsOn: ['01', '02', '03', '04', '05', '06', '07'],
  }),
  Object.freeze({
    prompt: '09',
    workstream: 'Site, announcement and community',
    tasks: ['40', '41', '42', '43', '44'],
    dependsOn: ['01', '07', '08'],
  }),
  Object.freeze({
    prompt: '10',
    workstream: 'Preview, release and go/no-go',
    tasks: ['15', '45'],
    dependsOn: ['02', '03', '04', '05', '06', '07', '08', '09'],
  }),
]);
