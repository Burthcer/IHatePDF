/** PDF to CAD: Rust commands, the Kotlin `IhpCad` bridge, settings and the history. */

export interface CadOptions {
  scaleMode: 'paper_mm' | 'ratio' | 'calibrate';
  scaleRatio: number;
  calPaperMm: number;
  calRealDist: number;
  units: 'mm' | 'm' | 'ft';
  layerMode: 'auto' | 'by_color' | 'single';
  keepDxf: boolean;
  format: 'dwg' | 'dxf';
}

export const DEFAULT_OPTIONS: CadOptions = {
  scaleMode: 'paper_mm',
  scaleRatio: 100,
  calPaperMm: 100,
  calRealDist: 100,
  units: 'mm',
  layerMode: 'auto',
  // DWG only by default; a .dxf copy is an opt-in in Settings.
  keepDxf: false,
  format: 'dwg',
};

export interface Level1 {
  passed: boolean;
  entityMatch?: boolean;
  textMatch?: boolean;
  layerMatch?: boolean;
  colorMatch?: boolean;
  lengthRelError?: number;
  entities?: number;
  error?: string;
}

export interface CadPage {
  page: number;
  status: 'ok' | 'rejected_raster' | 'error' | 'cancelled';
  classification: string;
  widthMm: number;
  heightMm: number;
  rotation: number;
  outputDwg?: string;
  outputDxf?: string;
  error?: string;
  warnings: string[];
  totalEntities: number;
  entityCounts: Record<string, number>;
  layers?: string[];
  usedPdfLayers?: boolean;
  textCount?: number;
  scaleNote?: string;
  level1?: Level1;
}

export interface CadItem {
  id: string;
  dir: string;
  name: string;
  date: number;
  status: 'ok' | 'partial' | 'rejected_raster' | 'error' | 'cancelled';
  pageCount: number;
  pages: CadPage[];
  warnings: string[];
  error?: string | null;
  options: CadOptions;
}

interface CadSide {
  libDir(): string;
  takeFiles(): string;
  shareFile(path: string, name: string): boolean;
  openFile(path: string, name: string): boolean;
}
interface AndroidSide {
  save(path: string, name: string): string;
}
type Invoke = (cmd: string, args?: unknown) => Promise<any>;
interface TauriGlobal {
  core: { invoke: Invoke };
  event: { listen: (name: string, cb: (e: { payload: any }) => void) => Promise<() => void> };
}

const w = window as unknown as { IhpCad?: CadSide; IhpAndroid?: AndroidSide; __TAURI__?: TauriGlobal };
const invoke: Invoke = (cmd, args) => {
  if (!w.__TAURI__) return Promise.reject(new Error('PDF to CAD needs the IHatePDF app (phone or PC).'));
  return w.__TAURI__.core.invoke(cmd, args);
};
const libDir = () => w.IhpCad?.libDir() ?? '';

export const cadAvailable = () => !!w.IhpCad && !!w.__TAURI__;

export function convert(job: string, pdf: string, name: string, options: CadOptions): Promise<CadItem> {
  return invoke('cad_convert', { job, pdf, name, options, libDir: libDir() }).then((r) => ({
    id: r.id,
    dir: r.dir,
    name,
    date: Date.now(),
    status: r.status,
    pageCount: r.pageCount,
    pages: r.pages ?? [],
    warnings: r.warnings ?? [],
    error: r.error,
    options,
  }));
}

export function onProgress(cb: (p: { job: string; page: number; pages: number }) => void): () => void {
  let off: (() => void) | null = null;
  let gone = false;
  w.__TAURI__?.event.listen('ihp:cad-progress', (e) => cb(e.payload)).then((f) => (gone ? f() : (off = f)));
  return () => {
    gone = true;
    off?.();
  };
}

export interface PreviewEntity {
  t: 'L' | 'P' | 'C' | 'A' | 'S' | 'T';
  l: string;
  c: number;
  d?: boolean;
  cl?: boolean;
  p: number[];
  s?: string;
}
export interface PreviewData {
  ok: boolean;
  error?: string;
  unit: string;
  bbox: [number, number, number, number];
  totalEntities: number;
  shownEntities: number;
  truncated: boolean;
  layers: { name: string; count: number; aci: number }[];
  paletteDark: Record<string, string>;
  paletteLight: Record<string, string>;
  entities: PreviewEntity[];
}

