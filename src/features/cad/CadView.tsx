/** PDF to CAD: pick or share PDFs, choose scale and layers, convert on the device, keep a history. */
import { setJobCancel } from '../../services/jobNotice';
import React, { useEffect, useRef, useState } from 'react';
import { ArrowLeft, ChevronDown, Download, ExternalLink, Eye, FileText, Share2, Trash2, X } from 'lucide-react';
import { Dropzone } from '../../components/common/Dropzone';
import { Button, Field, IconButton, Modal, Notice, ProgressLine, Segmented, Toggle, formatBytes } from '../../components/ui';
import { stageInput } from '../../services/nativeWorker';
import {
  baseName,
  cadAvailable,
  cancelConversion,
  convert,
  layerLabel,
  loadHistory,
  loadOptions,
  onProgress,
  openFile,
  removeDir,
  saveHistory,
  saveOptions,
  saveToDownloads,
  device,
  scaleLabel,
  shareFile,
  takeIncoming,
  type CadItem,
  type CadOptions,
  type CadPage,
} from './cad';
import { CadViewer } from './CadViewer';
import GPL from '../../../third_party/libredwg/COPYING.txt?raw';

interface Queued {
  key: string;
  name: string;
  size: number;
  source: Blob | string; // picked file, or a path Android copied a shared PDF to
  state: 'waiting' | 'working' | 'done' | 'failed';
  note?: string;
}

const RATIOS = [50, 100, 200, 250, 500, 1000, 2000];
const UNITS: { value: CadOptions['units']; label: string }[] = [
  { value: 'mm', label: 'mm' },
  { value: 'm', label: 'metres' },
  { value: 'ft', label: 'feet' },
];

function ScaleSettings({ o, set, disabled }: { o: CadOptions; set: (p: Partial<CadOptions>) => void; disabled: boolean }) {
  const num = (v: string) => Math.max(0, Number(v.replace(',', '.')) || 0);
  return (
    <div className="space-y-4">
      <Field label="Scale" hint={o.scaleMode === 'paper_mm' ? 'Saved at paper size in millimetres. Choose a scale if the drawing has one.' : undefined}>
        <Segmented<CadOptions['scaleMode']>
          value={o.scaleMode}
          onChange={(v) => set({ scaleMode: v })}
          options={[
            { value: 'paper_mm', label: 'Paper 1:1' },
            { value: 'ratio', label: 'Ratio 1:N' },
            { value: 'calibrate', label: 'Calibrate' },
          ]}
        />
      </Field>
      {o.scaleMode === 'ratio' && (
        <>
          <div className="flex flex-wrap gap-1.5">
            {RATIOS.map((r) => (
              <button
                key={r}
                type="button"
                disabled={disabled}
                onClick={() => set({ scaleRatio: r })}
                className={`h-9 px-3 rounded border text-sm font-mono ${o.scaleRatio === r ? 'bg-ink text-paper border-ink' : 'border-line-strong bg-panel active:bg-hover'}`}
              >
                1:{r}
              </button>
            ))}
          </div>
          <div className="flex items-center gap-2">
            <span className="font-mono text-sm text-muted">1 :</span>
            <input className="input font-mono w-28" inputMode="decimal" aria-label="Scale ratio" disabled={disabled} value={o.scaleRatio || ''} onChange={(e) => set({ scaleRatio: num(e.target.value) })} />
            <Segmented<CadOptions['units']> className="flex-1" value={o.units} onChange={(v) => set({ units: v })} options={UNITS} />
          </div>
        </>
      )}
      {o.scaleMode === 'calibrate' && (
        <div className="space-y-3">
          <p className="text-2xs text-muted">Measure one known length on the printed page, then enter what it is in real life.</p>
          <div className="grid grid-cols-2 gap-2">
            <Field label="On paper (mm)">
              <input className="input font-mono" inputMode="decimal" aria-label="Length on paper in millimetres" disabled={disabled} value={o.calPaperMm || ''} onChange={(e) => set({ calPaperMm: num(e.target.value) })} />
            </Field>
            <Field label={`Real length (${o.units})`}>
              <input className="input font-mono" inputMode="decimal" aria-label="Real length" disabled={disabled} value={o.calRealDist || ''} onChange={(e) => set({ calRealDist: num(e.target.value) })} />
            </Field>
          </div>
          <Segmented<CadOptions['units']> value={o.units} onChange={(v) => set({ units: v })} options={UNITS} />
        </div>
      )}
      <Field
        label="Layers"
        hint={o.layerMode === 'auto' ? 'Keeps the PDF’s own layers when it has them, otherwise one layer per colour.' : o.layerMode === 'by_color' ? 'One layer per colour, named like COLOR_RED.' : 'Everything on layer 0.'}
      >
        <Segmented<CadOptions['layerMode']>
          value={o.layerMode}
          onChange={(v) => set({ layerMode: v })}
          options={[
            { value: 'auto', label: 'Automatic' },
            { value: 'by_color', label: 'By colour' },
            { value: 'single', label: 'One layer' },
          ]}
        />
      </Field>
      <Toggle
        checked={o.keepDxf}
        disabled={disabled || o.format === 'dxf'}
        onChange={(v) => set({ keepDxf: v })}
        label="Also save a .DXF copy"
        hint="Off: only the .dwg is made. On: a .dxf of the same drawing is saved next to it."
      />
      <Toggle
        checked={o.format === 'dxf'}
        disabled={disabled}
        onChange={(v) => set({ format: v ? 'dxf' : 'dwg' })}
        label="DXF only (no DWG)"
        hint="For programs that read DXF but not DWG."
      />
    </div>
  );
}

