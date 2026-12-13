import React, { useState } from 'react';
import { Dropzone } from '../../components/common/Dropzone';
import { ToolLayout } from '../../components/layout/ToolLayout';
import { PageThumb } from '../../components/common/PageThumb';
import { usePageThumbnails } from '../../hooks/usePageThumbnails';
import { Notice, ProgressLine, Toggle } from '../../components/ui';
import { useToolRunner } from '../../hooks/useToolRunner';
import { setJobCancel } from '../../services/jobNotice';
import { useLayoutAnalysis } from '../../hooks/useLayoutAnalysis';
import { getTool } from '../../constants/tools';
import type { PDFFile } from '../../types/pdf';
import type { OfficeConversionResult, PdfToWordPayload } from '../../types/worker';
import { readDocument } from './convert';

interface PdfToWordViewProps {
  initialFiles?: PDFFile[];
  onBack: () => void;
}

export const PdfToWordView: React.FC<PdfToWordViewProps> = ({ initialFiles = [], onBack }) => {
  const [files, setFiles] = useState<PDFFile[]>(initialFiles.slice(0, 1));
  const [pageBreaks, setPageBreaks] = useState(true);
  const file = files[0];
  const analysis = useLayoutAnalysis(file?.data);
  const { pages: thumbs, thumbRef } = usePageThumbnails(file?.data, 150);
  const runner = useToolRunner<OfficeConversionResult>(() => new Worker(new URL('./pdfToWord.worker.ts', import.meta.url), { type: 'module' }));
  const [capturing, setCapturing] = useState<string | null>(null);
  const [read, setRead] = useState(0);
  const [captureError, setCaptureError] = useState<string | null>(null);

  const execute = async () => {
    if (!analysis.pages) return;
    setCaptureError(null);
    let model;
    // Reading the pages runs here, not in the worker: Cancel (from the notification) stops it at the next page.
    let stopped = false;
    setJobCancel(() => (stopped = true));
    try {
      setCapturing('Reading the pages…');
      setRead(0);
      model = await readDocument(file.data, (stage, done) => {
        if (stopped) throw new Error('Stopped.');
        setCapturing(stage);
        setRead(done * 100);
      });
    } catch (err) {
      if (!stopped) setCaptureError(err instanceof Error ? err.message : String(err));
      return;
    } finally {
      setJobCancel(null);
      setCapturing(null);
    }
    const payload: PdfToWordPayload = { model, fileName: file.name, pageBreaks };
    void runner.run('PDF_TO_WORD', payload);
  };

  return (
    <ToolLayout
      tool={getTool('pdfToWord')}
      files={files}
      onBack={onBack}
      onClearFiles={() => setFiles([])}
      onRemoveFile={() => setFiles([])}
      {...runner.layout}
      isProcessing={runner.layout.isProcessing || !!capturing}
      stage={capturing ?? runner.layout.stage}
      progress={capturing ? read : runner.layout.progress}
      error={captureError ?? runner.layout.error}
      actionButtonLabel="Convert to Word"
      onExecuteAction={() => void execute()}
      canExecute={!!analysis.pages}
      options={<Toggle checked={pageBreaks} onChange={(v) => { setPageBreaks(v); runner.reset(); }} label="Keep page breaks" hint="Start each PDF page on a new Word page." />}
      emptyState={<Dropzone multiple={false} onFilesAccepted={(f) => setFiles(f.slice(0, 1))} title="Choose a PDF to convert" />}
    >
      {analysis.error && <Notice tone="error">{analysis.error}</Notice>}
      {!analysis.pages && !analysis.error && (
        <div className="max-w-sm">
          <ProgressLine progress={analysis.progress ? (analysis.progress.done / analysis.progress.total) * 100 : 0} stage={analysis.progress ? `Reading page ${analysis.progress.done} of ${analysis.progress.total}…` : 'Reading document…'} />
        </div>
      )}
      {analysis.pages && !analysis.hasText && (
        <Notice tone="warn" title="No text found">
          This PDF looks like a scan (pictures of pages), so there’s no text to convert — the Word file will contain the pages as pictures. Editable text needs OCR first.
        </Notice>
      )}
      {analysis.pages && analysis.hasText && (
        <>
          <p className="text-xs text-muted">The Word file keeps these pages’ text editable, with their fonts, colours, tables, columns and pictures.</p>
          <div className="grid grid-cols-[repeat(auto-fill,minmax(120px,1fr))] gap-3">
            {thumbs.map((t, i) => (
              <PageThumb key={i} src={t.url} aspect={t.width / t.height} label={i + 1} viewRef={thumbRef(i)} width={150} />
            ))}
          </div>
        </>
      )}
    </ToolLayout>
  );
};
