import React, { useEffect, useId, useRef, useState } from 'react';
import { Copy, KeyRound } from 'lucide-react';

import { buttonClass } from './styles';

/**
 * The one place a freshly minted token is shown (spec 002, slice 05, D05-15).
 *
 * The value lives in the props of this component and nowhere else: not in a query
 * cache, not in storage, not in the URL. Closing it, or leaving the page, drops it,
 * and no route returns it again. It is a modal that does not close on a click
 * outside, so a stray click cannot lose a value that cannot be fetched again.
 */
export const TokenReveal: React.FC<{ token: string; name: string; rotated?: boolean; onClose: () => void }> = ({
  token,
  name,
  rotated,
  onClose,
}) => {
  const titleId = useId();
  const [copy, setCopy] = useState<'idle' | 'copied' | 'failed'>('idle');
  const doneRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    doneRef.current?.focus();
  }, []);

  const doCopy = async () => {
    try {
      await navigator.clipboard.writeText(token);
      setCopy('copied');
    } catch {
      setCopy('failed');
    }
  };

  return (
    <div className="fixed inset-0 bg-black/50 backdrop-blur-sm flex items-center justify-center z-50 p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="bg-surface-0 rounded-xl border border-border w-full max-w-xl max-h-full overflow-y-auto p-5 sm:p-6"
      >
        <div className="flex items-start gap-3">
          <div className="w-9 h-9 flex-none flex items-center justify-center rounded-full bg-primary/10 text-primary">
            <KeyRound className="w-[18px] h-[18px]" />
          </div>
          <div className="min-w-0">
            <h2 id={titleId} className="m-0 text-lg font-semibold">
              {rotated ? `New token for ${name}` : `Token ${name} created`}
            </h2>
            <p className="mt-1.5 mb-0 text-sm text-text-muted">
              Copy it now. It is shown this once and cannot be shown again; if it is lost, rotate it for a new one.
              {rotated ? ' The previous value no longer works.' : ''}
            </p>
          </div>
        </div>

        <code
          data-testid="mcp-token-value"
          className="mt-4 block break-all select-all bg-surface-2 border border-border rounded-lg px-3 py-2.5 text-[12.5px] font-mono"
        >
          {token}
        </code>

        <div className="mt-4 flex items-center justify-end gap-2.5">
          {copy === 'copied' && (
            <span role="status" className="text-[13px] text-success mr-auto">
              Copied.
            </span>
          )}
          {copy === 'failed' && (
            <span role="alert" className="text-[13px] text-danger mr-auto">
              Copying was not allowed here. Select the value above and copy it by hand.
            </span>
          )}
          <button type="button" onClick={() => void doCopy()} className={buttonClass()}>
            <Copy className="w-3.5 h-3.5" />
            Copy token
          </button>
          <button ref={doneRef} type="button" onClick={onClose} className={buttonClass('primary')}>
            Done
          </button>
        </div>
      </div>
    </div>
  );
};
