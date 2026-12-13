import React from 'react';

/** "File name" box shown above the Run button, pre-filled with the suggested name. */
export function NameField({ value, onChange, disabled }: { value: string; onChange: (v: string) => void; disabled?: boolean }) {
  return (
    <label className="flex items-center gap-2">
      <span className="text-xs text-muted shrink-0">File name</span>
      <input className="input" aria-label="File name" value={value} disabled={disabled} spellCheck={false} onChange={(e) => onChange(e.target.value)} />
    </label>
  );
}
