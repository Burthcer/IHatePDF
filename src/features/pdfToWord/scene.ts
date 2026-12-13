/**
 * Everything drawn on a PDF page, in viewer space (points, top-down): text runs with their font and
 * colour, straight lines and filled rectangles, pictures, and other vector shapes. Read with pdf.js;
 * colours come from comparing the page rendered with and without its text.
 */
import { OPS, Util } from 'pdfjs-dist/legacy/build/pdf.mjs';
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import type { FontFact } from './fontFacts';
import type { TextItem } from 'pdfjs-dist/types/src/display/api';
import { canvasBlob } from '../../services/canvasBlob';

export interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface Run extends Box {
  text: string;
  base: number; // baseline
  size: number;
  font: string; // family name Word knows
  bold: boolean;
  italic: boolean;
  mono: boolean;
  color: string; // RRGGBB
  underline?: boolean;
  strike?: boolean;
  highlight?: string;
  link?: string;
}

/** An axis-aligned filled or stroked rectangle; straight lines are thin ones. */
export interface Rect extends Box {
  color: string;
  stroke: boolean;
}

export interface Scene {
  number: number;
  width: number;
  height: number;
  runs: Run[];
  rects: Rect[];
  images: Box[];
  shapes: Box[];
  /** Painted from edge to edge (a slide background, a poster). */
  painted: boolean;
}

const TEXT_OPS = new Set([OPS.showText, OPS.showSpacedText, OPS.nextLineShowText, OPS.nextLineSetSpacingShowText]);
const IMAGE_OPS = new Set([OPS.paintImageXObject, OPS.paintInlineImageXObject, OPS.paintImageMaskXObject, OPS.paintImageXObjectRepeat]);
const FILL_OPS = new Set([OPS.fill, OPS.eoFill, OPS.fillStroke, OPS.eoFillStroke, OPS.closeFillStroke, OPS.closeEOFillStroke]);
const STROKE_OPS = new Set([OPS.stroke, OPS.closeStroke, OPS.fillStroke, OPS.eoFillStroke, OPS.closeFillStroke, OPS.closeEOFillStroke]);
const SAMPLE_SCALE = 1;

const hex = (v: unknown, fallback: string) => (typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? v.slice(1).toUpperCase() : fallback);

const FAMILIES: Array<[RegExp, string]> = [
  [/^arial(mt)?$/i, 'Arial'],
  [/^arialnarrow/i, 'Arial Narrow'],
  [/^arialunicode/i, 'Arial Unicode MS'],
  [/^timesnewroman/i, 'Times New Roman'],
  [/^times/i, 'Times New Roman'],
  [/^helvetica/i, 'Arial'],
  [/^couriernew/i, 'Courier New'],
  [/^courier/i, 'Courier New'],
  [/^calibrilight/i, 'Calibri Light'],
  [/^segoeui/i, 'Segoe UI'],
  [/^nirmalaui/i, 'Nirmala UI'],
  [/^(cm|sf)tt/i, 'Courier New'], // LaTeX typewriter
  [/^(cm|sfrm|lmroman|nimbusrom)/i, 'Times New Roman'], // LaTeX and friends
  [/^(nimbussan|liberationsans|dejavusans(?!mono))/i, 'Arial'],
  [/^liberationserif/i, 'Times New Roman'],
  [/^(liberationmono|dejavusansmono|nimbusmon)/i, 'Courier New'],
];

