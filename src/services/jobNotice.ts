/**
 * Android: a running job shows in a notification while the app is in the background (MainActivity/JobService).
 * Progress bars report here; the notification's Pause/Resume/Cancel come back as 'ihp-job-action' events.
 * Pause holds the job at its next checkpoint (between pages and steps; a step already inside the engine finishes first).
 */
interface Android {
  jobUpdate(title: string, stage: string, percent: number, paused: boolean, canPause: boolean, canCancel: boolean): void;
  jobEnd(title: string, text: string): void;
}
const android = () => (window as unknown as { IhpAndroid?: Partial<Android> }).IhpAndroid;

let cancel: (() => void) | null = null;
let paused = false;
let stopped = false;
let resume: Array<() => void> = [];
let last = { stage: '', percent: -1, sent: 0 };
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((f) => f());

const title = () => document.title.replace(/\s*·\s*IHatePDF.*$/, '').replace(/^IHatePDF.*$/, 'IHatePDF') || 'IHatePDF';

/** What Cancel does for the job that is running now (the screen's own Cancel). */
export function setJobCancel(fn: (() => void) | null) {
  cancel = fn;
  send(true);
}

export const isPaused = () => paused;
export function onPauseChange(fn: () => void) {
  listeners.add(fn);
  return () => void listeners.delete(fn);
}

export function setPaused(p: boolean) {
  if (paused === p) return;
  paused = p;
  if (!p) {
    resume.forEach((r) => r());
    resume = [];
  }
  send(true);
  changed();
}

/** Awaited at job checkpoints. */
export function whilePaused(): Promise<void> {
  return paused ? new Promise((r) => resume.push(r)) : Promise.resolve();
}

function send(force = false) {
  const a = android();
  if (!a?.jobUpdate || (!last.stage && last.percent < 0)) return;
  const now = Date.now();
  if (!force && now - last.sent < 400) return;
  last.sent = now;
  a.jobUpdate(title(), last.stage || 'Working…', last.percent, paused, true, !!cancel);
}

export function reportJob(stage: string | undefined, percent: number | undefined) {
  const p = percent === undefined || Number.isNaN(percent) ? -1 : Math.max(0, Math.min(100, Math.round(percent)));
  const force = p !== last.percent && (p === 100 || p === 0);
  last = { ...last, stage: stage ?? last.stage, percent: p };
  send(force);
}

export function endJob() {
  if (!last.stage && last.percent < 0) return;
  const a = android();
  a?.jobEnd?.(title(), stopped ? '' : 'Finished. Tap to see the result.');
  last = { stage: '', percent: -1, sent: 0 };
  stopped = false; // only now: progress reported after a Cancel must not turn it into "Finished"
  if (paused) setPaused(false);
}

if (typeof window !== 'undefined') {
  window.addEventListener('ihp-job-action', (e) => {
    const what = (e as CustomEvent<string>).detail;
    if (what === 'pause') setPaused(true);
    else if (what === 'resume') setPaused(false);
    else if (what === 'cancel') {
      stopped = true;
      setPaused(false);
      cancel?.();
    }
  });
}