const pageName = (p: CadPage) => baseName(p.outputDwg ?? p.outputDxf ?? '');

function PageRow({ item, page, onView }: { item: CadItem; page: CadPage; onView: () => void }) {
  const [msg, setMsg] = useState<string | null>(null);
  if (page.status !== 'ok') {
    return (
      <Notice tone={page.status === 'rejected_raster' ? 'warn' : 'error'} title={item.pageCount > 1 ? `Page ${page.page}` : page.status === 'rejected_raster' ? 'This is a scanned page' : 'Not converted'}>
        {page.error}
      </Notice>
    );
  }
  const files = [page.outputDwg, page.outputDxf].filter((f): f is string => !!f);
  const main = files[0];
  const l1 = page.level1;
  return (
    <div className="space-y-2">
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium break-all">{pageName(page)}</p>
          <p className="text-2xs text-muted">
            {page.totalEntities} objects · {page.textCount ?? 0} texts · {page.layers?.length ?? 1} layer{page.layers?.length === 1 ? '' : 's'}
            {page.usedPdfLayers ? ' (from the PDF)' : ''}
          </p>
          {l1 && (
            <p className={`text-2xs ${l1.passed ? 'text-ok' : 'text-danger'}`}>
              {l1.passed ? 'Level 1 check passed: read back and matched. Not yet opened in AutoCAD.' : `Level 1 check failed${l1.error ? `: ${l1.error}` : ''}.`}
            </p>
          )}
        </div>
      </div>
      <div className="grid grid-cols-4 gap-1.5">
        <Button size="sm" icon={<Eye className="w-3.5 h-3.5" />} onClick={onView}>
          View
        </Button>
        <Button size="sm" icon={<Share2 className="w-3.5 h-3.5" />} onClick={() => shareFile(main, baseName(main)) || setMsg('Could not share this file.')}>
          Share
        </Button>
        <Button
          size="sm"
          icon={<Download className="w-3.5 h-3.5" />}
          onClick={async () => {
            const saved = await Promise.all(files.map((f) => saveToDownloads(f, baseName(f))));
            setMsg(saved.every(Boolean) ? `Saved to Downloads/IHatePDF as ${saved.join(', ')}` : 'Could not save to Downloads.');
          }}
        >
          Save
        </Button>
        <Button size="sm" icon={<ExternalLink className="w-3.5 h-3.5" />} onClick={() => openFile(main, baseName(main)) || setMsg('Could not open this file.')}>
          Open
        </Button>
      </div>
      {msg && <p className="text-2xs text-muted break-all">{msg}</p>}
      {page.warnings.length > 0 && (
        <ul className="text-2xs text-muted list-disc pl-4 space-y-0.5">
          {page.warnings.map((w, i) => (
            <li key={i}>{w}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

function HistoryCard({ item, onView, onDelete }: { item: CadItem; onView: (p: CadPage) => void; onDelete: () => void }) {
  const ok = item.pages.filter((p) => p.status === 'ok').length;
  return (
    <article className="rise-in bg-panel border border-line rounded-lg p-3 space-y-3">
      <div className="flex items-start gap-2">
        <FileText className="w-5 h-5 text-accent shrink-0 mt-0.5" strokeWidth={1.75} />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium break-all">{item.name}</p>
          <p className="text-2xs text-muted">
            {new Date(item.date).toLocaleString()} · {item.pageCount} page{item.pageCount === 1 ? '' : 's'} · {ok} converted
          </p>
          <p className="text-2xs text-muted">
            {scaleLabel(item.options)} · {layerLabel(item.options)}
          </p>
        </div>
        <IconButton label={`Remove ${item.name} from history`} size="sm" onClick={onDelete}>
          <Trash2 className="w-4 h-4" />
        </IconButton>
      </div>
      {item.pages.length === 0 && item.error && <Notice tone="error" title="Not converted">{item.error}</Notice>}
      {item.pages.map((p) => (
        <div key={p.page} className="border-t border-line pt-3">
          <PageRow item={item} page={p} onView={() => onView(p)} />
        </div>
      ))}
    </article>
  );
}

export function CadView({ onBack }: { onBack: () => void }) {
  const [opts, setOpts] = useState<CadOptions>(loadOptions);
  const [showSettings, setShowSettings] = useState(false);
  const [queue, setQueue] = useState<Queued[]>([]);
  const [history, setHistory] = useState<CadItem[]>(loadHistory);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState({ file: 0, files: 0, page: 0, pages: 0, name: '' });
  const [viewing, setViewing] = useState<{ item: CadItem; page: CadPage } | null>(null);
  const [about, setAbout] = useState(false);
  const [stopping, setStopping] = useState(false);
  const job = useRef('');
  const stop = useRef(false);

  const set = (p: Partial<CadOptions>) =>
    setOpts((o) => {
      const n = { ...o, ...p };
      saveOptions(n);
      return n;
    });

  // PDFs shared from other apps (WhatsApp, Files...) land here.
  useEffect(() => {
    const take = () => {
      const got = takeIncoming();
      if (got.length) setQueue((q) => [...q, ...got.map((f) => ({ key: f.path, name: f.name, size: f.size, source: f.path, state: 'waiting' as const }))]);
    };
    take();
    window.addEventListener('ihp-cad-files', take);
    return () => window.removeEventListener('ihp-cad-files', take);
  }, []);

  useEffect(() => onProgress((p) => p.job === job.current && setProgress((s) => ({ ...s, page: p.page, pages: p.pages }))), []);

  // Android Back closes the viewer first (it is a history entry).
  useEffect(() => {
    const onPop = () => setViewing(null);
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);
  const openViewer = (item: CadItem, page: CadPage) => {
    window.history.pushState({ cadViewer: true }, '', '#/cad/view');
    setViewing({ item, page });
  };
  const closeViewer = () => (window.location.hash === '#/cad/view' ? window.history.back() : setViewing(null));

  const updateHistory = (fn: (h: CadItem[]) => CadItem[]) => setHistory(fn);
  const firstSave = useRef(true);
  useEffect(() => {
    if (firstSave.current) return void (firstSave.current = false); // nothing changed yet
    saveHistory(history);
  }, [history]);

  const ratioOk = opts.scaleMode !== 'ratio' || opts.scaleRatio > 0;
  const calOk = opts.scaleMode !== 'calibrate' || (opts.calPaperMm > 0 && opts.calRealDist > 0);
  const waiting = queue.filter((q) => q.state === 'waiting');

  const cancel = () => {
    stop.current = true;
    setStopping(true);
    cancelConversion().catch(() => undefined);
  };

  const run = async () => {
    setJobCancel(cancel);
    stop.current = false;
    setStopping(false);
    setBusy(true);
    const todo = queue.filter((q) => q.state === 'waiting');
    for (const [i, q] of todo.entries()) {
      if (stop.current) break;
      job.current = q.key;
      setProgress({ file: i + 1, files: todo.length, page: 0, pages: 0, name: q.name });
      setQueue((all) => all.map((x) => (x.key === q.key ? { ...x, state: 'working' } : x)));
      try {
        const path = typeof q.source === 'string' ? q.source : await stageInput(q.source);
        const item = await convert(q.key, path, q.name, opts);
        if (item.status === 'cancelled') {
          // Nothing was kept; the file waits in the list to be run again.
          setQueue((all) => all.map((x) => (x.key === q.key ? { ...x, state: 'waiting', note: 'Stopped. Nothing was saved for this file.' } : x)));
          break;
        }
        updateHistory((h) => [item, ...h]);
        const ok = item.pages.filter((p) => p.status === 'ok').length;
        setQueue((all) =>
          all.map((x) =>
            x.key === q.key
              ? { ...x, state: ok ? 'done' : 'failed', note: ok ? `${ok} of ${item.pageCount} page${item.pageCount === 1 ? '' : 's'} converted` : (item.error ?? 'Not converted') }
              : x
          )
        );
      } catch (err) {
        setQueue((all) => all.map((x) => (x.key === q.key ? { ...x, state: 'failed', note: String((err as Error)?.message ?? err) } : x)));
      }
    }
    job.current = '';
    setBusy(false);
    setJobCancel(null);
    setStopping(false);
  };

  if (!cadAvailable()) {
    return (
      <div className="px-4 py-5 space-y-4">
        <Notice tone="error" title="PDF to CAD isn’t available here">
          This screen needs the IHatePDF app; it doesn’t work in a web browser.
        </Notice>
        <Button onClick={onBack}>Back</Button>
      </div>
    );
  }

  return (
    <div className="px-4 pt-4 pb-8 space-y-5">
      <div className="space-y-2">
        <button onClick={onBack} className="inline-flex items-center gap-1.5 h-11 -ml-2 px-2 text-sm text-muted active:text-ink">
          <ArrowLeft className="w-4 h-4" /> All tools
        </button>
        <h1 className="text-xl font-semibold tracking-tight leading-tight">PDF to CAD</h1>
        <p className="text-sm text-muted">Turn drawing PDFs into AutoCAD DWG files, right on this {device()}. One DWG per page.</p>
      </div>

      <Dropzone
        compact
        multiple
        disabled={busy}
        title={queue.length ? 'Add more PDFs' : 'Choose PDFs'}
        subtitle={device() === 'phone' ? 'Or share a PDF to “PDF to CAD” from WhatsApp, Files, email…' : 'Or drop them here'}
        onFilesAccepted={(files) =>
          setQueue((q) => [...q.filter((x) => x.state !== 'done'), ...files.map((f) => ({ key: f.id, name: f.name, size: f.size, source: f.data, state: 'waiting' as const }))])
        }
      />

      {queue.length > 0 && (
        <ol className="bg-panel border border-line rounded-lg px-3 py-1 divide-y divide-line">
          {queue.map((q) => (
            <li key={q.key} className="flex items-center gap-2 py-2">
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium truncate">{q.name}</p>
                <p className={`text-2xs ${q.state === 'failed' ? 'text-danger' : q.state === 'done' ? 'text-ok' : 'text-muted'}`}>
                  {q.state === 'working'
                    ? progress.pages
                      ? `Converting page ${progress.page} of ${progress.pages}…`
                      : 'Reading…'
                    : (q.note ?? formatBytes(q.size))}
                </p>
              </div>
              {q.state !== 'working' && (
                <IconButton label={`Remove ${q.name}`} size="sm" disabled={busy} onClick={() => setQueue((all) => all.filter((x) => x.key !== q.key))}>
                  <X className="w-4 h-4" />
                </IconButton>
              )}
            </li>
          ))}
        </ol>
      )}

      <section className="bg-panel border border-line rounded-lg">
        <button type="button" className="w-full flex items-center gap-2 px-3 py-3 text-left" aria-expanded={showSettings} onClick={() => setShowSettings((s) => !s)}>
          <span className="flex-1 min-w-0">
            <span className="block text-sm font-medium">Settings</span>
            <span className="block text-2xs text-muted truncate">
              {scaleLabel(opts)} · {layerLabel(opts)}
              {opts.format === 'dxf' ? ' · DXF only' : opts.keepDxf ? ' · + DXF' : ''}
            </span>
          </span>
          <ChevronDown className={`w-4 h-4 text-muted transition-transform ${showSettings ? 'rotate-180' : ''}`} />
        </button>
        {showSettings && (
          <div className="px-3 pb-4 pt-1 border-t border-line">
            <ScaleSettings o={opts} set={set} disabled={busy} />
          </div>
        )}
      </section>

      {queue.length > 0 && (
        <section className="sticky bottom-0 -mx-4 px-4 pt-3 pb-safe-3 bg-paper/95 backdrop-blur border-t border-line space-y-3 z-30">
          {busy && (
            <ProgressLine
              progress={((progress.file - 1 + (progress.pages ? progress.page / progress.pages : 0)) / Math.max(progress.files, 1)) * 100}
              stage={`${progress.name} (${progress.file} of ${progress.files})`}
            />
          )}
          {!ratioOk && <p className="text-2xs text-danger">Enter the scale, for example 1:100.</p>}
          {!calOk && <p className="text-2xs text-danger">Enter both lengths to calibrate.</p>}
          {busy && (
            <Button variant="ghost" block disabled={stopping} onClick={cancel}>
              {stopping ? 'Stopping…' : 'Cancel'}
            </Button>
          )}
          <Button variant="primary" size="lg" block disabled={busy || !waiting.length || !ratioOk || !calOk} loading={busy} onClick={run}>
            {busy
              ? 'Converting…'
              : waiting.length
                ? `Convert ${waiting.length} PDF${waiting.length === 1 ? '' : 's'} to ${opts.format === 'dxf' ? 'DXF' : 'DWG'}`
                : 'Add PDFs to convert'}
          </Button>
        </section>
      )}

      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="label-mono">Recent conversions{history.length ? ` · ${history.length}` : ''}</h2>
        </div>
        {history.length === 0 ? (
          <p className="text-sm text-muted">Converted drawings show up here, and stay after you close the app.</p>
        ) : (
          history.map((item) => (
            <HistoryCard
              key={item.id}
              item={item}
              onView={(p) => openViewer(item, p)}
              onDelete={() => {
                removeDir(item.dir).catch(() => undefined);
                updateHistory((h) => h.filter((x) => x.id !== item.id));
              }}
            />
          ))
        )}
      </section>

      <div className="space-y-1 text-2xs text-muted">
        <p>Works offline: nothing leaves this {device()}. Only drawings made in CAD (vector PDFs) convert; scanned pages are refused.</p>
        <button type="button" className="underline h-9" onClick={() => setAbout(true)}>
          About PDF to CAD and licences
        </button>
      </div>

      <Modal open={about} onClose={() => setAbout(false)} title="About PDF to CAD" width={520}>
        <div className="space-y-3 text-xs max-h-[65vh] overflow-y-auto">
          <p>
            DWG files are written by <strong>GNU LibreDWG 0.14</strong> (dxf2dwg and dwg2dxf), free software under the GNU General Public License version 3. They run as separate
            programs inside this app; IHatePDF passes them a DXF file and reads the DWG back.
          </p>
          <p>
            Source code of LibreDWG 0.14:{' '}
            <a className="underline break-all" href="https://ftp.gnu.org/gnu/libredwg/libredwg-0.14.tar.xz">
              https://ftp.gnu.org/gnu/libredwg/libredwg-0.14.tar.xz
            </a>
            . Our one-line speed patch and the build scripts:{' '}
            <a className="underline break-all" href="https://github.com/Burthcer/IHatePDF/tree/main/third_party/libredwg">
              github.com/Burthcer/IHatePDF/tree/main/third_party/libredwg
            </a>
            ; the source is also attached to every IHatePDF release on GitHub.
          </p>
          <p>Copyright © Free Software Foundation, Inc. LibreDWG comes with ABSOLUTELY NO WARRANTY.</p>
          <p>
            <strong>Checks:</strong> every DWG is read back with LibreDWG and compared with what was written (Level 1). That does not prove AutoCAD opens it; please check important
            drawings in AutoCAD or DWG TrueView.
          </p>
          <details>
            <summary className="cursor-pointer font-medium h-9 flex items-center">GNU General Public License v3 (full text)</summary>
            <pre className="whitespace-pre-wrap font-mono text-2xs leading-snug">{GPL}</pre>
          </details>
        </div>
      </Modal>

      {viewing && <CadViewer item={viewing.item} page={viewing.page} onClose={closeViewer} />}
    </div>
  );
}
