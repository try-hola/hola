/** External preview outcome record (spec 022, data-model.md section 4). Anonymous: categories only. */

export const HARDWARE = ['x86_64-mini-pc', 'x86_64-server', 'arm64-sbc', 'vm', 'other'] as const;
export const EXPERIENCE = ['new', 'intermediate', 'experienced'] as const;
export const OUTCOMES = ['pass', 'fail', 'assisted', 'not-attempted'] as const;
export const STEPS = ['install', 'firstApp', 'update', 'backup'] as const;
export const SEVERITIES = ['critical', 'major', 'minor'] as const;

export type Outcome = (typeof OUTCOMES)[number];
export type Step = (typeof STEPS)[number];

export interface PreviewAuthorization {
  approvedBy: string;
  approvedOn: string;
  channel: string;
  minParticipants: number;
  maxParticipants: number;
}

export interface Participant {
  id: string;
  hardware: (typeof HARDWARE)[number];
  experience: (typeof EXPERIENCE)[number];
  os: string;
  consent: { given: string; withdrawn: string | null };
  steps: Record<Step, Outcome>;
  diagnostics: 'none' | 'shared-sanitized';
}

export interface PreviewIssue {
  id: string;
  severity: (typeof SEVERITIES)[number];
  links: string[];
  participants: string[];
  retest: { candidate: string; result: 'pass' | 'fail'; date: string } | null;
}

export interface PreviewOutcomes {
  $schema?: string;
  schemaVersion: 1;
  authorization: PreviewAuthorization | null;
  candidate: string | null;
  participants: Participant[];
  issues: PreviewIssue[];
}

export interface PreviewSummary {
  authorized: boolean;
  participants: number;
  outcomes: 'none yet' | Record<string, number>;
  openCritical: string[];
}
