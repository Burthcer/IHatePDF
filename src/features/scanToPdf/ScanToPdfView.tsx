import React, { useCallback, useEffect, useRef, useState } from 'react';
import { nativeFirst } from '../../services/nativeWorker';
import { imagesNative } from '../pageTools.native';
import { ArrowLeft, ArrowRight, Camera, Check, ImagePlus, RefreshCw, RotateCw, Trash2 } from 'lucide-react';
import { ToolLayout } from '../../components/layout/ToolLayout';
import { Button, Field, Modal, Notice, Panel, Segmented, Toggle, cn } from '../../components/ui';
import { useToolRunner } from '../../hooks/useToolRunner';
import { memoryManager } from '../../services/memoryManager';
import { getTool } from '../../constants/tools';
import { applyFilter, warpQuad, type Point, type ScanFilter } from './scanImage';
import { findQuad } from './findQuad';
import type { PDFFile } from '../../types/pdf';
import type { ImagesToPdfPayload, ProcessedPdfResult } from '../../types/worker';
import { canvasBlob } from '../../services/canvasBlob';

interface ScanToPdfViewProps {
  onBack: () => void;
}

// Pages are kept as JPEG files, never as decoded pixels: 100+ added photos used to take gigabytes and close the phone app.
interface Shot {
  id: string;
  source: Blob;
  width: number;
  height: number;
  quad: Point[];
  rotation: number;
  filter: ScanFilter;
  url: string; // small preview
  out: Blob; // the finished page
}

const MAX_SIDE = 2400;
const THUMB_SIDE = 480;
const DETECT_SIDE = 240;
const STEADY_MS = 1200; // auto-capture once the page has held still this long
const W = Math.min(560, window.innerWidth - 32); // corner editor width, fits phone screens
const FILTERS: { value: ScanFilter; label: string }[] = [
  { value: 'original', label: 'Original' },
  { value: 'auto', label: 'Auto colour' },
  { value: 'gray', label: 'Greyscale' },
  { value: 'document', label: 'B&W' },
];
const AUTO_KEY = 'ihp-scan-auto';
const phone = () => !!(window as unknown as { IhpAndroid?: object }).IhpAndroid;

const toJpeg = (canvas: HTMLCanvasElement, quality: number) =>
  canvasBlob(canvas, 'image/jpeg', quality).then((b) => {
    if (!b) throw new Error('Could not encode the page.');
    return b;
  });

/** The page's corners in an image (any drawable), in that image's pixels; null when no page stands out. */
function detect(img: CanvasImageSource, w: number, h: number, canvas = document.createElement('canvas')): Point[] | null {
  const k = DETECT_SIDE / Math.max(w, h);
  canvas.width = Math.max(1, Math.round(w * k));
  canvas.height = Math.max(1, Math.round(h * k));
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  const d = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  const gray = new Float32Array(canvas.width * canvas.height);
  for (let i = 0, p = 0; i < gray.length; i++, p += 4) gray[i] = 0.299 * d[p] + 0.587 * d[p + 1] + 0.114 * d[p + 2];
  const q = findQuad(gray, canvas.width, canvas.height);
  return q && q.map((p) => ({ x: Math.min(w, Math.max(0, (p.x + 0.5) / k)), y: Math.min(h, Math.max(0, (p.y + 0.5) / k)) }));
}

