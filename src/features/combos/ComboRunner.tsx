import React, { useLayoutEffect, useState } from 'react';
import { ArrowLeft, ArrowRight, Check, FileStack } from 'lucide-react';
import { Button, Notice, ProgressLine, IconButton, formatBytes, cn } from '../../components/ui';
import { X } from 'lucide-react';
import { getTool } from '../../constants/tools';
import { toolIcon } from '../../constants/toolIcons';
import { useFileIngestion } from '../../hooks/useFileIngestion';
import { HEIC_HINT, isHeic, kindOfFile, officeToPdf, photosToPdf } from '../../services/engines';
import { setComboSink } from '../../services/comboSink';
import type { PDFFile, ToolType } from '../../types/pdf';
import { PdfCompressView } from '../compress/PdfCompressView';
import { COMBOS, FIRST, SECOND, allowed, type Step } from './presets';

type Views = Record<ToolType, React.ComponentType<{ initialFiles?: PDFFile[]; onBack: () => void }>>;

const stepTitle = (s: Step) => (s === 'collect' ? 'Add files' : getTool(s).title);
const StepIcon = ({ step, className }: { step: Step; className?: string }) => {
  const Icon = step === 'collect' ? FileStack : toolIcon(getTool(step));
  return <Icon className={className} strokeWidth={1.75} />;
};

