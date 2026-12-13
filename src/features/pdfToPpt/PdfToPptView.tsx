import React, { useState } from 'react';
import { Dropzone } from '../../components/common/Dropzone';
import { ToolLayout } from '../../components/layout/ToolLayout';
import { Field, Panel, Segmented } from '../../components/ui';
import { useToolRunner } from '../../hooks/useToolRunner';
import { openPdfJsDocument, type PdfJsSource } from '../../services/pdfWorkerSetup';
import { memoryManager } from '../../services/memoryManager';
import { startJob } from '../../services/memoryGuard';
import { readSlides } from '../pdfToWord/convert';
import { getTool } from '../../constants/tools';
import { buildPptxNative } from './buildPptx.native';
import type { PDFFile } from '../../types/pdf';
import type { BuildPptxPayload, OfficeConversionResult, PptxSlideImage } from '../../types/worker';

const dataUrl = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result as string);
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });

interface PdfToPptViewProps {
  initialFiles?: PDFFile[];
  onBack: () => void;
}

async function renderSlides(source: PdfJsSource, width: number, onPage: (i: number, n: number) => void): Promise<PptxSlideImage[]> {
  const doc = await openPdfJsDocument(source).promise;
  const slides: PptxSlideImage[] = [];
  const job = startJob();
  try {
    for (let i = 1; i <= doc.numPages; i++) {
      await job.checkpoint();
      onPage(i, doc.numPages);
      const page = await doc.getPage(i);
      const base = page.getViewport({ scale: 1 });
      const vp = page.getViewport({ scale: width / base.width });
      const canvas = document.createElement('canvas');
      canvas.width = Math.ceil(vp.width);
      canvas.height = Math.ceil(vp.height);
      const ctx = canvas.getContext('2d', { alpha: false })!;
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ intent: 'print', canvasContext: ctx, viewport: vp, canvas }).promise;
      slides.push({ dataUrl: canvas.toDataURL('image/jpeg', 0.88), widthPt: base.width, heightPt: base.height });
      canvas.width = 0;
      page.cleanup();
    }
  } finally {
    job.end();
    await memoryManager.destroyPdfDocument(doc);
  }
  return slides;
}

export const PdfToPptView: React.FC<PdfToPptViewProps> = ({ initialFiles = [], onBack }) => {
  const [files, setFiles] = useState<PDFFile[]>(initialFiles.slice(0, 1));
  const [mode, setMode] = useState<'editable' | 'image'>('editable');
  const [prep, setPrep] = useState<{ progress: number; stage: string } | null>(null);
  const [prepError, setPrepError] = useState<string | null>(null);
  const runner = useToolRunner<OfficeConversionResult>(() => new Worker(new URL('./buildPptx.worker.ts', import.meta.url), { type: 'module' }));
  const file = files[0];

  const execute = async () => {
    setPrepError(null);
    try {
      if (mode === 'editable') {
        const read = await readSlides(file.data, (stage, done) => setPrep({ progress: done * 80, stage }));
        const slides: PptxSlideImage[] = [];
        for (const s of read) slides.push({ dataUrl: await dataUrl(s.background), widthPt: s.widthPt, heightPt: s.heightPt });
        setPrep(null);
        await runner.run('BUILD_PPTX', { slides, styled: read.map((s) => s.boxes), fileName: file.name } satisfies BuildPptxPayload);
        return;
      }
      // Desktop app: Rust renders the pages (PDFium) and writes the .pptx; any failure falls through to pdf.js + pptxgenjs.
      const done = await buildPptxNative(file.data, undefined, file.name, (p, stage) => setPrep({ progress: p * 0.95, stage }));
      if (done) {
        setPrep(null);
        runner.setResult(done);
        return;
      }
      const slides = await renderSlides(file.data, 1600, (i, n) => setPrep({ progress: (i / n) * 95, stage: `Rendering slide ${i} of ${n}…` }));
      setPrep(null);
      await runner.run('BUILD_PPTX', { slides, fileName: file.name } satisfies BuildPptxPayload);
    } catch (err) {
      setPrepError(err instanceof Error ? err.message : String(err));
    } finally {
      setPrep(null);
    }
  };

  return (
    <ToolLayout
      tool={getTool('pdfToPpt')}
      files={files}
      onBack={onBack}
      onClearFiles={() => setFiles([])}
      onRemoveFile={() => setFiles([])}
      {...runner.layout}
      isProcessing={runner.layout.isProcessing || !!prep}
      progress={prep ? prep.progress : runner.layout.progress}
      stage={prep ? prep.stage : runner.layout.stage}
      error={prepError ?? runner.layout.error}
      actionButtonLabel="Convert to PowerPoint"
      onExecuteAction={() => void execute()}
      options={
        <Field label="Slides">
          <Segmented
            value={mode}
            onChange={(m) => {
              setMode(m);
              runner.reset();
            }}
            options={[
              { value: 'editable', label: 'Editable text' },
              { value: 'image', label: 'Images only' },
            ]}
          />
        </Field>
      }
      emptyState={<Dropzone multiple={false} onFilesAccepted={(f) => setFiles(f.slice(0, 1))} title="Choose a PDF to convert" />}
    >
      <Panel className="p-6 space-y-2 text-sm">
        {mode === 'editable' ? (
          <>
            <p>Each page becomes a slide. The text is taken out of the page and put back as real PowerPoint text boxes — same position, size, font, color and weight — over a background with everything else.</p>
            <p className="text-xs text-muted">If a font isn’t installed on the computer opening the deck, PowerPoint substitutes a similar one.</p>
          </>
        ) : (
          <p>Each page becomes a picture on its own slide. Looks exactly like the PDF, but the text can’t be edited.</p>
        )}
      </Panel>
    </ToolLayout>
  );
};
