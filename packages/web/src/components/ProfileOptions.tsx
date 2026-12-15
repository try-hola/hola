import React from 'react';

import type { AppProfileConfig } from '@hola/shared';

export interface ProfileOptionsProps {
  /** The optional Compose profiles the app declares (#162). */
  profiles: AppProfileConfig[];
  /** Keys currently ticked. */
  selected: ReadonlySet<string>;
  onToggle: (key: string, checked: boolean) => void;
  disabled?: boolean;
}

/**
 * One checkbox per optional Compose profile (label + description). Shared by
 * the install wizard's summary step (#162) and the deployment detail page's
 * "Optional services" card (#702), so both describe a profile the same way.
 */
export const ProfileOptions: React.FC<ProfileOptionsProps> = ({ profiles, selected, onToggle, disabled }) => (
  <div className="bg-surface-2 border border-border-soft rounded-[11px] overflow-hidden">
    {profiles.map((p) => (
      <label
        key={p.key}
        className={`flex items-start gap-3 px-4 py-3 border-b border-border-soft last:border-b-0 transition ${disabled ? 'opacity-60 cursor-not-allowed' : 'cursor-pointer hover:bg-surface-3/40'}`}
      >
        <input
          type="checkbox"
          checked={selected.has(p.key)}
          disabled={disabled}
          onChange={(e) => onToggle(p.key, e.target.checked)}
          className="mt-0.5 h-4 w-4 flex-none accent-primary"
        />
        <span className="min-w-0">
          <span className="block text-[13px] text-text-strong">{p.label}</span>
          {p.description && <span className="block text-[12px] text-text-muted mt-0.5">{p.description}</span>}
        </span>
      </label>
    ))}
  </div>
);