/** "BCDEEE+TimesNewRomanPS-BoldItalicMT" → "Times New Roman". */
export function wordFamily(pdfName: string, mono: boolean, serif: boolean): string {
  const bare = pdfName.replace(/^[A-Z]{6}\+/, '').replace(/[,-]?(bold|italic|oblique|regular|roman|medium|semibold|black|boldital|it|bd)+(mt)?$/i, '').replace(/(PSMT|PS|MT)$/, '').replace(/[-,](PSMT|PS|MT|BoldMT|ItalicMT|Bold|Italic|BoldItalic|Regular)$/i, '').replace(/PS$/, '');
  const key = bare.replace(/[\s_-]/g, '');
  for (const [re, name] of FAMILIES) if (re.test(key)) return name;
  if (!bare || /^g_d\d|^f\d+$|^tt\d|identity/i.test(bare)) return mono ? 'Courier New' : serif ? 'Times New Roman' : 'Calibri';
  return bare.replace(/_/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').trim();
}

function fontOf(page: PDFPageProxy, id: string, fallback: string, facts?: Map<string, FontFact>) {
  let name = '';
  let bold = false;
  let italic = false;
  try {
    if (page.commonObjs.has(id)) {
      const f = page.commonObjs.get(id) as { name?: string; bold?: boolean; italic?: boolean; black?: boolean };
      name = (f?.name ?? '').replace(/^[A-Z]{6}\+/, '');
      bold = !!(f?.bold || f?.black);
      italic = !!f?.italic;
    }
  } catch {
    // font not resolved: fall back to the generic family
  }
  // The font program's own name beats a renamed one (CIDFont+F3).
  const fact = facts?.get(name) ?? facts?.get(name.replace(/^[A-Z]{6}\+/, ''));
  const lower = name.toLowerCase();
  if (/bold|black|heavy|semibold|demi/.test(lower)) bold = true;
  if (/italic|oblique/.test(lower)) italic = true;
  if (fact) {
    bold ||= fact.bold;
    italic ||= fact.italic;
  }
  const mono = fact?.mono || /mono|courier|consol|typewriter|cmtt|sftt/.test(lower) || fallback === 'monospace';
  const serif = !mono && ((/times|serif|roman|georgia|garamond|cambria|minion|book|^cm/.test(lower) && !/sans/.test(lower)) || fallback === 'serif');
  return { family: fact ? wordFamily(fact.family.replace(/\s/g, ''), mono, serif) : wordFamily(name, mono, serif), bold, italic, mono };
}

type Matrix = number[];
const apply = (m: Matrix, x: number, y: number): [number, number] => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];

interface Graphics {
  /** Fill colours text was drawn with. */
  inks: string[];
  rects: Rect[];
  images: Box[];
  shapes: Box[];
}

const boxOf = (pts: Array<[number, number]>): Box => ({
  x0: Math.min(...pts.map((p) => p[0])),
  y0: Math.min(...pts.map((p) => p[1])),
  x1: Math.max(...pts.map((p) => p[0])),
  y1: Math.max(...pts.map((p) => p[1])),
});

