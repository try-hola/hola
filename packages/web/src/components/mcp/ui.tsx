import React, { useId } from 'react';
import { AlertTriangle } from 'lucide-react';

/** A titled region of the MCP page. The heading names the region for assistive technology. */
export const McpSection: React.FC<{ title: string; hint?: string; actions?: React.ReactNode; children: React.ReactNode }> = ({
  title,
  hint,
  actions,
  children,
}) => {
  const id = useId();
  return (
    <section aria-labelledby={id} className="bg-surface-1 border border-border rounded-card p-5">
      <div className="flex items-start justify-between gap-4 mb-3">
        <div className="min-w-0">
          <h2 id={id} className="m-0 text-[15px] font-semibold">{title}</h2>
          {hint && <p className="mt-1 mb-0 text-[13px] text-text-muted">{hint}</p>}
        </div>
        {actions && <div className="flex-none flex items-center gap-2">{actions}</div>}
      </div>
      {children}
    </section>
  );
};

export const ErrorNote: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <div role="alert" className="mt-2 flex items-start gap-2 text-[13px] text-danger bg-danger-weak rounded-[9px] px-3 py-2">
    <AlertTriangle className="w-4 h-4 flex-none mt-0.5" />
    <span>{children}</span>
  </div>
);

export const OkNote: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <div role="status" className="mt-2 text-[13px] text-text-strong bg-surface-2 rounded-[9px] px-3 py-2">
    {children}
  </div>
);

export const Pill: React.FC<{ tone?: 'ok' | 'warn' | 'bad' | 'muted'; children: React.ReactNode; testId?: string }> = ({
  tone = 'muted',
  children,
  testId,
}) => (
  <span
    data-testid={testId}
    className={`inline-flex px-1.5 py-0.5 rounded-full text-[11px] font-semibold ${
      tone === 'ok'
        ? 'text-success bg-success/10'
        : tone === 'warn'
          ? 'text-warning bg-warning/10'
          : tone === 'bad'
            ? 'text-danger bg-danger-weak'
            : 'text-text-muted bg-surface-2'
    }`}
  >
    {children}
  </span>
);

export const Th: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <th scope="col" className="px-3 py-2 font-medium text-left text-xs text-text-faint">{children}</th>
);
