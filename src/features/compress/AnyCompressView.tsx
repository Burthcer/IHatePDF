import React, { useState } from 'react';
import { X } from 'lucide-react';
import { ToolHeader } from '../../components/layout/ToolLayout';
import { Button, IconButton, Notice, ProgressLine, formatBytes } from '../../components/ui';
import { getTool } from '../../constants/tools';
import { cleanFileName, splitFileName } from '../../services/fileNames';
import { HEIC_HINT, compressImage, compressOffice, compressPdf, extensionFor, imageType, kindOf, type Shrunk, type Squeeze } from '../../services/engines';
import { useSqueeze } from './LevelPicker';
import { NameField } from './NameField';
import { SavedList, friendlyError, useSaver } from './results';
import type { PDFFile } from '../../types/pdf';

const ACCEPT = '.pdf,.jpg,.jpeg,.png,.webp,.docx,.pptx,.xlsx';

const rejectHint = (names: string[]) =>
  names.some((n) => /\.(heic|heif)$/i.test(n))
    ? HEIC_HINT
    : 'Compress takes PDF, JPG, PNG, WebP, .docx, .pptx and .xlsx (old .doc, .ppt and .xls need saving in the new format first).';

interface Item {
  id: string;
  name: string;
  data: Blob;
}

async function shrink(item: Item, how: Squeeze, progress: (p: number, s: string) => void): Promise<Shrunk & { ext: string }> {
  const kind = kindOf(item.name);
  if (kind === 'pdf') return { ...(await compressPdf(item.data, item.name, how, progress)), ext: '.pdf' };
  if (kind === 'image') {
    const type = imageType(item.name);
    progress(10, 'Shrinking the picture…');
    const r = await compressImage(item.data, type, how);
    progress(100, 'Shrinking the picture…');
    // An untouched file keeps its own extension.
    return { ...r, ext: r.blob === item.data ? splitFileName(item.name).ext : extensionFor(type) };
  }
  return { ...(await compressOffice(item.data, how, progress)), ext: splitFileName(item.name).ext };
}

/** PDFs, pictures and Office files, several at once, each saved in its own format (phone and PC). */
export const AnyCompressView: React.FC<{ initialFiles?: PDFFile[]; onBack: () => void }> = ({ initialFiles = [], onBack }) => {
  const [items, setItems] = useState<Item[]>(initialFiles.map((f) => ({ id: f.id, name: f.name, data: f.data })));
  const [typed, setTyped] = useState<string | null>(null);
  const [rejected, setRejected] = useState<string[]>([]);
  const { squeeze, picker } = useSqueeze();
  const saver = useSaver();

  const add = (list: FileList | null) => {
    const files = Array.from(list ?? []);
    // Pictures only in formats that can be saved back as they were (a GIF or BMP would become a JPEG).
    const ok = files.filter((f) => ['pdf', 'image', 'word', 'ppt', 'excel'].includes(kindOf(f.name) ?? '') && !/\.(xls|ods|csv|gif|bmp|avif)$/i.test(f.name));
    setRejected(files.filter((f) => !ok.includes(f)).map((f) => f.name));
    setItems((prev) => [...prev, ...ok.map((f) => ({ id: crypto.randomUUID(), name: f.name, data: f as Blob }))]);
    saver.reset();
  };

  const defaultName = items.length === 1 ? `${splitFileName(items[0].name).base}_compressed` : '';
  const name = typed ?? defaultName;

  const run = () =>
    saver.run(async (progress, save) => {
      for (const [i, item] of items.entries()) {
        const label = items.length > 1 ? `File ${i + 1} of ${items.length}: ` : '';
        try {
          const r = await shrink(item, squeeze!, (p, s) => progress(((i + p / 100) / items.length) * 100, label + s));
          if (r.blob === item.data) {
            save.skipped(item.name, r.note ?? 'Couldn’t be made smaller.');
            continue;
          }
          const base = items.length === 1 ? cleanFileName(name) || 'document' : `${splitFileName(item.name).base}_compressed`;
          const was = item.data.size;
          await save.file(r.blob, base + r.ext, `${formatBytes(was)} → ${formatBytes(r.blob.size)} (−${Math.round((1 - r.blob.size / was) * 100)}%)${r.note ? `. ${r.note}` : ''}`);
        } catch (err) {
          save.skipped(item.name, friendlyError(err));
        }
      }
    });

  const input = (
    <label className="block rounded-lg border-2 border-dashed border-line-strong bg-panel px-4 py-8 text-center active:bg-hover">
      <input
        type="file"
        multiple
        accept={ACCEPT}
        disabled={saver.busy}
        className="hidden"
        onChange={(e) => {
          add(e.target.files);
          e.target.value = '';
        }}
      />
      <span className="block text-base font-medium">{items.length ? 'Add more files' : 'Choose files to compress'}</span>
      <span className="block text-xs text-muted mt-1">PDF, JPG, PNG, WebP, Word, PowerPoint, Excel</span>
    </label>
  );

  return (
    <div className="px-4 pt-4 pb-8 space-y-5">
      <ToolHeader tool={{ ...getTool('compress'), description: 'Make PDFs, pictures and Office files smaller. Each stays in its own format.' }} onBack={onBack} />
      {items.length > 0 && (
        <ul className="bg-panel border border-line rounded-lg px-3 py-1">
          {items.map((it) => (
            <li key={it.id} className="flex items-center gap-2 py-1.5">
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium truncate">{it.name}</p>
                <p className="font-mono text-2xs text-muted">{formatBytes(it.data.size)}</p>
              </div>
              <IconButton
                label={`Remove ${it.name}`}
                size="sm"
                disabled={saver.busy}
                onClick={() => {
                  setItems((prev) => prev.filter((x) => x.id !== it.id));
                  saver.reset();
                }}
              >
                <X className="w-4 h-4" />
              </IconButton>
            </li>
          ))}
        </ul>
      )}
      {input}
      {rejected.length > 0 && (
        <Notice tone="warn">
          Not supported: {rejected.join(', ')}. {rejectHint(rejected)}
        </Notice>
      )}
      {items.length > 0 && (
        <>
          <div className="bg-panel border border-line rounded-lg p-4">{picker}</div>
          <section className="sticky bottom-0 -mx-4 px-4 pt-3 pb-safe-3 bg-paper/95 backdrop-blur border-t border-line space-y-3 z-30">
            {saver.busy && <ProgressLine progress={saver.progress} stage={saver.stage} />}
            <SavedList saved={saver.saved} />
            {saver.busy && (
              <Button variant="ghost" block onClick={saver.cancel}>
                Cancel
              </Button>
            )}
            {saver.finished ? (
              <Button variant="ghost" block onClick={saver.reset}>
                Change settings and run again
              </Button>
            ) : (
              <>
                {items.length === 1 && <NameField value={name} onChange={setTyped} disabled={saver.busy} />}
                <Button variant="primary" size="lg" block disabled={!squeeze || saver.busy} loading={saver.busy} onClick={run}>
                  {items.length > 1 ? `Compress ${items.length} files` : 'Compress'}
                </Button>
              </>
            )}
          </section>
        </>
      )}
    </div>
  );
};