/** Walks the operator list, tracking the transform, clip and colours. */
function readGraphics(ops: { fnArray: number[]; argsArray: unknown[] }, view: Matrix, width: number, height: number): Graphics {
  const rects: Rect[] = [];
  const images: Box[] = [];
  const shapes: Box[] = [];
  const inks = new Set<string>();
  let state = { ctm: [1, 0, 0, 1, 0, 0] as Matrix, fill: '000000' as string | null, stroke: '000000' as string | null, clip: { x0: 0, y0: 0, x1: width, y1: height } as Box, lineWidth: 1 };
  const stack: (typeof state)[] = [];
  let clipNext = false;

  const clipped = (b: Box): Box | null => {
    const c = state.clip;
    const r = { x0: Math.max(b.x0, c.x0), y0: Math.max(b.y0, c.y0), x1: Math.min(b.x1, c.x1), y1: Math.min(b.y1, c.y1) };
    return r.x1 >= r.x0 && r.y1 >= r.y0 ? r : null;
  };
  const addRect = (b: Box, color: string, stroke: boolean) => {
    const c = clipped(b);
    if (c && color !== 'FFFFFF') rects.push({ ...c, color, stroke });
  };

  for (let i = 0; i < ops.fnArray.length; i++) {
    const fn = ops.fnArray[i];
    const args = ops.argsArray[i] as any[];
    if (fn === OPS.save || fn === OPS.beginGroup) stack.push({ ...state });
    else if (fn === OPS.restore || fn === OPS.endGroup || fn === OPS.paintFormXObjectEnd) state = stack.pop() ?? state;
    else if (fn === OPS.transform) state.ctm = Util.transform(state.ctm, args as number[]);
    else if (fn === OPS.paintFormXObjectBegin) {
      stack.push({ ...state });
      if (args?.[0]?.length === 6) state.ctm = Util.transform(state.ctm, args[0]);
    } else if (fn === OPS.setFillRGBColor) state.fill = hex(args[0], state.fill ?? '000000');
    else if (fn === OPS.setStrokeRGBColor) state.stroke = hex(args[0], state.stroke ?? '000000');
    else if (fn === OPS.setFillTransparent) state.fill = null;
    else if (fn === OPS.setStrokeTransparent) state.stroke = null;
    else if (fn === OPS.setFillColorN) state.fill = 'PATTERN';
    else if (fn === OPS.setLineWidth) state.lineWidth = args[0];
    else if (fn === OPS.clip || fn === OPS.eoClip) clipNext = true;
    else if (TEXT_OPS.has(fn)) {
      if (state.fill && state.fill !== 'PATTERN') inks.add(state.fill);
    } else if (fn === OPS.shadingFill) shapes.push({ ...state.clip });
    else if (IMAGE_OPS.has(fn)) {
      const m = Util.transform(view, state.ctm);
      const box = clipped(boxOf([apply(m, 0, 0), apply(m, 1, 0), apply(m, 0, 1), apply(m, 1, 1)]));
      if (box && box.x1 - box.x0 >= 4 && box.y1 - box.y0 >= 4) images.push(box);
    } else if (fn === OPS.constructPath) {
      const paint = args[0] as number;
      const data = args[1]?.[0];
      const minMax = args[2] as number[] | null;
      const m = Util.transform(view, state.ctm);
      const whole = minMax ? boxOf([apply(m, minMax[0], minMax[1]), apply(m, minMax[2], minMax[1]), apply(m, minMax[0], minMax[3]), apply(m, minMax[2], minMax[3])]) : null;
      if (clipNext && whole) state.clip = clipped(whole) ?? { x0: 0, y0: 0, x1: 0, y1: 0 };
      clipNext = false;
      const fills = FILL_OPS.has(paint) && state.fill !== null;
      const strokes = STROKE_OPS.has(paint) && state.stroke !== null;
      if ((!fills && !strokes) || !whole) continue;
      if (!data || typeof data.length !== 'number' || state.fill === 'PATTERN') {
        const c = clipped(whole);
        if (c) shapes.push(c);
        continue;
      }
      // Split into subpaths of viewer-space points; curves make a path a "shape".
      const subpaths: Array<{ pts: Array<[number, number]>; curved: boolean; closed: boolean }> = [];
      let cur: (typeof subpaths)[number] | null = null;
      for (let k = 0; k < data.length; ) {
        const code = data[k++];
        if (code === 0) subpaths.push((cur = { pts: [apply(m, data[k++], data[k++])], curved: false, closed: false }));
        else if (code === 1) cur?.pts.push(apply(m, data[k++], data[k++]));
        else if (code === 2 || code === 3) {
          const n = code === 2 ? 3 : 2;
          for (let p = 0; p < n; p++) cur?.pts.push(apply(m, data[k++], data[k++]));
          if (cur) cur.curved = true;
        } else if (cur) cur.closed = true;
      }
      const lw = Math.max(0.5, state.lineWidth * Math.hypot(m[0], m[1]));
      for (const sub of subpaths) {
        if (sub.pts.length < 2) continue;
        const straight = !sub.curved && sub.pts.every((p, j) => j === 0 || Math.abs(p[0] - sub.pts[j - 1][0]) < 0.6 || Math.abs(p[1] - sub.pts[j - 1][1]) < 0.6);
        const b = boxOf(sub.pts);
        if (!straight) {
          const c = clipped(b);
          if (c) shapes.push(c);
          continue;
        }
        if (fills && sub.pts.length >= 3) addRect(b, state.fill!, false);
        if (strokes) {
          const pts = sub.closed || paint === OPS.closeStroke ? [...sub.pts, sub.pts[0]] : sub.pts;
          for (let j = 1; j < pts.length; j++) {
            const e = boxOf([pts[j - 1], pts[j]]);
            if (e.x1 - e.x0 < 0.6 && e.y1 - e.y0 < 0.6) continue;
            addRect({ x0: e.x0 - (e.x1 - e.x0 < 0.6 ? lw / 2 : 0), x1: e.x1 + (e.x1 - e.x0 < 0.6 ? lw / 2 : 0), y0: e.y0 - (e.y1 - e.y0 < 0.6 ? lw / 2 : 0), y1: e.y1 + (e.y1 - e.y0 < 0.6 ? lw / 2 : 0) }, state.stroke!, true);
          }
        }
      }
    }
  }
  return { rects, images, shapes, inks: [...inks] };
}

async function render(page: PDFPageProxy, scale: number, hide: Set<number> | null): Promise<HTMLCanvasElement> {
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(viewport.width);
  canvas.height = Math.ceil(viewport.height);
  const ctx = canvas.getContext('2d', { alpha: false, willReadFrequently: !!hide })!;
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ intent: 'print', canvasContext: ctx, viewport, canvas, ...(hide && { operationsFilter: (i: number) => !hide.has(i) }) }).promise;
  return canvas;
}

const textOpIndexes = (fnArray: number[]) => new Set(fnArray.flatMap((fn, i) => (TEXT_OPS.has(fn) ? [i] : [])));