/** Stops the conversion that is running (LibreDWG is killed, nothing half-made is kept). */
export const cancelConversion = (): Promise<void> => invoke('cad_cancel');

export const preview = (file: string): Promise<PreviewData> => invoke('cad_preview', { file, libDir: libDir() });
export const renderPage = (pdf: string, page: number, maxPx: number): Promise<{ url: string; width: number; height: number }> =>
  invoke('cad_render', { pdf, page, maxPx });
export const removeDir = (dir: string): Promise<void> => invoke('cad_delete', { dir });

/** PDFs shared or opened from other apps, waiting for the CAD screen. */
export interface Incoming {
  path: string;
  name: string;
  size: number;
}
const waiting: Incoming[] = [];
export function takeIncoming(): Incoming[] {
  try {
    waiting.push(...(JSON.parse(w.IhpCad?.takeFiles() ?? '[]') as Incoming[]));
  } catch {
    /* nothing new */
  }
  return waiting.splice(0);
}
/** True when something was shared to the app (then the CAD screen should open). */
export function peekIncoming(): boolean {
  try {
    waiting.push(...(JSON.parse(w.IhpCad?.takeFiles() ?? '[]') as Incoming[]));
  } catch {
    /* nothing new */
  }
  return waiting.length > 0;
}

export const baseName = (path: string) => path.split(/[\\/]/).pop() ?? path;

/** Copy to Downloads/IHatePDF; returns the name Android gave it ("" if it failed). */
export const saveToDownloads = async (path: string, name: string): Promise<string> =>
  w.IhpAndroid ? w.IhpAndroid.save(path, name) : invoke('cad_save', { file: path, name }).catch(() => '');
/** "phone" or "computer", for the screen's wording. */
export const device = () => (w.IhpAndroid ? 'phone' : 'computer');
export const shareFile = (path: string, name: string) => !!w.IhpCad?.shareFile(path, name);
export const openFile = (path: string, name: string) => !!w.IhpCad?.openFile(path, name);

// Settings and history stay on the phone (WebView storage survives restarts).
const OPT_KEY = 'ihp.cad.options';
const HIST_KEY = 'ihp.cad.history';
const KEEP = 60;

export function loadOptions(): CadOptions {
  try {
    return { ...DEFAULT_OPTIONS, ...JSON.parse(localStorage.getItem(OPT_KEY) ?? '{}') };
  } catch {
    return { ...DEFAULT_OPTIONS };
  }
}
export function saveOptions(o: CadOptions) {
  try {
    localStorage.setItem(OPT_KEY, JSON.stringify(o));
  } catch {
    /* storage blocked: settings reset next time */
  }
}

export function loadHistory(): CadItem[] {
  try {
    const v = JSON.parse(localStorage.getItem(HIST_KEY) ?? '[]');
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}
export function saveHistory(items: CadItem[]) {
  const keep = items.slice(0, KEEP);
  // The oldest items past the limit lose their files too.
  items.slice(KEEP).forEach((i) => removeDir(i.dir).catch(() => undefined));
  try {
    localStorage.setItem(HIST_KEY, JSON.stringify(keep));
  } catch {
    /* storage full: the list just isn't remembered */
  }
}

/** Drawing units per paper mm, for placing the PDF page under the DWG in the viewer. */
const PER_MM = { mm: 1, m: 1 / 1000, ft: 1 / 304.8 } as const;
export const UNIT_NAME = { mm: 'mm', m: 'metres', ft: 'feet' } as const;

export function unitsPerMm(o: CadOptions): number {
  if (o.scaleMode === 'ratio' && o.scaleRatio > 0) return o.scaleRatio * (PER_MM[o.units] ?? 1);
  if (o.scaleMode === 'calibrate' && o.calPaperMm > 0 && o.calRealDist > 0) return o.calRealDist / o.calPaperMm;
  return 1;
}

export function scaleLabel(o: CadOptions): string {
  if (o.scaleMode === 'ratio' && o.scaleRatio > 0) return `1:${o.scaleRatio} · ${UNIT_NAME[o.units] ?? 'mm'}`;
  if (o.scaleMode === 'calibrate') return `Calibrated · ${o.calPaperMm} mm = ${o.calRealDist} ${o.units}`;
  return 'Paper size 1:1 · mm';
}

export const layerLabel = (o: CadOptions) => (o.layerMode === 'by_color' ? 'Layers by colour' : o.layerMode === 'single' ? 'One layer' : 'Layers: automatic');
