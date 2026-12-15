import React from 'react';
import type { DeploymentSignature } from '@hola/shared';

import { SIGNATURE_LABEL, SIGNATURE_TONE, signatureDetail } from './signature-labels';

/** Bundle signature verdict of the ACTIVE release (spec 013); wording lives in signature-labels.ts. */
export const SignatureBadge: React.FC<{ signature?: DeploymentSignature }> = ({ signature }) => {
  if (!signature) return null;
  const changed = signature.status !== 'not-recorded' && signature.trustChanged;
  return (
    <span className="inline-flex items-center gap-1.5 flex-wrap" data-testid="signature-badge">
      <span
        title={signatureDetail(signature)}
        data-status={signature.status}
        className={`inline-flex items-center px-1.5 py-0.5 rounded-full text-[10.5px] font-semibold whitespace-nowrap ${SIGNATURE_TONE[signature.status]}`}
      >
        {SIGNATURE_LABEL[signature.status]}
      </span>
      {changed && (
        <span
          className="inline-flex items-center px-1.5 py-0.5 rounded-full text-[10.5px] font-semibold whitespace-nowrap text-warning bg-warning/10"
          title="The trust configuration has changed since this verdict was recorded; a new install or update records a fresh verdict."
        >
          Trust changed since recorded
        </span>
      )}
    </span>
  );
};
