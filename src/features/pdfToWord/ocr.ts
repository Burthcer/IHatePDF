/**
 * OCR for scanned pages (a page that is one big picture with no text): the page is drawn at up to 300 dpi and read
 * by Tesseract (tesseract.js, English + Hindi), fully offline from public/tesseract (scripts/copy-pdfjs-assets.mjs).
 * The lines come back as ordinary text runs, so PDF to Word lays them out like any other page, and the scan itself
 * is left out (the Word file gets editable text instead of a photo of it).
 * ponytail: pictures inside a scanned page are dropped with the scan; keep them when users ask (cut them from the
 * render where Tesseract finds no text).
 */
import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { Run, Scene } from './scene';
import { maxCanvasPixels } from '../../services/memoryGuard';

type TessWorker = Awaited<ReturnType<typeof import('tesseract.js').createWorker>>;
let worker: Promise<TessWorker> | null = null;

const asset = (name: string) => new URL(`tesseract/${name}`, document.baseURI).href;

function tesseract(): Promise<TessWorker> {
  worker ??= import('tesseract.js').then(({ createWorker, OEM }) =>
    createWorker(['eng', 'hin'], OEM.LSTM_ONLY, {
      workerPath: asset('worker.min.js'),
      workerBlobURL: false, // a blob: worker would be refused by the window's Content Security Policy
      corePath: asset('tesseract-core-simd-lstm.wasm.js'), // SIMD: every WebView2 and Android WebView this app runs on has it
      langPath: asset(''),
      cacheMethod: 'none',
      gzip: true,
    })
  );
  worker.catch(() => (worker = null));
  return worker;
}

/** Ends the OCR engine (it holds ~100 MB); the next scanned page starts it again. */
export async function stopOcr() {
  const w = worker;
  worker = null;
  if (w) await (await w).terminate().catch(() => undefined);
}

/** True for a page with no text that is mostly one picture: a scan or a photo of a page. */
export function isScanned(scene: Scene): boolean {
  if (scene.runs.some((r) => r.text.trim())) return false;
  const page = scene.width * scene.height;
  return scene.images.some((b) => (b.x1 - b.x0) * (b.y1 - b.y0) >= page * 0.5);
}

/** Reads the words on a scanned page into `scene.runs` and drops the scan. Returns the number of lines found. */
export async function ocrScene(doc: PDFDocumentProxy, scene: Scene): Promise<number> {
  const runs = await ocrLines(doc, scene.number, scene.width, scene.height);
  if (runs.length) {
    scene.runs = runs;
    const area = scene.width * scene.height;
    scene.images = scene.images.filter((b) => (b.x1 - b.x0) * (b.y1 - b.y0) < area * 0.5);
    scene.painted = false; // laid out as a normal text page, not as a picture with words on it
  }
  return runs.length;
}

/** The text lines Tesseract reads on a page (1-based number), in points from the top left. Also used by Edit PDF. */
export type OcrRun = Run & { /** This line's own size (not the paragraph's) */ lineSize: number; /** Share of dark pixels in the line's box */ ink: number };

export async function ocrLines(doc: PDFDocumentProxy, pageNumber: number, width: number, height: number): Promise<OcrRun[]> {
  const scene = { width, height };
  const page = await doc.getPage(pageNumber);
  const canvas = document.createElement('canvas');
  try {
    const scale = Math.min(300 / 72, Math.sqrt(maxCanvasPixels() / Math.max(1, scene.width * scene.height)));
    const viewport = page.getViewport({ scale });
    canvas.width = Math.round(viewport.width);
    canvas.height = Math.round(viewport.height);
    const ctx = canvas.getContext('2d', { alpha: false })!;
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ intent: 'print', canvasContext: ctx, viewport, canvas }).promise;
    const { data } = await (await tesseract()).recognize(canvas, {}, { blocks: true, text: false });
    const runs: OcrRun[] = [];
    const px = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    // Stroke thickness: the average width of a dark run across the middle of the letters, per height of the line.
    // Bold type has thicker strokes for its size.
    const ink = (b: { x0: number; y0: number; x1: number; y1: number }, base: number) => {
      let dark = 0;
      let runs = 0;
      const h = (base > b.y0 && base <= b.y1 ? base : b.y1 - (b.y1 - b.y0) * 0.2) - b.y0; // top of the letters to the baseline
      for (let y = Math.max(0, Math.round(b.y0 + h * 0.3)); y < Math.min(canvas.height, b.y0 + h * 0.7); y++) {
        let was = false;
        for (let x = Math.max(0, b.x0); x < Math.min(canvas.width, b.x1); x++) {
          const i = (y * canvas.width + x) * 4;
          const d = px[i] + px[i + 1] + px[i + 2] < 384;
          if (d) dark++;
          if (d && !was) runs++;
          was = d;
        }
      }
      return runs && h ? dark / runs / h : 0;
    };
    for (const block of data.blocks ?? [])
      for (const para of block.paragraphs) {
        const lines = para.lines
          .map((line) => ({ line, text: line.text.replace(/\s+/g, ' ').trim() }))
          .filter((l) => l.text && l.line.confidence >= 35);
        // Font size from the top of the letters to the baseline (descenders don't skew it): about 0.86 em for Latin
        // letters, 1.2 em for Devanagari (its headline and vowel signs sit higher). One size per paragraph, so its
        // lines join up again in Word.
        const sizes = lines.map(({ line, text }) => {
          const base = line.baseline && line.baseline.y1 > line.bbox.y0 ? Math.max(line.baseline.y0, line.baseline.y1) : line.bbox.y1 - (line.bbox.y1 - line.bbox.y0) * 0.2;
          return (base - line.bbox.y0) / scale / (/[\u0900-\u097F]/.test(text) ? 1.2 : 0.86);
        });
        // Never bigger than the paragraph's own line spacing allows (Word keeps that spacing; a bigger font would overlap).
        const bases = lines.map(({ line }) => line.bbox.y0 / scale); // tops of the lines
        const pitches = bases.slice(1).map((b, i) => b - bases[i]).filter((d) => d > 0).sort((x, y) => x - y);
        const median = [...sizes].sort((x, y) => x - y)[sizes.length >> 1];
        const size = Math.max(6, Math.round(Math.min(median, pitches.length ? pitches[pitches.length >> 1] / (lines.some((l) => /[\u0900-\u097F]/.test(l.text)) ? 1.6 : 1.17) : median) * 2) / 2);
        for (const [li, { line, text }] of lines.entries()) {
          const [x0, y0, x1, y1] = [line.bbox.x0 / scale, line.bbox.y0 / scale, line.bbox.x1 / scale, line.bbox.y1 / scale];
          runs.push({
            text,
            x0,
            y0,
            x1,
            y1,
            base: line.baseline ? Math.max(line.baseline.y0, line.baseline.y1) / scale : y1 - (y1 - y0) * 0.2,
            size,
            font: /[\u0900-\u097F]/.test(text) ? 'Nirmala UI' : 'Calibri',
            bold: false,
            italic: false,
            mono: false,
            color: '000000',
            lineSize: Math.max(6, Math.round(sizes[li] * 2) / 2),
            ink: ink(line.bbox, line.baseline ? Math.max(line.baseline.y0, line.baseline.y1) : 0),
          });
        }
      }
    return runs;
  } finally {
    canvas.width = 0;
    page.cleanup();
  }
}
