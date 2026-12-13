/**
 * The tools' engines as plain "files in, file out" steps, for any-file Compress and "Mix anything".
 * Same workers and Rust handlers as the single tools; nothing is saved to Downloads from here.
 */
import { isHeic } from './heic';
import { WorkerClient } from './workerClient';
import { nativeFirst, type NativeHandler } from './nativeWorker';
import { discardResult, readResult } from './toolOutput';
import { prepareImage } from './imagePrep';
import { readZip } from './zipReader';
import { createZip } from './zipWriter';
import { compressNative } from '../features/compress/compress.native';
import { imagesNative } from '../features/pageTools.native';
import { wordToPdfNative } from '../features/wordToPdf/wordToPdf.native';
import { excelToPdfNative } from '../features/excelToPdf/excelToPdf.native';
import { pptToPdfNative } from '../features/pptToPdf/pptToPdf.native';
import type { CompressPayload, ToolOutput } from '../types/worker';
import { canvasBlob } from './canvasBlob';

export type Level = CompressPayload['level'];
export interface Squeeze {
  level: Level;
  /** For 'custom': the size each output should fit in. */
  targetBytes?: number;
}
export interface Shrunk {
  blob: Blob;
  note?: string;
}

export type Kind = 'pdf' | 'image' | 'word' | 'excel' | 'ppt';
/** Pictures the phone's WebView can read (picked HEIC/HEIF photos are turned into JPEG first: heic.ts). */
const PICTURE = /^(jpe?g|png|webp|gif|bmp|avif)$/;
export function kindOf(name: string): Kind | null {
  const ext = name.split('.').pop()?.toLowerCase() ?? '';
  if (ext === 'pdf') return 'pdf';
  if (PICTURE.test(ext)) return 'image';
  if (ext === 'docx') return 'word';
  if (['xlsx', 'xlsm', 'xls', 'ods', 'csv'].includes(ext)) return 'excel';
  if (ext === 'pptx') return 'ppt';
  return null;
}

