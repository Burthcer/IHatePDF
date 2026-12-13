/**
 * In-app viewer: the original PDF page, the converted drawing read back from the DWG (LibreDWG
 * dwg2dxf), or both (side by side with one shared zoom/pan, or on top of each other).
 * A Level 1 preview: what LibreDWG reads back, drawn simply; not how AutoCAD will show it.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Layers, Maximize, Minus, Moon, Plus, Ruler, Sun, X } from 'lucide-react';
import { Button, IconButton, Notice, Segmented, Spinner } from '../../components/ui';
import { baseName, preview, renderPage, unitsPerMm, type CadItem, type CadPage, type PreviewData } from './cad';

type Mode = 'pdf' | 'dwg' | 'compare';
type View = { cx: number; cy: number; s: number };
type Pt = [number, number];

interface Scene {
  strokes: { key: string; layer: string; color: number; dashed: boolean; path: Path2D }[];
  fills: { layer: string; color: number; path: Path2D }[];
  texts: { layer: string; color: number; x: number; y: number; h: number; rot: number; wf: number; s: string }[];
}

function buildScene(d: PreviewData): Scene {
  const strokes = new Map<string, Scene['strokes'][number]>();
  const fills = new Map<string, Scene['fills'][number]>();
  const texts: Scene['texts'] = [];
  const stroke = (layer: string, color: number, dashed: boolean) => {
    const key = `${layer}|${color}|${dashed}`;
    let g = strokes.get(key);
    if (!g) strokes.set(key, (g = { key, layer, color, dashed, path: new Path2D() }));
    return g.path;
  };
  for (const e of d.entities) {
    const p = e.p;
    switch (e.t) {
      case 'L': {
        const q = stroke(e.l, e.c, !!e.d);
        q.moveTo(p[0], p[1]);
        q.lineTo(p[2], p[3]);
        break;
      }
      case 'P': {
        const q = stroke(e.l, e.c, !!e.d);
        q.moveTo(p[0], p[1]);
        for (let i = 2; i < p.length; i += 2) q.lineTo(p[i], p[i + 1]);
        if (e.cl) q.lineTo(p[0], p[1]);
        break;
      }
      case 'C': {
        const q = stroke(e.l, e.c, !!e.d);
        q.moveTo(p[0] + p[2], p[1]);
        q.arc(p[0], p[1], p[2], 0, Math.PI * 2);
        break;
      }
      case 'A': {
        const q = stroke(e.l, e.c, !!e.d);
        const a0 = (p[3] * Math.PI) / 180;
        let a1 = (p[4] * Math.PI) / 180;
        if (a1 <= a0) a1 += Math.PI * 2; // DXF arcs run counter-clockwise from start to end
        q.moveTo(p[0] + p[2] * Math.cos(a0), p[1] + p[2] * Math.sin(a0));
        q.arc(p[0], p[1], p[2], a0, a1);
        break;
      }
      case 'S': {
        const key = `${e.l}|${e.c}`;
        let g = fills.get(key);
        if (!g) fills.set(key, (g = { layer: e.l, color: e.c, path: new Path2D() }));
        g.path.moveTo(p[0], p[1]);
        for (let i = 2; i < p.length; i += 2) g.path.lineTo(p[i], p[i + 1]);
        g.path.closePath();
        break;
      }
      case 'T':
        texts.push({ layer: e.l, color: e.c, x: p[0], y: p[1], h: p[2], rot: p[3], wf: p[4] || 1, s: e.s ?? '' });
        break;
    }
  }
  return { strokes: [...strokes.values()], fills: [...fills.values()], texts };
}

const BG = { dark: '#1d2127', paper: '#ffffff' };

interface PaneProps {
  view: View;
  setView: (v: View) => void;
  scene: Scene | null;
  data: PreviewData | null;
  pdf: HTMLImageElement | null;
  pageRect: [number, number]; // page size in drawing units
  showPdf: boolean;
  showDwg: boolean;
  overlay: boolean;
  hidden: Set<string>;
  dark: boolean;
  measure: Pt[];
  onTap: (p: Pt) => void;
  label?: string;
}

function Pane({ view, setView, scene, data, pdf, pageRect, showPdf, showDwg, overlay, hidden, dark, measure, onTap, label }: PaneProps) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState({ w: 1, h: 1 });

  useEffect(() => {
    const el = canvas.current!;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth || 1, h: el.clientHeight || 1 }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Screen <-> drawing (y up in the drawing).
  const toModel = useCallback((x: number, y: number): Pt => [view.cx + (x - size.w / 2) / view.s, view.cy - (y - size.h / 2) / view.s], [view, size]);

  useEffect(() => {
    const el = canvas.current;
    if (!el) return;
    const dpr = window.devicePixelRatio || 1;
    el.width = Math.round(size.w * dpr);
    el.height = Math.round(size.h * dpr);
    const ctx = el.getContext('2d')!;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = showDwg && !showPdf ? (dark ? BG.dark : BG.paper) : '#ffffff';
    if (showDwg && overlay) ctx.fillStyle = dark ? BG.dark : BG.paper;
    ctx.fillRect(0, 0, el.width, el.height);
    const s = view.s * dpr;
    const tx = (size.w / 2 - view.cx * view.s) * dpr;
    const ty = (size.h / 2 + view.cy * view.s) * dpr;
    ctx.setTransform(s, 0, 0, -s, tx, ty);

    if (showPdf && pdf) {
      ctx.save();
      ctx.globalAlpha = showDwg ? 0.45 : 1;
      ctx.translate(0, pageRect[1]);
      ctx.scale(1, -1);
      ctx.drawImage(pdf, 0, 0, pageRect[0], pageRect[1]);
      ctx.restore();
    }
    if (showDwg && scene && data) {
      const pal = showPdf && !dark ? data.paletteLight : dark ? data.paletteDark : data.paletteLight;
      const col = (c: number) => (overlay ? (dark ? '#ff6b6b' : '#d11a2a') : (pal[String(c)] ?? (dark ? '#f8fafc' : '#0f172a')));
      ctx.lineWidth = 1 / s;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      for (const f of scene.fills) {
        if (hidden.has(f.layer)) continue;
        ctx.fillStyle = col(f.color);
        ctx.fill(f.path);
      }
      for (const g of scene.strokes) {
        if (hidden.has(g.layer)) continue;
        ctx.strokeStyle = col(g.color);
        ctx.setLineDash(g.dashed ? [6 / s, 4 / s] : []);
        ctx.stroke(g.path);
      }
      ctx.setLineDash([]);
      // Text in screen space (crisp at any zoom; skipped when too small to read).
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      for (const t of scene.texts) {
        if (hidden.has(t.layer)) continue;
        const px = t.h * s;
        if (px < 4) continue;
        const x = t.x * s + tx;
        const y = -t.y * s + ty;
        if (x < -2000 || x > el.width + 2000 || y < -2000 || y > el.height + 2000) continue;
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate((-t.rot * Math.PI) / 180);
        ctx.scale(t.wf, 1);
        ctx.fillStyle = col(t.color);
        ctx.font = `${px / 0.72}px sans-serif`; // TEXT height is the capital height (~0.72 em)
        ctx.textBaseline = 'alphabetic';
        ctx.fillText(t.s, 0, 0);
        ctx.restore();
      }
    }
    // Measure line.
    if (measure.length) {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const scr = measure.map(([x, y]) => [size.w / 2 + (x - view.cx) * view.s, size.h / 2 - (y - view.cy) * view.s]);
      ctx.strokeStyle = '#f59e0b';
      ctx.fillStyle = '#f59e0b';
      ctx.lineWidth = 2;
      ctx.beginPath();
      scr.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
      ctx.stroke();
      scr.forEach(([x, y]) => {
        ctx.beginPath();
        ctx.arc(x, y, 5, 0, Math.PI * 2);
        ctx.fill();
      });
    }
  }, [view, size, scene, data, pdf, pageRect, showPdf, showDwg, overlay, hidden, dark, measure]);

  // Gestures: one finger pans, two pinch-zoom, a tap (no movement) measures.
  const pointers = useRef(new Map<number, Pt>());
  const start = useRef<{ view: View; pts: Pt[]; moved: boolean } | null>(null);
  const local = (e: React.PointerEvent): Pt => {
    const r = canvas.current!.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  };
  const onDown = (e: React.PointerEvent) => {
    canvas.current!.setPointerCapture(e.pointerId);
    pointers.current.set(e.pointerId, local(e));
    start.current = { view, pts: [...pointers.current.values()], moved: pointers.current.size > 1 };
  };
  const onMove = (e: React.PointerEvent) => {
    if (!pointers.current.has(e.pointerId) || !start.current) return;
    pointers.current.set(e.pointerId, local(e));
    const pts = [...pointers.current.values()];
    const st = start.current;
    if (pts.length === 1 && st.pts.length === 1) {
      const dx = pts[0][0] - st.pts[0][0];
      const dy = pts[0][1] - st.pts[0][1];
      if (Math.hypot(dx, dy) > 6) st.moved = true;
      if (st.moved) setView({ ...st.view, cx: st.view.cx - dx / st.view.s, cy: st.view.cy + dy / st.view.s });
    } else if (pts.length >= 2 && st.pts.length >= 2) {
      st.moved = true;
      const d0 = Math.hypot(st.pts[0][0] - st.pts[1][0], st.pts[0][1] - st.pts[1][1]) || 1;
      const d1 = Math.hypot(pts[0][0] - pts[1][0], pts[0][1] - pts[1][1]) || 1;
      const s = Math.min(Math.max(st.view.s * (d1 / d0), 1e-4), 1e6);
      const m0: Pt = [(st.pts[0][0] + st.pts[1][0]) / 2, (st.pts[0][1] + st.pts[1][1]) / 2];
      const m1: Pt = [(pts[0][0] + pts[1][0]) / 2, (pts[0][1] + pts[1][1]) / 2];
      // The drawing point under the first midpoint stays under the fingers.
      const ax = st.view.cx + (m0[0] - size.w / 2) / st.view.s;
      const ay = st.view.cy - (m0[1] - size.h / 2) / st.view.s;
      setView({ s, cx: ax - (m1[0] - size.w / 2) / s, cy: ay + (m1[1] - size.h / 2) / s });
    }
  };
  const onUp = (e: React.PointerEvent) => {
    const st = start.current;
    const p = pointers.current.get(e.pointerId);
    pointers.current.delete(e.pointerId);
    if (st && !st.moved && p && pointers.current.size === 0) onTap(toModel(p[0], p[1]));
    start.current = pointers.current.size ? { view, pts: [...pointers.current.values()], moved: true } : null;
  };
  const onWheel = (e: React.WheelEvent) => {
    const [x, y] = local(e as unknown as React.PointerEvent);
    const k = Math.exp(-e.deltaY * 0.0015);
    const [ax, ay] = toModel(x, y);
    const s = view.s * k;
    setView({ s, cx: ax - (x - size.w / 2) / s, cy: ay + (y - size.h / 2) / s });
  };

  return (
    <div className="relative flex-1 min-h-0 min-w-0 overflow-hidden">
      <canvas
        ref={canvas}
        className="block w-full h-full touch-none"
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={onUp}
        onWheel={onWheel}
      />
      {label && <span className="absolute left-2 top-2 text-2xs font-mono px-1.5 py-0.5 rounded bg-ink/70 text-paper pointer-events-none">{label}</span>}
    </div>
  );
}

export function CadViewer({ item, page, onClose }: { item: CadItem; page: CadPage; onClose: () => void }) {
  const file = page.outputDwg ?? page.outputDxf ?? '';
  const [data, setData] = useState<PreviewData | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [pdf, setPdf] = useState<HTMLImageElement | null>(null);
  const [mode, setMode] = useState<Mode>('dwg');
  const [overlay, setOverlay] = useState(false);
  const [dark, setDark] = useState(true);
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  const [layersOpen, setLayersOpen] = useState(false);
  const [measuring, setMeasuring] = useState(false);
  const [measure, setMeasure] = useState<Pt[]>([]);
  const [view, setView] = useState<View>({ cx: 0, cy: 0, s: 1 });
  const [landscape, setLandscape] = useState(window.innerWidth > window.innerHeight);
  const area = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const on = () => setLandscape(window.innerWidth > window.innerHeight);
    window.addEventListener('resize', on);
    return () => window.removeEventListener('resize', on);
  }, []);

  useEffect(() => {
    let live = true;
    if (file)
      preview(file)
        .then((d) => live && (d.ok ? setData(d) : setErr(d.error ?? 'This file could not be read back.')))
        .catch((e) => live && setErr(String(e?.message ?? e)));
    else setErr('There is no converted file for this page.');
    renderPage(`${item.dir}/source.pdf`, page.page, 2400)
      .then((r) => {
        const img = new Image();
        img.onload = () => live && setPdf(img);
        img.src = r.url;
      })
      .catch(() => undefined); // the original is optional; the DWG still shows
    return () => {
      live = false;
    };
  }, [file, item.dir, page.page]);

  const scene = useMemo(() => (data ? buildScene(data) : null), [data]);
  const k = unitsPerMm(item.options);
  const pageRect: [number, number] = [page.widthMm * k, page.heightMm * k];

  const fit = useCallback(() => {
    const el = area.current;
    if (!el) return;
    let [x0, y0, x1, y1] = data?.bbox ?? [0, 0, pageRect[0], pageRect[1]];
    if (mode !== 'dwg' || !data) {
      x0 = Math.min(x0, 0);
      y0 = Math.min(y0, 0);
      x1 = Math.max(x1, pageRect[0]);
      y1 = Math.max(y1, pageRect[1]);
    }
    const split = mode === 'compare' && !overlay;
    const w = el.clientWidth / (split && landscape ? 2 : 1);
    const h = el.clientHeight / (split && !landscape ? 2 : 1);
    const s = Math.min(w / Math.max(x1 - x0, 1e-9), h / Math.max(y1 - y0, 1e-9)) * 0.92;
    setView({ cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, s });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, mode, overlay, landscape, pageRect[0], pageRect[1]]);

  const fitted = useRef(false);
  useEffect(() => {
    if (data && !fitted.current) {
      fitted.current = true;
      fit();
    }
  }, [data, fit]);
  useEffect(() => {
    if (fitted.current) fit();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, overlay, landscape]);

  const zoom = (f: number) => setView((v) => ({ ...v, s: v.s * f }));
  const onTap = (p: Pt) => {
    if (!measuring) return;
    setMeasure((m) => (m.length >= 2 ? [p] : [...m, p]));
  };
  const dist = measure.length === 2 ? Math.hypot(measure[1][0] - measure[0][0], measure[1][1] - measure[0][1]) : null;
  const unit = data?.unit ?? 'mm';

  const pane = (showPdf: boolean, showDwg: boolean, label?: string) => (
    <Pane
      view={view}
      setView={setView}
      scene={scene}
      data={data}
      pdf={pdf}
      pageRect={pageRect}
      showPdf={showPdf}
      showDwg={showDwg}
      overlay={showPdf && showDwg}
      hidden={hidden}
      dark={dark}
      measure={measure}
      onTap={onTap}
      label={label}
    />
  );

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-paper" role="dialog" aria-label="Drawing viewer">
      <div className="pt-safe border-b border-line shrink-0">
      <div className="flex items-center gap-1 px-2 h-12">
        <IconButton label="Back" onClick={onClose}>
          <ArrowLeft className="w-5 h-5" />
        </IconButton>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium truncate">{baseName(file)}</p>
          <p className="text-2xs text-muted truncate">
            {item.pageCount > 1 ? `Page ${page.page} of ${item.pageCount} · ` : ''}
            {data ? `${data.totalEntities} objects · ${unit}` : 'Reading…'}
          </p>
        </div>
      </div>
      </div>

      <div className="px-3 py-2 space-y-2 shrink-0">
        <Segmented<Mode>
          value={mode}
          onChange={setMode}
          options={[
            { value: 'pdf', label: 'Original PDF' },
            { value: 'dwg', label: page.outputDwg ? 'Converted DWG' : 'Converted DXF' },
            { value: 'compare', label: 'Compare' },
          ]}
        />
        {mode === 'compare' && (
          <Segmented<'split' | 'overlay'>
            size="sm"
            value={overlay ? 'overlay' : 'split'}
            onChange={(v) => setOverlay(v === 'overlay')}
            options={[
              { value: 'split', label: 'Side by side' },
              { value: 'overlay', label: 'On top' },
            ]}
          />
        )}
      </div>

      <div ref={area} className={`relative flex-1 min-h-0 flex ${landscape ? 'flex-row' : 'flex-col'} border-y border-line`}>
        {err ? (
          <div className="m-4">
            <Notice tone="error" title="Can't show this drawing">
              {err}
            </Notice>
          </div>
        ) : !data ? (
          <div className="flex-1 flex items-center justify-center gap-2 text-sm text-muted">
            <Spinner /> Reading the drawing back…
          </div>
        ) : mode === 'pdf' ? (
          pane(true, false)
        ) : mode === 'dwg' ? (
          pane(false, true)
        ) : overlay ? (
          pane(true, true, 'PDF + drawing')
        ) : (
          <>
            {pane(true, false, 'PDF')}
            <div className={landscape ? 'w-px bg-line-strong' : 'h-px bg-line-strong'} />
            {pane(false, true, page.outputDwg ? 'DWG' : 'DXF')}
          </>
        )}
        {mode === 'pdf' && !pdf && data && (
          <p className="absolute inset-x-0 bottom-3 text-center text-2xs text-muted">The original PDF is no longer available.</p>
        )}
        {measuring && (
          <div className="absolute left-1/2 -translate-x-1/2 top-2 px-3 py-1.5 rounded-full bg-ink text-paper text-xs font-mono shadow-float">
            {dist !== null ? `${dist.toFixed(unit === 'm' ? 3 : 2)} ${unit}` : measure.length ? 'Tap the second point' : 'Tap the first point'}
          </div>
        )}
        {layersOpen && data && (
          <div className="absolute right-2 bottom-2 w-64 max-h-[60%] overflow-y-auto bg-panel border border-line-strong rounded-md shadow-float p-2 z-10">
            <div className="flex items-center justify-between px-1 pb-1">
              <p className="label-mono">Layers · {data.layers.length}</p>
              <IconButton label="Close layers" size="sm" onClick={() => setLayersOpen(false)}>
                <X className="w-4 h-4" />
              </IconButton>
            </div>
            {data.layers.map((l) => (
              <label key={l.name} className="flex items-center gap-2 px-1 h-9 text-sm">
                <input
                  type="checkbox"
                  checked={!hidden.has(l.name)}
                  onChange={(e) =>
                    setHidden((h) => {
                      const n = new Set(h);
                      if (e.target.checked) n.delete(l.name);
                      else n.add(l.name);
                      return n;
                    })
                  }
                />
                <span className="w-3 h-3 rounded-sm border border-line-strong shrink-0" style={{ background: (dark ? data.paletteDark : data.paletteLight)[String(l.aci)] ?? '#888' }} />
                <span className="flex-1 truncate">{l.name}</span>
                <span className="font-mono text-2xs text-muted">{l.count}</span>
              </label>
            ))}
            <Button size="sm" variant="ghost" block onClick={() => setHidden(new Set())}>
              Show all
            </Button>
          </div>
        )}
      </div>

      <div className="flex items-center justify-between gap-1 px-2 h-14 pb-safe shrink-0">
        <div className="flex items-center gap-1">
          <IconButton label="Fit to screen" onClick={fit}>
            <Maximize className="w-5 h-5" />
          </IconButton>
          <IconButton label="Zoom out" onClick={() => zoom(1 / 1.5)}>
            <Minus className="w-5 h-5" />
          </IconButton>
          <IconButton label="Zoom in" onClick={() => zoom(1.5)}>
            <Plus className="w-5 h-5" />
          </IconButton>
          <IconButton label="Layers" active={layersOpen} disabled={!data || mode === 'pdf'} onClick={() => setLayersOpen((o) => !o)}>
            <Layers className="w-5 h-5" />
          </IconButton>
          <IconButton label={dark ? 'White paper background' : 'Dark CAD background'} disabled={mode === 'pdf'} onClick={() => setDark((d) => !d)}>
            {dark ? <Sun className="w-5 h-5" /> : <Moon className="w-5 h-5" />}
          </IconButton>
          <IconButton
            label="Measure a distance"
            active={measuring}
            onClick={() => {
              setMeasuring((m) => !m);
              setMeasure([]);
            }}
          >
            <Ruler className="w-5 h-5" />
          </IconButton>
        </div>
        <span className="text-2xs font-mono text-muted text-right leading-tight">
          Level 1
          <br />
          preview
        </span>
      </div>
    </div>
  );
}
