/** Phone-only: running a job that saves one or more files to Downloads/IHatePDF, and listing them. */
import React, { useEffect, useRef, useState } from 'react';
import { Check, Share2, TriangleAlert } from 'lucide-react';
import { IconButton } from '../../components/ui';
import { saveResult } from '../../services/toolOutput';
import { setJobCancel } from '../../services/jobNotice';
import { stopEngines } from '../../services/engines';
import { guessMime } from '../../hooks/useToolRunner';

export interface Saved {
  name: string;
  note: string;
  ok: boolean;
}

export const friendlyError = (err: unknown) => (err instanceof Error ? err.message : String(err));

export interface Save {
  file(blob: Blob, name: string, note: string): Promise<void>;
  skipped(name: string, why: string): void;
}

/** Thrown into a job when the user cancels or leaves the screen. */
class Cancelled extends Error {}

export function useSaver() {
  const [busy, setBusy] = useState(false);
  const cancelled = useRef(false);
  const [progress, setProgress] = useState(0);
  const [stage, setStage] = useState('');
  const [saved, setSaved] = useState<Saved[]>([]);

  const save: Save = {
    async file(blob, name, note) {
      if (cancelled.current) throw new Cancelled();
      let savedAs = name;
      const off = window.ihpDesktop?.onSaved((info) => (savedAs = info.path)); // Android may add " (1)"
      try {
        await saveResult({ kind: 'blob', blob, size: blob.size }, name, guessMime(name));
      } finally {
        off?.();
      }
      setSaved((s) => [...s, { name: savedAs, note, ok: true }]);
    },
    skipped(name, why) {
      if (cancelled.current) throw new Cancelled(); // a per-file catch must not swallow a cancel
      setSaved((s) => [...s, { name, note: why, ok: false }]);
    },
  };

  const run = async (job: (progress: (p: number, stage: string) => void, save: Save) => Promise<void>) => {
    cancelled.current = false;
    setJobCancel(() => cancel());
    setBusy(true);
    setSaved([]);
    setProgress(0);
    setStage('Starting…');
    try {
      await job((p, s) => {
        if (cancelled.current) throw new Cancelled();
        setProgress(p);
        setStage(s);
      }, save);
      if (cancelled.current) throw new Cancelled();
    } catch (err) {
      if (cancelled.current) setSaved((s) => [...s, { name: 'Stopped', note: 'Nothing more was saved after this.', ok: false }]);
      else {
        console.error(err);
        save.skipped('That didn’t work', friendlyError(err));
      }
    } finally {
      setJobCancel(null);
      setBusy(false);
    }
  };

  const cancel = () => {
    cancelled.current = true;
    stopEngines();
  };
  // Leaving the screen (All tools, Back) stops the job instead of letting it run on unseen.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => cancel, []);

  return { busy, progress, stage, saved, run, cancel, reset: () => setSaved([]), finished: !busy && saved.length > 0 };
}

export function SavedList({ saved }: { saved: Saved[] }) {
  if (!saved.length) return null;
  return (
    <ul className="max-h-48 overflow-y-auto space-y-2" role="status">
      {saved.map((f, i) => (
        <li key={i} className="rise-in flex items-start gap-2">
          {f.ok ? <Check className="w-4 h-4 text-ok shrink-0 mt-0.5" /> : <TriangleAlert className="w-4 h-4 text-danger shrink-0 mt-0.5" />}
          <div className="min-w-0 flex-1">
            <p className="text-sm break-all">{f.ok ? `Saved as ${f.name}` : f.name}</p>
            <p className="text-2xs text-muted">{f.note}</p>
          </div>
          {f.ok && (
            <IconButton label={`Share ${f.name}`} size="sm" onClick={() => window.ihpDesktop?.showInFolder(f.name)}>
              <Share2 className="w-4 h-4" />
            </IconButton>
          )}
        </li>
      ))}
    </ul>
  );
}
