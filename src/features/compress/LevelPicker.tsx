import React, { useState } from 'react';
import { Field, cn } from '../../components/ui';
import type { Level, Squeeze } from '../../services/engines';

const LEVELS: Array<{ id: Level; title: string; body: string }> = [
  { id: 'low', title: 'Light', body: 'Almost no visible difference.' },
  { id: 'recommended', title: 'Balanced', body: 'Right for email and sharing.' },
  { id: 'extreme', title: 'Smallest', body: 'Lower picture quality.' },
  { id: 'custom', title: 'Custom size', body: 'Fit each file into a size you choose.' },
];

/** The compression choice and, for a custom size, the number. `squeeze` is null until the size is filled in. */
export function useSqueeze() {
  const [level, setLevel] = useState<Level>('recommended');
  const [value, setValue] = useState('');
  const [unit, setUnit] = useState<'MB' | 'KB'>('MB');
  const targetBytes = Math.round((parseFloat(value) || 0) * (unit === 'MB' ? 1024 * 1024 : 1024));
  const squeeze: Squeeze | null = level !== 'custom' ? { level } : targetBytes >= 10 * 1024 ? { level, targetBytes } : null;

  const picker = (
    <Field label="Compression">
      <div className="grid grid-cols-2 gap-1.5">
        {LEVELS.map((l) => (
          <button
            key={l.id}
            type="button"
            onClick={() => setLevel(l.id)}
            aria-pressed={level === l.id}
            className={cn('text-left p-2.5 rounded border', level === l.id ? 'border-ink bg-sunken' : 'border-line')}
          >
            <span className="block text-sm font-medium">{l.title}</span>
            <span className="block text-2xs text-muted leading-snug mt-0.5">{l.body}</span>
          </button>
        ))}
      </div>
      {level === 'custom' && (
        <div className="mt-3 space-y-1.5">
          <div className="flex gap-2">
            <input type="number" min={0} step="any" inputMode="decimal" className="input font-mono" value={value} onChange={(e) => setValue(e.target.value)} aria-label="Target size" />
            <select className="input w-20" value={unit} onChange={(e) => setUnit(e.target.value as 'MB' | 'KB')} aria-label="Unit">
              <option>MB</option>
              <option>KB</option>
            </select>
          </div>
          {!squeeze && <p className="text-2xs text-muted">Enter a size of at least 10 KB.</p>}
        </div>
      )}
    </Field>
  );
  return { squeeze, picker };
}
