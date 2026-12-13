/** Reads a PDF into the layout the Word writer takes: scenes, then layout, then the pictures. */
import { isScanned, ocrScene, stopOcr } from './ocr';
import { openPdfJsDocument } from '../../services/pdfWorkerSetup';
import { memoryManager } from '../../services/memoryManager';
import { maxCanvasPixels, startJob } from '../../services/memoryGuard';
import { cutPictures, readScene, type Cut, type Scene } from './scene';
import { hasNative, inputBytes, stageInput } from '../../services/nativeWorker';
import { MAX_NATIVE_BYTES } from '../../services/nativeTools';
import { readFontFacts } from './fontFacts';
import { layoutDocument, pageCuts, slideBoxes, type DocModel, type Para } from './layout';
import { canvasBlob } from '../../services/canvasBlob';

const invoke = (cmd: string, args: unknown): Promise<any> => (globalThis as unknown as { __TAURI__: { core: { invoke: (c: string, a: unknown) => Promise<any> } } }).__TAURI__.core.invoke(cmd, args);

/**
 * App (PC and phone): PDFium draws each page once, many times faster than pdf.js in a phone's WebView, and the pictures
 * are cut from that. Pictures without their words come from a copy of the PDF with the text removed. Null: not available.
 */
async function nativeCutter(data: Blob | ArrayBuffer) {
  if (!hasNative() || inputBytes(data) > MAX_NATIVE_BYTES) return null;
  const path = await stageInput(data);
  let bare: Promise<string> | null = null;
  const temp: string[] = [];
  const cut = async (pageIndex: number, pageWidth: number, cuts: Cut[]): Promise<Array<Blob | null>> => {
    const out: Array<Blob | null> = [];
    for (const text of [true, false]) {
      const mine = cuts.map((c, i) => [c, i] as const).filter(([c]) => c.text === text);
      if (!mine.length) continue;
      let src = path;
      if (!text) {
        bare ??= invoke('strip_pdf_text', { path }).then((r: { path: string }) => (temp.push(r.path), r.path));
        src = await bare;
      }
      const px = Math.min(2600, Math.round((pageWidth * 150) / 72));
      const jpeg = new Blob([await invoke('render_thumb', { path: src, index: pageIndex, width: px, quality: 0.92 })], { type: 'image/jpeg' });
      const bitmap = await createImageBitmap(jpeg);
      try {
        const k = bitmap.width / pageWidth;
        for (const [c, i] of mine) {
          const canvas = document.createElement('canvas');
          canvas.width = Math.max(1, Math.round((c.box.x1 - c.box.x0) * k));
          canvas.height = Math.max(1, Math.round((c.box.y1 - c.box.y0) * k));
          canvas.getContext('2d')!.drawImage(bitmap, c.box.x0 * k, c.box.y0 * k, canvas.width, canvas.height, 0, 0, canvas.width, canvas.height);
          out[i] = await canvasBlob(canvas, 'image/jpeg', 0.92);
          canvas.width = 0;
        }
      } finally {
        bitmap.close();
      }
    }
    return out;
  };
  const done = () => temp.forEach((f) => void window.ihpDesktop?.output.discard(f).catch(() => undefined));
  return { cut, done };
}


export async function readDocument(data: Blob | ArrayBuffer, onStage: (stage: string, done: number) => void): Promise<DocModel> {
  const doc = await openPdfJsDocument(data).promise;
  const job = startJob();
  try {
    const facts = await readFontFacts(data);
    const scenes: Scene[] = [];
    for (let p = 1; p <= doc.numPages; p++) {
      await job.checkpoint();
      onStage(`Reading page ${p} of ${doc.numPages}…`, ((p - 1) / doc.numPages) * 0.6);
      const scene = await readScene(doc, p, facts);
      if (isScanned(scene)) {
        onStage(`Reading the text of scanned page ${p} of ${doc.numPages}…`, ((p - 0.5) / doc.numPages) * 0.6);
        await ocrScene(doc, scene).catch((err) => console.warn('OCR failed, the page stays a picture:', err));
      }
      scenes.push(scene);
    }
    await stopOcr();
    const model = layoutDocument(scenes);
    const native = await nativeCutter(data).catch(() => null);
    for (const page of model.pages) {
      const cuts = pageCuts(page);
      if (!cuts.length) continue;
      // A picture with no words over it looks the same drawn with the text: no text-free copy is needed (the usual case).
      const runs = scenes[page.number - 1].runs;
      for (const c of cuts) {
        const b = c.cut.box;
        if (!c.cut.text && !runs.some((r) => r.x1 > b.x0 && r.x0 < b.x1 && r.y1 > b.y0 && r.y0 < b.y1)) c.cut = { ...c.cut, text: true };
      }
      await job.checkpoint();
      onStage(`Capturing pictures (page ${page.number} of ${doc.numPages})…`, 0.6 + (page.number / doc.numPages) * 0.4);
      let blobs: Array<Blob | null> | null = null;
      if (native) blobs = await native.cut(page.number - 1, page.width, cuts.map((c) => c.cut)).catch((err) => (console.warn('PDFium pictures failed, using pdf.js:', err), null));
      blobs ??= await cutPictures(doc, page.number, cuts.map((c) => c.cut), maxCanvasPixels());
      for (let i = 0; i < cuts.length; i++) if (blobs[i]) cuts[i].picture.data = new Uint8Array(await blobs[i]!.arrayBuffer());
    }
    native?.done();
    return model;
  } finally {
    job.end();
    await memoryManager.destroyPdfDocument(doc);
  }
}

export interface Slide {
  widthPt: number;
  heightPt: number;
  background: Blob;
  boxes: Para[];
}

/** For PowerPoint: each page's text as positioned boxes, and the page without its text. */
export async function readSlides(data: Blob | ArrayBuffer, onStage: (stage: string, done: number) => void): Promise<Slide[]> {
  const doc = await openPdfJsDocument(data).promise;
  const job = startJob();
  try {
    const slides: Slide[] = [];
    for (let p = 1; p <= doc.numPages; p++) {
      await job.checkpoint();
      onStage(`Reading page ${p} of ${doc.numPages}…`, (p - 1) / doc.numPages);
      const scene = await readScene(doc, p);
      const [background] = await cutPictures(doc, p, [{ box: { x0: 0, y0: 0, x1: scene.width, y1: scene.height }, text: false }], maxCanvasPixels());
      if (!background) throw new Error(`Page ${p} couldn’t be drawn.`);
      slides.push({ widthPt: scene.width, heightPt: scene.height, background, boxes: slideBoxes(scene) });
    }
    return slides;
  } finally {
    job.end();
    await memoryManager.destroyPdfDocument(doc);
  }
}
