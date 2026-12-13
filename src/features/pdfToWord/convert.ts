/** Reads a PDF into the layout the Word writer takes: scenes, then layout, then the pictures. */
import { openPdfJsDocument } from '../../services/pdfWorkerSetup';
import { memoryManager } from '../../services/memoryManager';
import { maxCanvasPixels, startJob } from '../../services/memoryGuard';
import { cutPictures, readScene, type Scene } from './scene';
import { layoutDocument, pageCuts, slideBoxes, type DocModel, type Para } from './layout';

export async function readDocument(data: Blob | ArrayBuffer, onStage: (stage: string) => void): Promise<DocModel> {
  const doc = await openPdfJsDocument(data).promise;
  const job = startJob();
  try {
    const scenes: Scene[] = [];
    for (let p = 1; p <= doc.numPages; p++) {
      await job.checkpoint();
      onStage(`Reading page ${p} of ${doc.numPages}…`);
      scenes.push(await readScene(doc, p));
    }
    const model = layoutDocument(scenes);
    for (const page of model.pages) {
      const cuts = pageCuts(page);
      if (!cuts.length) continue;
      await job.checkpoint();
      onStage(`Capturing pictures (page ${page.number} of ${doc.numPages})…`);
      const blobs = await cutPictures(doc, page.number, cuts.map((c) => c.cut), maxCanvasPixels());
      for (let i = 0; i < cuts.length; i++) if (blobs[i]) cuts[i].picture.data = new Uint8Array(await blobs[i]!.arrayBuffer());
    }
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
