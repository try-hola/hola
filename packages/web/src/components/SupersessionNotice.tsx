import React from 'react';
import {
  requiredAcknowledgement,
  rollbackSupersessionWarning,
  supersessionFindingLines,
  supersessionHeadline,
  supersessionKevLine,
  updateFixHeadline,
  type SupersessionAssessment,
} from '@hola/shared';

export type SupersessionNoticeProps = {
  assessment: SupersessionAssessment | undefined;
  /**
   * `install`: before confirming an install (with the confirmation checkbox);
   * `installed`: rule 3 on a deployment; `rollback-target`: the rollback dialog,
   * before confirming; `rollback`: after a rollback request returned the warning.
   */
  kind: 'install' | 'installed' | 'rollback-target' | 'rollback';
  /** Install only: whether the needed acknowledgement is given, and its setter. */
  acknowledged?: boolean;
  onAcknowledge?: (value: boolean) => void;
};

/**
 * Superseded vulnerable version (spec 024), in the words the CLI uses. Never
 * says "not exploited": without a KEV record it says the status was not recorded.
 * The known-exploited case offers the operator's override, which the server
 * accepts only from a principal with `manage:system`.
 */
export const SupersessionNotice: React.FC<SupersessionNoticeProps> = ({
  assessment,
  kind,
  acknowledged,
  onAcknowledge,
}) => {
  if (!assessment) return null;
  const exploited = assessment.status === 'superseded-exploited';
  const headline =
    kind === 'install'
      ? supersessionHeadline(assessment)
      : kind === 'installed'
        ? updateFixHeadline(assessment)
        : kind === 'rollback-target'
          ? `Rolling back onto ${assessment.version} — a warning, not a refusal. ${supersessionHeadline(assessment)}`
          : rollbackSupersessionWarning(assessment);
  const tone = exploited ? 'border-danger/40 bg-danger/10 text-danger' : 'border-warning/40 bg-warning/10 text-warning';
  const need = requiredAcknowledgement(assessment);
  return (
    <div
      className={`rounded-[10px] border px-3 py-2.5 text-[12.5px] ${tone}`}
      data-testid="supersession-notice"
      data-status={assessment.status}
    >
      <div className="font-semibold">{headline}</div>
      <ul className="mt-1 space-y-0.5 text-text">
        {supersessionFindingLines(assessment).map((line, i) => {
          const issue = assessment.findings[i]?.issue;
          return (
            <li key={assessment.findings[i]?.id ?? i}>
              {line}
              {issue && (
                <>
                  {' '}
                  <a href={issue} target="_blank" rel="noopener noreferrer" className="underline">
                    tracking issue
                  </a>
                </>
              )}
            </li>
          );
        })}
      </ul>
      <div className="mt-1 text-text-muted">{supersessionKevLine(assessment)}</div>
      {kind === 'install' && (
        <div className="mt-2 text-text">
          <div>Install {assessment.fixedVersion} instead, or:</div>
          {onAcknowledge && (
            <label className="mt-1 flex items-start gap-2 cursor-pointer">
              <input
                type="checkbox"
                className="mt-0.5"
                checked={Boolean(acknowledged)}
                onChange={(e) => onAcknowledge(e.target.checked)}
                data-testid="supersession-acknowledge"
              />
              <span>
                {need === 'override'
                  ? `Operator override: install ${assessment.version} although its finding is known exploited. Only the server's operator may do this; it is logged.`
                  : `Install ${assessment.version} anyway (logged).`}
              </span>
            </label>
          )}
        </div>
      )}
      {kind === 'installed' && assessment.status !== 'unverified' && (
        <div className="mt-1 text-text-muted">Nothing is updated automatically.</div>
      )}
    </div>
  );
};