/** The colour of each run: the pixels that only appear when the text is drawn. */
function colourRuns(runs: Run[], inks: string[], withText: CanvasRenderingContext2D, without: CanvasRenderingContext2D, scale: number) {
  const palette = inks.map((c) => [c, [0, 2, 4].map((i) => parseInt(c.slice(i, i + 2), 16))] as const);
  const W = withText.canvas.width;
  const H = withText.canvas.height;
  for (const r of runs) {
    if (palette.length === 1) {
      r.color = palette[0][0];
      continue;
    }
    const inset = (r.x1 - r.x0) * 0.12; // word edges are estimates: don't pick up the neighbour
    const x = Math.max(0, Math.floor((r.x0 + inset) * scale));
    const y = Math.max(0, Math.floor((r.base - r.size * 0.75) * scale));
    const w = Math.min(W - x, Math.ceil((r.x1 - r.x0 - inset * 2) * scale));
    const h = Math.min(H - y, Math.ceil(r.size * 0.9 * scale));
    if (w <= 0 || h <= 0) continue;
    const a = withText.getImageData(x, y, w, h).data;
    const b = without.getImageData(x, y, w, h).data;
    let max = 0;
    const diffs = new Uint16Array(a.length / 4);
    for (let i = 0; i < diffs.length; i++) {
      const d = Math.abs(a[i * 4] - b[i * 4]) + Math.abs(a[i * 4 + 1] - b[i * 4 + 1]) + Math.abs(a[i * 4 + 2] - b[i * 4 + 2]);
      diffs[i] = d;
      if (d > max) max = d;
    }
    if (max < 30) continue;
    const sum = [0, 0, 0];
    let n = 0;
    for (let i = 0; i < diffs.length; i++) {
      if (diffs[i] < max * 0.85) continue;
      sum[0] += a[i * 4];
      sum[1] += a[i * 4 + 1];
      sum[2] += a[i * 4 + 2];
      n++;
    }
    const rgb = sum.map((v) => Math.round(v / n));
    let best = rgb.map((v) => v.toString(16).padStart(2, '0')).join('').toUpperCase();
    let bestDistance = 120;
    for (const [name, c] of palette) {
      const d = Math.abs(c[0] - rgb[0]) + Math.abs(c[1] - rgb[1]) + Math.abs(c[2] - rgb[2]);
      if (d < bestDistance) [best, bestDistance] = [name, d];
    }
    r.color = best;
  }
}

/** Splits a text item into words (with their spaces), placing each by the font's proportions. */
function words(run: Run, ctx: CanvasRenderingContext2D | null): Run[] {
  const parts = run.text.match(/\s*\S+\s*/g);
  if (!parts || parts.length < 2) return [run];
  if (ctx) ctx.font = `${run.italic ? 'italic ' : ''}${run.bold ? 'bold ' : ''}100px "${run.font}", ${run.mono ? 'monospace' : 'sans-serif'}`;
  const widths = parts.map((p) => ctx?.measureText(p).width || p.length);
  const unit = (run.x1 - run.x0) / widths.reduce((a, b) => a + b, 0);
  let x = run.x0;
  return parts.map((text, i) => ({ ...run, text, x0: x, x1: (x += widths[i] * unit) }));
}

