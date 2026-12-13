/** PDF to Word worker: writes the .docx from the page layout made on the main thread (convert.ts). */
import { buildDocx } from './buildDocx';
import type { WorkerRequest, PdfToWordPayload, OfficeConversionResult, WorkerIncomingMessage } from '../../types/worker';

if (typeof self !== 'undefined') self.addEventListener('message', async (event: MessageEvent<WorkerRequest<PdfToWordPayload>>) => {
  const { id, action, payload } = event.data;
  if (action !== 'PDF_TO_WORD') return;
  const progress = (p: number, stage: string) => {
    const msg: WorkerIncomingMessage = { type: 'PROGRESS', payload: { id, progress: p, stage } };
    self.postMessage(msg);
  };
  try {
    progress(60, 'Writing the Word file…');
    const buffer = await buildDocx(payload.model, { pageBreaks: payload.pageBreaks });
    progress(100, 'Word document ready.');
    const result: OfficeConversionResult = {
      fileName: `${payload.fileName.replace(/\.[^/.]+$/, '')}.docx`,
      buffer,
      size: buffer.byteLength,
      mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    };
    const responseMsg: WorkerIncomingMessage<OfficeConversionResult> = { type: 'RESPONSE', payload: { id, success: true, data: result } };
    (self as any).postMessage(responseMsg, [buffer]);
  } catch (err) {
    const responseMsg: WorkerIncomingMessage = { type: 'RESPONSE', payload: { id, success: false, error: err instanceof Error ? err.message : 'Failed to convert PDF to Word' } };
    self.postMessage(responseMsg);
  }
});
