export const buttonClass = (kind: 'neutral' | 'danger' | 'primary' = 'neutral') =>
  `h-[32px] px-[11px] inline-flex items-center gap-1.5 border rounded-lg text-[12.5px] font-semibold transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${
    kind === 'primary'
      ? 'bg-primary text-primary-contrast border-transparent hover:brightness-110'
      : kind === 'danger'
        ? 'bg-surface-2 text-danger border-border hover:border-danger'
        : 'bg-surface-2 text-text-strong border-border hover:border-primary'
  }`;

export const inputClass =
  'h-[34px] px-2.5 bg-surface-0 border border-border rounded-lg text-[13px] text-text-strong focus:outline-none focus:border-primary';