async function renderShot(shot: Omit<Shot, 'url' | 'out'>): Promise<{ url: string; out: Blob }> {
  const bitmap = await createImageBitmap(shot.source);
  let canvas = warpQuad(bitmap, shot.quad);
  bitmap.close();
  if (shot.rotation % 360) {
    const r = document.createElement('canvas');
    const turned = shot.rotation % 180 !== 0;
    r.width = turned ? canvas.height : canvas.width;
    r.height = turned ? canvas.width : canvas.height;
    const ctx = r.getContext('2d')!;
    ctx.translate(r.width / 2, r.height / 2);
    ctx.rotate((shot.rotation * Math.PI) / 180);
    ctx.drawImage(canvas, -canvas.width / 2, -canvas.height / 2);
    canvas.width = 0;
    canvas = r;
  }
  applyFilter(canvas, shot.filter);
  const out = await toJpeg(canvas, shot.filter === 'document' ? 0.8 : 0.88);
  const thumb = document.createElement('canvas');
  const k = Math.min(1, THUMB_SIDE / Math.max(canvas.width, canvas.height));
  thumb.width = Math.max(1, Math.round(canvas.width * k));
  thumb.height = Math.max(1, Math.round(canvas.height * k));
  thumb.getContext('2d')!.drawImage(canvas, 0, 0, thumb.width, thumb.height);
  canvas.width = 0;
  const url = memoryManager.registerUrl(URL.createObjectURL(await toJpeg(thumb, 0.8)));
  thumb.width = 0;
  return { url, out };
}

