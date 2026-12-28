import React from 'react';
import type { CatalogQualification } from '@hola/shared';

import {
  QUALIFICATION_MEANING,
  QUALIFICATION_TONE,
  SEVERITY_LABEL,
  SEVERITY_TONE,
  qualificationMethod,
  qualificationPill,
  qualificationWasNote,
} from './qualification-labels';

/**
 * Qualification level of an official catalog app (spec 017), with its
 * evidence one click away: a native <details> disclosure, so it is keyboard
 * operable with no script, and a click or key press on it never reaches the
 * catalog card it sits on. Wording lives in qualification-labels.ts.
 *
 * Display-only: pass `app.qualification` as served; never re-derive a level.
 * Render it only for official-catalog apps (other sources are badged by source).
 */
export const QualificationBadge: React.FC<{ qualification?: CatalogQualification; compact?: boolean }> = ({
  qualification,
  compact,
}) => {
  const key = qualification?.level ?? 'none';
  const was = qualification ? qualificationWasNote(qualification) : undefined;
  const method = qualificationMethod(qualification?.assessedBy);
  const stop = (e: React.SyntheticEvent) => e.stopPropagation();
  return (
    <details
      className="relative max-sm:static inline-block"
      data-testid="qualification-badge"
      onClick={stop}
      onKeyDown={stop}
    >
      <summary
        data-level={key}
        title={QUALIFICATION_MEANING[key]}
        className={`list-none [&::-webkit-details-marker]:hidden cursor-pointer inline-flex items-center px-1.5 py-0.5 rounded-full text-[10.5px] font-semibold whitespace-nowrap ${QUALIFICATION_TONE[key]}`}
      >
        {qualificationPill(qualification)}
        {was && !compact && <span className="ml-1 font-normal">({was})</span>}
      </summary>
      <div
        className="absolute z-20 left-0 max-sm:right-0 mt-1 w-72 max-w-[80vw] max-sm:w-auto max-sm:max-w-none rounded-[9px] border border-border bg-surface-1 p-3 text-[12px] text-text-muted shadow-lg cursor-default"
        data-testid="qualification-panel"
      >
        <p className="m-0 text-text">{QUALIFICATION_MEANING[key]}</p>
        {qualification && (
          <>
            {qualification.invalidated && <p className="mt-2 mb-0 text-warning">{qualification.invalidated}</p>}
            {(qualification.assessedVersion || qualification.assessedAt || method) && (
              <dl className="mt-2 mb-0 grid grid-cols-[auto_1fr] gap-x-2 gap-y-0.5">
                {qualification.assessedVersion && (
                  <>
                    <dt>Bundle</dt>
                    <dd className="m-0 font-mono">{qualification.assessedVersion}</dd>
                  </>
                )}
                {qualification.assessedAt && (
                  <>
                    <dt>Assessed</dt>
                    <dd className="m-0">{qualification.assessedAt}</dd>
                  </>
                )}
                {method && (
                  <>
                    <dt>How</dt>
                    <dd className="m-0">{method}</dd>
                  </>
                )}
                {qualification.platform && (
                  <>
                    <dt>Hola</dt>
                    <dd className="m-0 font-mono">{qualification.platform}</dd>
                  </>
                )}
              </dl>
            )}
            {qualification.limitations.length > 0 && (
              <ul className="mt-2 mb-0 pl-4 space-y-1">
                {qualification.limitations.map((l, i) => (
                  <li key={i}>
                    <span className={`font-semibold ${SEVERITY_TONE[l.severity]}`}>{SEVERITY_LABEL[l.severity]}:</span>{' '}
                    {l.summary}
                    {l.issues.map((url) => (
                      <a key={url} href={url} target="_blank" rel="noreferrer" className="ml-1 text-primary underline">
                        {issueLabel(url)}
                      </a>
                    ))}
                  </li>
                ))}
              </ul>
            )}
            {qualification.evidenceUrl && (
              <a
                href={qualification.evidenceUrl}
                target="_blank"
                rel="noreferrer"
                className="mt-2 inline-block text-primary underline"
              >
                Evidence
              </a>
            )}
          </>
        )}
      </div>
    </details>
  );
};

/** `https://github.com/try-hola/apps/issues/161` → `apps#161`. */
function issueLabel(url: string): string {
  const m = /github\.com\/[^/]+\/([^/]+)\/(?:issues|pull)\/(\d+)/.exec(url);
  return m ? `${m[1]}#${m[2]}` : 'link';
}