/** By name, or by type for picker files with no extension. */
export const kindOfFile = (f: File): Kind | null =>
  kindOf(f.name) ?? (PICTURE.test(f.type.replace(/^image\//, '')) && f.type.startsWith('image/') ? 'image' : f.type === 'application/pdf' ? 'pdf' : null);
/** Shown when HEIC photos are picked. */
export const HEIC_HINT = 'HEIC photos can’t be read here: share them as JPEG, or set the camera to “Most compatible”.';
export { isHeic };

type Progress = (progress: number, stage: string) => void;

const clients = new Set<WorkerClient>();
/** Cancel: ends every engine's worker (failing what is in flight); the next call starts fresh ones. */
export const stopEngines = () => clients.forEach((c) => c.terminate());

function engine(make: () => Worker, action: string, native: NativeHandler) {
  let client: WorkerClient | null = null;
  return async (payload: unknown, onProgress?: Progress): Promise<Blob> => {
    if (!client) clients.add((client = new WorkerClient(nativeFirst(make, { [action]: native }))));
    const res = await client.call<{ buffer?: ArrayBuffer; output?: ToolOutput }>(action, payload, [], onProgress);
    const data = res.output ?? res.buffer!;
    const blob = await readResult(data);
    discardResult(data);
    return blob;
  };
}

const compressWorker = engine(() => new Worker(new URL('../features/compress/compress.worker.ts', import.meta.url), { type: 'module' }), 'COMPRESS_PDF', compressNative);
const imagesWorker = engine(() => new Worker(new URL('../features/imageToPdf/imagesToPdf.worker.ts', import.meta.url), { type: 'module' }), 'IMAGES_TO_PDF', imagesNative);
const officeWorkers = {
  word: ['WORD_TO_PDF', engine(() => new Worker(new URL('../features/wordToPdf/wordToPdf.worker.ts', import.meta.url), { type: 'module' }), 'WORD_TO_PDF', wordToPdfNative)],
  excel: ['XLSX_TO_PDF', engine(() => new Worker(new URL('../features/excelToPdf/xlsxToPdf.worker.ts', import.meta.url), { type: 'module' }), 'XLSX_TO_PDF', excelToPdfNative)],
  ppt: ['PPT_TO_PDF', engine(() => new Worker(new URL('../features/pptToPdf/pptToPdf.worker.ts', import.meta.url), { type: 'module' }), 'PPT_TO_PDF', pptToPdfNative)],
} as const;

export async function compressPdf(file: Blob, name: string, how: Squeeze, onProgress?: Progress): Promise<Shrunk> {
  if (how.level === 'custom' && how.targetBytes! >= file.size) return { blob: file, note: 'Already under that size.' };
  const blob = await compressWorker({ fileBuffer: file, fileName: name, level: how.level, targetBytes: how.targetBytes }, onProgress);
  if (blob.size >= file.size) return { blob: file, note: 'Couldn’t be made smaller.' };
  return { blob, note: how.level === 'custom' && blob.size > how.targetBytes! ? 'Couldn’t reach that size; this is the smallest.' : undefined };
}

export async function officeToPdf(file: File, kind: 'word' | 'excel' | 'ppt', onProgress?: Progress): Promise<Blob> {
  const [, run] = officeWorkers[kind];
  return run({ fileBuffer: await file.arrayBuffer(), fileName: file.name }, onProgress);
}

export async function photosToPdf(files: File[], onProgress?: Progress): Promise<Blob> {
  const images = [];
  for (const f of files) {
    const p = await prepareImage(f).catch(() => {
      throw new Error(`Couldn’t read ${f.name}.`);
    });
    images.push({ bytes: p.data, type: p.type });
  }
  return imagesWorker({ images, orientation: 'auto', margin: 'none', pageSize: 'a4', fileName: 'photos' }, onProgress);
}



// ------------------------------------------------------------------ images and Office files

/** Longest side and JPEG/WebP quality per level. */
const STEPS: Record<Exclude<Level, 'custom'>, [number, number]> = { low: [3500, 0.85], recommended: [2200, 0.75], extreme: [1500, 0.6] };

/** Re-encodes an image in its own format (JPEG, PNG or WebP; others become JPEG). */
async function encode(bitmap: ImageBitmap, type: string, side: number, quality: number): Promise<Blob> {
  const k = Math.min(1, side / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bitmap.width * k));
  canvas.height = Math.max(1, Math.round(bitmap.height * k));
  const ctx = canvas.getContext('2d')!;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  const blob = await canvasBlob(canvas, type, quality);
  canvas.width = 0;
  if (!blob) throw new Error('This image is too large to re-encode on this phone.');
  return blob;
}

export const imageType = (name: string) => (/\.png$/i.test(name) ? 'image/png' : /\.webp$/i.test(name) ? 'image/webp' : 'image/jpeg');
export const extensionFor = (type: string) => (type === 'image/png' ? '.png' : type === 'image/webp' ? '.webp' : '.jpg');

/** Width × height without decoding the pixels. */
function measure(file: Blob): Promise<[number, number]> {
  const url = URL.createObjectURL(file);
  const img = new Image();
  return new Promise<[number, number]>((ok, fail) => {
    img.onload = () => ok([img.naturalWidth, img.naturalHeight]);
    img.onerror = () => fail(new Error('This picture can’t be read (damaged, or a format this phone can’t open).'));
    img.src = url;
  }).finally(() => URL.revokeObjectURL(url));
}

/** Decodes at most about `cap` px on the long side, so a 100 MP photo doesn't run the phone out of memory. */
async function decode(file: Blob, cap: number): Promise<ImageBitmap> {
  const [w, h] = await measure(file);
  const k = cap / Math.max(w, h);
  return createImageBitmap(file, { imageOrientation: 'from-image', ...(k < 0.8 && { resizeWidth: Math.round(w * k), resizeQuality: 'high' as const }) });
}

export async function compressImage(file: Blob, type: string, how: Squeeze): Promise<Shrunk> {
  if (how.level === 'custom' && file.size <= how.targetBytes!) return { blob: file, note: 'Already under that size.' };
  const bitmap = await decode(file, how.level === 'custom' ? 4000 : STEPS[how.level][0]);
  try {
    if (how.level !== 'custom') {
      const [side, quality] = STEPS[how.level];
      const blob = await encode(bitmap, type, side, quality);
      return blob.size < file.size ? { blob } : { blob: file, note: 'Couldn’t be made smaller.' };
    }
    const target = how.targetBytes!;
    // Lower quality first, then size, until it fits.
    let side = Math.max(bitmap.width, bitmap.height);
    let best: Blob = file;
    while (side >= 200) {
      for (const quality of type === 'image/png' ? [1] : [0.85, 0.7, 0.55, 0.4]) {
        const b = await encode(bitmap, type, side, quality).catch(() => null); // too big for the canvas: try smaller
        if (!b) break;
        if (b.size < best.size) best = b;
        if (b.size <= target) return { blob: b };
      }
      side = Math.round(side * 0.75);
    }
    if (best === file) return { blob: file, note: 'Couldn’t be made smaller.' };
    return { blob: best, note: 'Couldn’t reach that size; this is the smallest.' };
  } finally {
    bitmap.close();
  }
}

async function deflate(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(new CompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** .docx / .pptx / .xlsx: recompresses the pictures inside; the document stays editable. */
/** Bigger Office files would need several copies in memory and could close the app. */
const OFFICE_MAX = 150 * 1024 * 1024;

export async function compressOffice(file: Blob, how: Squeeze, onProgress?: Progress): Promise<Shrunk> {
  if (file.size > OFFICE_MAX) throw new Error('Too large to compress on a phone (over 150 MB).');
  const bytes0 = new Uint8Array(await file.arrayBuffer());
  const parts = await readZip(bytes0).catch(() => {
    // Password-protected (and old .doc/.ppt/.xls) files are OLE containers, not ZIPs.
    const ole = bytes0[0] === 0xd0 && bytes0[1] === 0xcf && bytes0[2] === 0x11 && bytes0[3] === 0xe0;
    throw new Error(ole ? 'This file is password-protected or in an old format; save it as a normal .docx/.pptx/.xlsx first.' : 'This isn’t a readable Office file (it may be damaged).');
  });
  // A custom size for the whole document becomes one picture level, from gentle to strong, until it fits.
  const levels: Exclude<Level, 'custom'>[] = how.level === 'custom' ? ['low', 'recommended', 'extreme'] : [how.level];
  let best: Blob = file;
  for (const level of levels) {
    const entries = [];
    let done = 0;
    for (const [name, data] of parts) {
      let bytes = data;
      if (/\/media\/[^/]+\.(jpe?g|png)$/i.test(name)) {
        const small = await compressImage(new Blob([data as BlobPart]), imageType(name), { level }).catch(() => null);
        if (small && small.blob.size < data.length) bytes = new Uint8Array(await small.blob.arrayBuffer());
      }
      // Pictures are already compressed: store them as they are (saves time and memory).
      entries.push({ name, data: bytes, deflated: /\.(jpe?g|png|gif|webp|wdp|jxr)$/i.test(name) ? undefined : await deflate(bytes) });
      onProgress?.(Math.round((++done / parts.size) * 100), 'Shrinking pictures…');
    }
    const blob = new Blob([createZip(entries) as BlobPart]);
    if (blob.size < best.size) best = blob;
    if (how.level === 'custom' && best.size <= how.targetBytes!) return { blob: best };
  }
  if (best === file) return { blob: file, note: 'Couldn’t be made smaller (its size isn’t in the pictures).' };
  return { blob: best, note: how.level === 'custom' ? 'Couldn’t reach that size; this is the smallest.' : undefined };
}