/** "Add files" for Mix anything: every kind of file becomes a PDF, then the real Merge screen arranges them. */
function Collect({ onDone, onBack }: { onDone: (files: File[]) => void; onBack: () => void }) {
  const [items, setItems] = useState<File[]>([]);
  const [busy, setBusy] = useState<{ progress: number; stage: string } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const next = async () => {
    setError(null);
    const out: File[] = [];
    try {
      for (const [i, f] of items.entries()) {
        setBusy({ progress: (i / items.length) * 100, stage: `Reading ${f.name}` });
        const kind = kindOfFile(f);
        const pdf = kind === 'pdf' ? f : kind === 'image' ? await photosToPdf([f]) : await officeToPdf(f, kind as 'word');
        out.push(new File([pdf], `${f.name.replace(/\.[^.]+$/, '')}.pdf`, { type: 'application/pdf' }));
      }
      onDone(out);
    } catch (err) {
      setError(`${items[out.length]?.name}: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="max-w-3xl mx-auto px-4 sm:px-6 py-4 space-y-4">
      <button onClick={onBack} className="inline-flex items-center gap-1.5 h-9 text-sm text-muted hover:text-ink">
        <ArrowLeft className="w-4 h-4" /> All tools
      </button>
      <label className="block rounded-lg border-2 border-dashed border-line-strong bg-panel px-4 py-8 text-center cursor-pointer active:bg-hover">
        <input
          type="file"
          multiple
          accept=".pdf,.jpg,.jpeg,.png,.webp,.docx,.pptx,.xlsx"
          className="hidden"
          disabled={!!busy}
          onChange={(e) => {
            const picked = Array.from(e.target.files ?? []);
            const bad = picked.filter((f) => !kindOfFile(f));
            setError(bad.length ? `Not supported: ${bad.map((f) => f.name).join(', ')}${bad.some(isHeic) ? `. ${HEIC_HINT}` : ''}` : null);
            setItems((prev) => [...prev, ...picked.filter((f) => kindOfFile(f))]);
            e.target.value = '';
          }}
        />
        <span className="block text-base font-medium">{items.length ? 'Add more files' : 'Choose files'}</span>
        <span className="block text-xs text-muted mt-1">PDF, photos, Word, Excel, PowerPoint</span>
      </label>
      {error && <Notice tone="warn">{error}</Notice>}
      {items.length > 0 && (
        <ul className="bg-panel border border-line rounded-lg px-3 py-1">
          {items.map((f, i) => (
            <li key={`${f.name}-${i}`} className="flex items-center gap-2 py-1.5">
              <span className="flex-1 min-w-0 text-sm truncate">{f.name}</span>
              <span className="font-mono text-2xs text-muted">{formatBytes(f.size)}</span>
              <IconButton label={`Remove ${f.name}`} size="sm" disabled={!!busy} onClick={() => setItems(items.filter((_, k) => k !== i))}>
                <X className="w-4 h-4" />
              </IconButton>
            </li>
          ))}
        </ul>
      )}
      {busy && <ProgressLine progress={busy.progress} stage={busy.stage} />}
      <Button variant="primary" size="lg" block disabled={!items.length || !!busy} loading={!!busy} onClick={() => void next()}>
        Continue to arrange and merge
      </Button>
    </div>
  );
}

/** Runs the steps: every step is the tool's own screen, with the previous result already open in it. */
function Run({ steps, views, onExit }: { steps: Step[]; views: Views; onExit: () => void }) {
  const [at, setAt] = useState(0);
  const [files, setFiles] = useState<PDFFile[]>([]);
  const { ingest, dialogs } = useFileIngestion();
  const step = steps[at];
  const last = at === steps.length - 1;

  const advance = async (made: File[]) => {
    const ready = await ingest(made);
    if (!ready.length) return;
    setFiles(ready);
    setAt((i) => i + 1);
    window.scrollTo({ top: 0 });
  };

  // Set before the step's screen can finish anything, cleared when it goes.
  useLayoutEffect(() => {
    if (last || step === 'collect') return;
    let taken = false;
    setComboSink((blob, name) => {
      if (taken) return;
      taken = true;
      void advance([new File([blob], name.replace(/\.[^.]*$/, '') + '.pdf', { type: 'application/pdf' })]);
    });
    return () => setComboSink(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [at, last]);

  // Compress inside a combo is the one-PDF screen (the phone's normal Compress takes many files).
  const View = step === 'collect' ? null : step === 'compress' ? PdfCompressView : views[step];

  return (
    <div key={at}>
      <div className="max-w-[1400px] mx-auto px-4 sm:px-6 pt-4">
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-line bg-panel px-3 py-2">
          {steps.map((s, i) => (
            <React.Fragment key={s}>
              {i > 0 && <ArrowRight className="w-3.5 h-3.5 text-faint" />}
              <span className={cn('inline-flex items-center gap-1.5 text-sm', i === at ? 'font-medium' : 'text-muted')}>
                {i < at ? <Check className="w-4 h-4 text-ok" /> : <StepIcon step={s} className={cn('w-4 h-4', i === at && 'text-accent')} />}
                {stepTitle(s)}
              </span>
            </React.Fragment>
          ))}
          <span className="ml-auto font-mono text-2xs text-muted">
            Step {at + 1} of {steps.length}
          </span>
        </div>
        {!last && step !== 'collect' && <p className="text-xs text-muted mt-2">Set this up as usual. Its result opens in {stepTitle(steps[at + 1])} by itself; nothing is saved until the last step.</p>}
      </div>
      {View ? <View initialFiles={files} onBack={onExit} /> : <Collect onDone={(f) => void advance(f)} onBack={onExit} />}
      {dialogs}
    </div>
  );
}

const SAVED = 'ihp.combos.mine';
function readMine(): Array<[ToolType, ToolType]> {
  try {
    const v = JSON.parse(localStorage.getItem(SAVED) ?? '[]');
    return Array.isArray(v) ? v.filter((p) => FIRST.includes(p?.[0]) && SECOND.includes(p?.[1]) && allowed(p[0], p[1])) : [];
  } catch {
    return [];
  }
}

function ToolGrid({ title, tools, chosen, onChoose }: { title: string; tools: ToolType[]; chosen: ToolType | null; onChoose: (t: ToolType) => void }) {
  return (
    <section>
      <h2 className="label-mono pb-2">{title}</h2>
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-2" role="radiogroup" aria-label={title}>
        {tools.map((t) => (
          <button
            key={t}
            type="button"
            role="radio"
            aria-checked={chosen === t}
            onClick={() => onChoose(t)}
            className={cn('flex items-center gap-2.5 p-3 text-left rounded-lg border bg-panel transition-colors hover:bg-hover', chosen === t ? 'border-accent bg-sunken' : 'border-line')}
          >
            <StepIcon step={t} className={cn('w-5 h-5 shrink-0', chosen === t ? 'text-accent' : 'text-muted')} />
            <span className="text-sm font-medium leading-tight">{getTool(t).title}</span>
          </button>
        ))}
      </div>
    </section>
  );
}

/** "Make your own": two tools chosen from the same tiles as the home screen. */
function Picker({ onStart, onBack }: { onStart: (steps: ToolType[]) => void; onBack: () => void }) {
  const [mine, setMine] = useState(readMine);
  const [a, setA] = useState<ToolType | null>(null);
  const [b, setB] = useState<ToolType | null>(null);

  const start = (x: ToolType, y: ToolType) => {
    const next: Array<[ToolType, ToolType]> = [[x, y], ...mine.filter(([p, q]) => p !== x || q !== y)].slice(0, 8) as Array<[ToolType, ToolType]>;
    setMine(next);
    try {
      localStorage.setItem(SAVED, JSON.stringify(next));
    } catch {
      /* storage blocked: not remembered */
    }
    onStart([x, y]);
  };

  return (
    <div className="max-w-5xl mx-auto px-4 sm:px-6 py-6 space-y-6">
      <div>
        <button onClick={onBack} className="inline-flex items-center gap-1.5 h-9 text-sm text-muted hover:text-ink">
          <ArrowLeft className="w-4 h-4" /> All tools
        </button>
        <h1 className="text-xl font-semibold tracking-tight">Make your own combo</h1>
        <p className="text-sm text-muted">Pick two tools. You get each one’s full screen, and the first result opens in the second.</p>
      </div>
      {mine.length > 0 && (
        <section>
          <h2 className="label-mono pb-2">Your combos</h2>
          <div className="flex flex-wrap gap-2">
            {mine.map(([x, y]) => (
              <Button key={x + y} onClick={() => start(x, y)} icon={<StepIcon step={x} className="w-4 h-4" />}>
                <span className="inline-flex items-center gap-1.5">
                  {getTool(x).title} <ArrowRight className="w-3.5 h-3.5 text-faint" /> <StepIcon step={y} className="w-4 h-4" /> {getTool(y).title}
                </span>
              </Button>
            ))}
          </div>
        </section>
      )}
      <ToolGrid
        title="1. Start with"
        tools={FIRST}
        chosen={a}
        onChoose={(t) => {
          setA(t);
          if (b && !allowed(t, b)) setB(null);
        }}
      />
      {a && <ToolGrid title="2. Then" tools={SECOND.filter((t) => allowed(a, t))} chosen={b} onChoose={setB} />}
      <div className="sticky bottom-0 -mx-4 px-4 py-3 bg-paper/95 backdrop-blur border-t border-line">
        <Button variant="primary" size="lg" block disabled={!a || !b} onClick={() => a && b && start(a, b)}>
          {a && b ? `Start: ${getTool(a).title} → ${getTool(b).title}` : a ? 'Now pick the second tool' : 'Pick the first tool'}
        </Button>
      </div>
    </div>
  );
}

export function ComboRunner({ id, views, onExit }: { id: string; views: Views; onExit: () => void }) {
  const combo = COMBOS.find((c) => c.id === id)!;
  const [own, setOwn] = useState<ToolType[] | null>(null);
  const steps: Step[] | null = combo.steps.length ? combo.steps : own;
  if (!steps) return <Picker onStart={setOwn} onBack={onExit} />;
  return <Run steps={steps} views={views} onExit={onExit} />;
}