export async function readScene(doc: PDFDocumentProxy, number: number, facts?: Map<string, FontFact>): Promise<Scene> {
  const page = await doc.getPage(number);
  try {
    const vp = page.getViewport({ scale: 1 });
    const { width, height } = vp;
    const ops = await page.getOperatorList(); // also resolves the fonts
    const graphics = readGraphics(ops, vp.transform, width, height);
    const content = await page.getTextContent();
    const runs: Run[] = [];
    const t = vp.transform;
    const canDraw = typeof document !== 'undefined'; // the Node tests read scenes without pixels
    const measure = canDraw ? document.createElement('canvas').getContext('2d') : null;
    for (const raw of content.items) {
      const item = raw as TextItem;
      if (typeof item.str !== 'string' || !item.str.trim()) continue;
      const m = item.transform;
      const [a, b] = [m[0] * t[0] + m[1] * t[2], m[0] * t[1] + m[1] * t[3]];
      const [c, d] = [m[2] * t[0] + m[3] * t[2], m[2] * t[1] + m[3] * t[3]];
      const [e, f] = [m[4] * t[0] + m[5] * t[2] + t[4], m[4] * t[1] + m[5] * t[3] + t[5]];
      const size = Math.hypot(c, d) || item.height || 10;
      const w = item.width * (Math.hypot(a, b) / (Math.hypot(m[0], m[1]) || 1) || 1);
      if (Math.abs(b) > Math.abs(a) * 0.1 || a < 0) {
        // Rotated text can't be a normal line: it stays part of the drawing.
        const up: [number, number] = [c / size, d / size];
        const len = Math.hypot(a, b) || 1;
        const along: [number, number] = [(a / len) * w, (b / len) * w];
        graphics.shapes.push(boxOf([[e, f], [e + along[0], f + along[1]], [e + up[0] * size, f + up[1] * size], [e + along[0] + up[0] * size, f + along[1] + up[1] * size]]));
        continue;
      }
      const font = fontOf(page, item.fontName, (content.styles[item.fontName]?.fontFamily ?? '').toLowerCase(), facts);
      runs.push(...words({ text: item.str.replace(/\u0000/g, ''), x0: e, x1: e + w, y0: f - size * 0.8, y1: f + size * 0.2, base: f, size, font: font.family, bold: font.bold, italic: font.italic, mono: font.mono, color: '000000' }, measure));
    }

    for (const ann of await page.getAnnotations()) {
      if (ann.subtype !== 'Link' || !ann.url) continue;
      const [x0, y0] = vp.convertToViewportPoint(ann.rect[0], ann.rect[1]);
      const [x1, y1] = vp.convertToViewportPoint(ann.rect[2], ann.rect[3]);
      const box = { x0: Math.min(x0, x1), x1: Math.max(x0, x1), y0: Math.min(y0, y1), y1: Math.max(y0, y1) };
      for (const r of runs) {
        const cx = (r.x0 + r.x1) / 2;
        const cy = r.base - r.size * 0.3;
        if (cx > box.x0 && cx < box.x1 && cy > box.y0 && cy < box.y1) r.link = ann.url;
      }
    }

    const area = (b: Box) => Math.max(0, b.x1 - b.x0) * Math.max(0, b.y1 - b.y0);
    const painted = [...graphics.images, ...graphics.shapes, ...graphics.rects].some((b) => area(b) > width * height * 0.85);

    if (runs.length && canDraw && graphics.inks.length > 1) {
      const scale = Math.min(SAMPLE_SCALE, Math.sqrt(2_000_000 / (width * height)));
      const full = await render(page, scale, null);
      const bare = await render(page, scale, textOpIndexes(ops.fnArray));
      colourRuns(runs, graphics.inks, full.getContext('2d')!, bare.getContext('2d')!, scale);
      full.width = bare.width = 0;
    }
    if (graphics.inks.length === 1) for (const r of runs) r.color = graphics.inks[0];
    return { number, width, height, runs, rects: graphics.rects, images: graphics.images, shapes: graphics.shapes, painted };
  } finally {
    page.cleanup();
  }
}

/** A picture to cut from a page; `text` keeps the words in it (charts, rotated labels). */
export interface Cut {
  box: Box;
  text: boolean;
}

/** Renders the areas asked for, sharp enough for print (150 dpi). */
export async function cutPictures(doc: PDFDocumentProxy, number: number, cuts: Cut[], maxPixels: number): Promise<Array<Blob | null>> {
  const page = await doc.getPage(number);
  try {
    const out: Array<Blob | null> = [];
    let hide: Set<number> | null = null;
    for (const cut of cuts) {
      const w = cut.box.x1 - cut.box.x0;
      const h = cut.box.y1 - cut.box.y0;
      const scale = Math.min(150 / 72, Math.sqrt(maxPixels / Math.max(1, w * h)));
      // Only the picture's own area is drawn (a whole page at 150 dpi is many times the work on a phone).
      const viewport = page.getViewport({ scale, offsetX: -cut.box.x0 * scale, offsetY: -cut.box.y0 * scale });
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(w * scale));
      c.height = Math.max(1, Math.round(h * scale));
      const ctx = c.getContext('2d', { alpha: false })!;
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, c.width, c.height);
      if (!cut.text) hide ??= textOpIndexes((await page.getOperatorList()).fnArray);
      await page.render({ intent: 'print', canvasContext: ctx, viewport, canvas: c, ...(cut.text ? {} : { operationsFilter: (i: number) => !hide!.has(i) }) }).promise;
      out.push(await canvasBlob(c, 'image/jpeg', 0.92));
      c.width = 0;
    }
    return out;
  } finally {
    page.cleanup();
  }
}