/** A photo as an upright JPEG no longer than MAX_SIDE, with its size and the page found in it. */
async function sourceFrom(input: Blob): Promise<{ source: Blob; width: number; height: number; quad: Point[] }> {
  const bmp = await createImageBitmap(input, { imageOrientation: 'from-image' });
  const scale = Math.min(1, MAX_SIDE / Math.max(bmp.width, bmp.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bmp.width * scale);
  canvas.height = Math.round(bmp.height * scale);
  const ctx = canvas.getContext('2d')!;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
  bmp.close();
  const { width, height } = canvas;
  const quad = detect(canvas, width, height) ?? fullQuad(width, height);
  const source = await toJpeg(canvas, 0.92);
  canvas.width = 0;
  return { source, width, height, quad };
}

/**
 * One camera frame as a JPEG. ImageCapture.takePhoto gives the full-resolution still where the WebView has it;
 * otherwise the video frame is drawn on a canvas. Either way the result is checked: a frame that comes out black
 * (the Android WebView can hand over an empty GPU frame) is retried with the other way.
 */
async function grabFrame(video: HTMLVideoElement, track: MediaStreamTrack | undefined): Promise<Blob> {
  const drawn = async () => {
    const c = document.createElement('canvas');
    c.width = video.videoWidth;
    c.height = video.videoHeight;
    c.getContext('2d')!.drawImage(video, 0, 0);
    return toJpeg(c, 0.92).finally(() => (c.width = 0));
  };
  // Empty (black) picture, or smaller than the video (the emulator's takePhoto gives 240x320)?
  const useless = async (b: Blob) => {
    const bmp = await createImageBitmap(b);
    if (Math.max(bmp.width, bmp.height) < Math.max(video.videoWidth, video.videoHeight)) return bmp.close(), true;
    const c = document.createElement('canvas');
    c.width = 32;
    c.height = 32;
    const ctx = c.getContext('2d', { willReadFrequently: true })!;
    ctx.drawImage(bmp, 0, 0, 32, 32);
    bmp.close();
    const d = ctx.getImageData(0, 0, 32, 32).data;
    let max = 0;
    for (let i = 0; i < d.length; i += 4) max = Math.max(max, d[i], d[i + 1], d[i + 2]);
    return max < 8;
  };
  const IC = (window as unknown as { ImageCapture?: new (t: MediaStreamTrack) => { takePhoto(): Promise<Blob> } }).ImageCapture;
  if (IC && track) {
    try {
      const photo = await new IC(track).takePhoto();
      if (!(await useless(photo))) return photo;
    } catch {
      /* fall back to the video frame */
    }
  }
  const frame = await drawn();
  if (await useless(frame)) throw new Error('The camera gave an empty (black) picture. Try again, or use “Add photos”.');
  return frame;
}

function fullQuad(w: number, h: number): Point[] {
  return [
    { x: 0, y: 0 },
    { x: w, y: 0 },
    { x: w, y: h },
    { x: 0, y: h },
  ];
}

const moved = (a: Point[], b: Point[]) => Math.max(...a.map((p, i) => Math.hypot(p.x - b[i].x, p.y - b[i].y)));

function PageEditor({
  shot,
  index,
  count,
  onDone,
  onCancel,
  onMove,
  onDelete,
  onRetake,
}: {
  shot: Shot;
  index: number;
  count: number;
  onDone: (quad: Point[], filter: ScanFilter, rotation: number) => void;
  onCancel: () => void;
  onMove: (by: -1 | 1) => void;
  onDelete: () => void;
  onRetake?: () => void;
}) {
  const [quad, setQuad] = useState(shot.quad);
  const [filter, setFilter] = useState(shot.filter);
  const [rotation, setRotation] = useState(shot.rotation);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const dragging = useRef<number | null>(null);
  const scale = Math.min(W / shot.width, (window.innerHeight * 0.5) / shot.height);
  const cw = shot.width * scale;
  const ch = shot.height * scale;

  useEffect(() => {
    const c = canvasRef.current!;
    c.width = cw;
    c.height = ch;
    let gone = false;
    void createImageBitmap(shot.source).then((bmp) => {
      if (!gone) c.getContext('2d')!.drawImage(bmp, 0, 0, cw, ch);
      bmp.close();
    });
    return () => {
      gone = true;
    };
  }, [shot.source, cw, ch]);

  const move = (e: React.PointerEvent) => {
    if (dragging.current === null) return;
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const x = Math.max(0, Math.min(shot.width, (e.clientX - r.left) / scale));
    const y = Math.max(0, Math.min(shot.height, (e.clientY - r.top) / scale));
    setQuad((q) => q.map((p, i) => (i === dragging.current ? { x, y } : p)));
  };

  return (
    <Modal
      open
      onClose={onCancel}
      title={`Page ${index + 1} of ${count}`}
      width={620}
      footer={
        <>
          <Button variant="ghost" icon={<Trash2 className="w-4 h-4" />} onClick={onDelete}>
            Delete
          </Button>
          {onRetake && (
            <Button variant="ghost" icon={<RefreshCw className="w-4 h-4" />} onClick={onRetake}>
              Retake
            </Button>
          )}
          <Button variant="primary" icon={<Check className="w-4 h-4" />} onClick={() => onDone(quad, filter, rotation)}>
            Done
          </Button>
        </>
      }
    >
      <p className="text-xs text-muted mb-3">Drag the corners onto the edges of the paper; the page is straightened when you tap Done.</p>
      <div className="relative mx-auto select-none touch-none" style={{ width: cw, height: ch }} onPointerMove={move} onPointerUp={() => (dragging.current = null)}>
        <canvas ref={canvasRef} className="block" style={{ width: cw, height: ch }} />
        <svg className="absolute inset-0 pointer-events-none" width={cw} height={ch}>
          <polygon points={quad.map((p) => `${p.x * scale},${p.y * scale}`).join(' ')} fill="rgb(222 58 36 / 0.12)" stroke="rgb(222 58 36)" strokeWidth={2} />
        </svg>
        {quad.map((p, i) => (
          <div
            key={i}
            aria-label={`Corner ${i + 1}`}
            onPointerDown={(e) => {
              (e.currentTarget.parentElement as HTMLElement).setPointerCapture(e.pointerId);
              dragging.current = i;
            }}
            className="absolute w-11 h-11 -ml-[22px] -mt-[22px] flex items-center justify-center cursor-move"
            style={{ left: p.x * scale, top: p.y * scale }}
          >
            <span className="w-6 h-6 rounded-full bg-panel/80 border-[3px] border-accent" />
          </div>
        ))}
      </div>
      <Field label="Look" className="mt-4">
        <Segmented value={filter} onChange={setFilter} size="sm" options={FILTERS} />
      </Field>
      <div className="flex flex-wrap gap-2 mt-3">
        <Button size="sm" icon={<RotateCw className="w-3.5 h-3.5" />} onClick={() => setRotation((r) => (r + 90) % 360)}>
          Rotate
        </Button>
        <Button size="sm" variant="ghost" onClick={() => setQuad(fullQuad(shot.width, shot.height))}>
          Whole photo
        </Button>
        <span className="flex-1" />
        <Button size="sm" variant="ghost" icon={<ArrowLeft className="w-3.5 h-3.5" />} disabled={index === 0} onClick={() => onMove(-1)}>
          Earlier
        </Button>
        <Button size="sm" variant="ghost" icon={<ArrowRight className="w-3.5 h-3.5" />} disabled={index === count - 1} onClick={() => onMove(1)}>
          Later
        </Button>
      </div>
    </Modal>
  );
}

export const ScanToPdfView: React.FC<ScanToPdfViewProps> = ({ onBack }) => {
  const [shots, setShots] = useState<Shot[]>([]);
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [look, setLook] = useState<ScanFilter>('auto');
  const [auto, setAuto] = useState(() => localStorage.getItem(AUTO_KEY) !== 'off');
  const [live, setLive] = useState<Point[] | null>(null);
  const [steady, setSteady] = useState(0); // 0..1, how close auto-capture is
  const [busy, setBusy] = useState(false);
  const [flash, setFlash] = useState(false);
  const [retakeAt, setRetakeAt] = useState<number | null>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const photoRef = useRef<HTMLInputElement>(null);
  const runner = useToolRunner<ProcessedPdfResult>(
    nativeFirst(() => new Worker(new URL('../imageToPdf/imagesToPdf.worker.ts', import.meta.url), { type: 'module' }), { IMAGES_TO_PDF: imagesNative })
  );

  useEffect(() => () => stream?.getTracks().forEach((t) => t.stop()), [stream]);

  const startCamera = useCallback(async () => {
    setCameraError(null);
    if (!navigator.mediaDevices?.getUserMedia) {
      setCameraError('The camera can’t be opened here. Use “Add photos” instead.');
      return;
    }
    try {
      setStream(await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 3840 }, height: { ideal: 2160 } } }));
    } catch (err) {
      setCameraError(err instanceof Error ? `Camera unavailable: ${err.message}` : 'Camera unavailable.');
    }
  }, []);
  const stopCamera = () => {
    stream?.getTracks().forEach((t) => t.stop());
    setStream(null);
    setLive(null);
  };
  // Phones open straight into the camera, like a scanner app.
  useEffect(() => {
    if (phone()) void startCamera();
  }, [startCamera]);

  const [unreadable, setUnreadable] = useState(0);
  const [adding, setAdding] = useState<string | null>(null);

  const addShot = async (photo: Blob) => {
    const img = await sourceFrom(photo);
    const base = { id: crypto.randomUUID(), ...img, rotation: 0, filter: look };
    const rendered = await renderShot(base);
    const shot = { ...base, ...rendered };
    setShots((s) => {
      if (retakeAt === null || retakeAt >= s.length) return [...s, shot];
      const next = s.slice();
      next[retakeAt] = shot;
      return next;
    });
    setRetakeAt(null);
    runner.reset();
  };

  const capturing = useRef(false);
  const capture = async () => {
    const v = videoRef.current;
    if (!v || !v.videoWidth || capturing.current) return;
    capturing.current = true;
    setBusy(true);
    setFlash(true);
    setTimeout(() => setFlash(false), 150);
    try {
      await addShot(await grabFrame(v, stream?.getVideoTracks()[0]));
      setCameraError(null);
    } catch (e) {
      setCameraError(e instanceof Error ? e.message : 'Could not take the picture.');
    } finally {
      capturing.current = false;
      setBusy(false);
    }
  };
  const captureRef = useRef(capture);
  captureRef.current = capture;

  // Live page finder: a few times a second on a small copy of the frame; auto-capture when it holds still.
  useEffect(() => {
    if (!stream) return;
    const small = document.createElement('canvas');
    let last: Point[] | null = null;
    let since = 0;
    let armed = true; // after a capture, wait for the page to change before the next one
    let taken: Point[] | null = null;
    const timer = setInterval(() => {
      const v = videoRef.current;
      if (!v || !v.videoWidth || capturing.current) return;
      const q = detect(v, v.videoWidth, v.videoHeight, small);
      setLive(q);
      const now = performance.now();
      const span = Math.max(v.videoWidth, v.videoHeight);
      if (!q) {
        last = null;
        armed = true;
        setSteady(0);
        return;
      }
      if (!armed && taken && moved(q, taken) > span * 0.08) armed = true;
      if (!last || moved(q, last) > span * 0.02) since = now;
      last = q;
      const held = armed && auto ? Math.min(1, (now - since) / STEADY_MS) : 0;
      setSteady(held);
      if (held >= 1) {
        armed = false;
        taken = q;
        void captureRef.current();
      }
    }, 200);
    return () => {
      clearInterval(timer);
      small.width = 0;
    };
  }, [stream, auto]);

  const execute = () => {
    stopCamera();
    const images = shots.map((s) => ({ bytes: s.out, type: 'jpg' as const }));
    const payload: ImagesToPdfPayload = { images, orientation: 'auto', margin: 'none', pageSize: 'a4', fileName: 'scan' };
    void runner.run('IMAGES_TO_PDF', payload);
  };

  const editingIndex = shots.findIndex((s) => s.id === editing);
  const editingShot = shots[editingIndex];
  const pseudo: PDFFile[] = shots.map((s, i) => ({ id: s.id, name: `Page ${i + 1}`, size: s.out.size, pageCount: 1, data: s.out, previewUrls: [s.url] }));
  const v = videoRef.current;

  const cameraPanel = (
    <Panel className="p-3 space-y-3">
      <div className="relative bg-black rounded aspect-[3/4] sm:aspect-[4/3] overflow-hidden flex items-center justify-center">
        {stream ? (
          <>
            <video
              ref={(el) => {
                videoRef.current = el;
                if (el && el.srcObject !== stream) el.srcObject = stream;
              }}
              autoPlay
              playsInline
              muted
              className="w-full h-full object-contain"
            />
            {live && v?.videoWidth ? (
              <svg className="absolute inset-0 w-full h-full pointer-events-none" viewBox={`0 0 ${v.videoWidth} ${v.videoHeight}`} preserveAspectRatio="xMidYMid meet">
                <polygon
                  points={live.map((p) => `${p.x},${p.y}`).join(' ')}
                  fill={`rgb(222 58 36 / ${0.1 + steady * 0.2})`}
                  stroke="rgb(222 58 36)"
                  strokeWidth={Math.max(v.videoWidth, v.videoHeight) / 160}
                  strokeLinejoin="round"
                />
              </svg>
            ) : null}
            <div className="absolute top-2 inset-x-2 flex justify-center pointer-events-none">
              <span className="px-2.5 py-1 rounded-full bg-black/60 text-white text-2xs">
                {busy ? 'Taking the picture…' : !live ? 'Point at a page' : auto ? (steady > 0 ? 'Hold still…' : 'Page found') : 'Page found: tap the button'}
              </span>
            </div>
            {flash && <div className="absolute inset-0 bg-white/70" />}
            <button
              type="button"
              aria-label="Take picture"
              disabled={busy}
              onClick={() => void capture()}
              className="absolute bottom-3 left-1/2 -translate-x-1/2 w-16 h-16 rounded-full border-4 border-white bg-white/30 active:bg-white/60 disabled:opacity-50"
            >
              {auto && steady > 0 && (
                <svg className="absolute -inset-1 w-[calc(100%+8px)] h-[calc(100%+8px)] -rotate-90" viewBox="0 0 36 36">
                  <circle cx="18" cy="18" r="16.5" fill="none" stroke="rgb(222 58 36)" strokeWidth="3" strokeDasharray={`${steady * 103.7} 103.7`} />
                </svg>
              )}
            </button>
          </>
        ) : (
          <Camera className="w-10 h-10 text-muted" />
        )}
      </div>
      {cameraError && <Notice tone="warn">{cameraError}</Notice>}
      {adding && <p className="text-xs text-muted">{adding}</p>}
      {unreadable > 0 && <Notice tone="warn">{unreadable} photo{unreadable === 1 ? '' : 's'} couldn’t be read.</Notice>}
      {retakeAt !== null && <Notice tone="info">Retaking page {retakeAt + 1}.</Notice>}
      <div className="flex flex-wrap items-center gap-2">
        {stream ? (
          <Button onClick={stopCamera}>Stop camera</Button>
        ) : (
          <Button variant="primary" icon={<Camera className="w-4 h-4" />} onClick={() => void startCamera()}>
            Start camera
          </Button>
        )}
        <Button icon={<ImagePlus className="w-4 h-4" />} onClick={() => photoRef.current?.click()}>
          Add photos
        </Button>
        <input
          ref={photoRef}
          type="file"
          accept="image/*"
          multiple
          className="hidden"
          onChange={async (e) => {
            const list = Array.from(e.target.files ?? []);
            e.target.value = '';
            setUnreadable(0);
            for (const [i, f] of list.entries()) {
              setAdding(`Adding photo ${i + 1} of ${list.length}…`);
              await addShot(f).catch(() => setUnreadable((n) => n + 1));
            }
            setAdding(null);
          }}
        />
        <span className="flex-1" />
        <Toggle
          checked={auto}
          onChange={(on) => {
            setAuto(on);
            localStorage.setItem(AUTO_KEY, on ? 'on' : 'off');
          }}
          label="Auto-capture"
        />
      </div>
      {/* In the panel (not the options column) so nothing moves under your finger after the first capture. */}
      <Field label="Look for new pages">
        <Segmented value={look} onChange={setLook} size="sm" options={FILTERS} />
      </Field>
      {shots.length > 0 && (
        <div className="flex gap-2 overflow-x-auto pb-1" aria-label="Pages">
          {shots.map((s, i) => (
            <button
              key={s.id}
              type="button"
              onClick={() => setEditing(s.id)}
              title="Adjust, retake, move or delete"
              className={cn('relative shrink-0 w-16 h-20 bg-sunken border rounded overflow-hidden', retakeAt === i ? 'border-accent border-2' : 'border-line')}
            >
              <img src={s.url} alt={`Page ${i + 1}`} className="w-full h-full object-contain" />
              <span className="absolute bottom-0 inset-x-0 bg-black/55 text-white font-mono text-2xs">{i + 1}</span>
            </button>
          ))}
        </div>
      )}
    </Panel>
  );

  return (
    <ToolLayout
      tool={getTool('scanToPdf')}
      files={pseudo}
      hideFileList
      onBack={onBack}
      onClearFiles={() => setShots([])}
      onRemoveFile={(id) => setShots((s) => s.filter((x) => x.id !== id))}
      {...runner.layout}
      actionButtonLabel={`Save PDF (${shots.length} page${shots.length === 1 ? '' : 's'})`}
      onExecuteAction={execute}
      canExecute={shots.length > 0 && !busy}
      emptyState={cameraPanel}
    >
      {cameraPanel}
      {editingShot && (
        <PageEditor
          shot={editingShot}
          index={editingIndex}
          count={shots.length}
          onCancel={() => setEditing(null)}
          onMove={(by) =>
            setShots((all) => {
              const next = all.slice();
              const [s] = next.splice(editingIndex, 1);
              next.splice(editingIndex + by, 0, s);
              return next;
            })
          }
          onDelete={() => {
            setEditing(null);
            setShots((all) => all.filter((x) => x.id !== editingShot.id));
            runner.reset();
          }}
          onRetake={
            typeof navigator.mediaDevices?.getUserMedia === 'function'
              ? () => {
                  setEditing(null);
                  setRetakeAt(editingIndex);
                  if (!stream) void startCamera();
                }
              : undefined
          }
          onDone={async (quad, filter, rotation) => {
            setEditing(null);
            const rendered = await renderShot({ ...editingShot, quad, filter, rotation });
            setShots((all) => all.map((x) => (x.id === editingShot.id ? { ...x, quad, filter, rotation, ...rendered } : x)));
            runner.reset();
          }}
        />
      )}
    </ToolLayout>
  );
};
