// Copies pdf.js runtime assets (CMaps for CJK text, standard font data for
// non-embedded fonts, WASM image decoders for JPEG2000/JBIG2 scans, ICC
// profiles) into public/pdfjs so they ship with the app and work offline.
import { copyFileSync, cpSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const src = resolve(root, 'node_modules/pdfjs-dist');
const dest = resolve(root, 'public/pdfjs');

for (const dir of ['cmaps', 'standard_fonts', 'wasm', 'iccs']) {
  const from = resolve(src, dir);
  if (!existsSync(from)) continue;
  mkdirSync(resolve(dest, dir), { recursive: true });
  cpSync(from, resolve(dest, dir), { recursive: true });
}
console.log('pdf.js assets copied to public/pdfjs');

// Tesseract OCR (scanned pages in PDF to Word), offline: its worker, the WebAssembly engine (with and without SIMD)
// and the English + Hindi language data go to public/tesseract.
const tess = resolve(root, 'public/tesseract');
mkdirSync(tess, { recursive: true });
const nm = (p) => resolve(root, 'node_modules', p);
for (const [from, to] of [
  ['tesseract.js/dist/worker.min.js', 'worker.min.js'],
  ['tesseract.js-core/tesseract-core-simd-lstm.wasm.js', 'tesseract-core-simd-lstm.wasm.js'],
  ['@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz', 'eng.traineddata.gz'],
  ['@tesseract.js-data/hin/4.0.0_best_int/hin.traineddata.gz', 'hin.traineddata.gz'],
])
  if (existsSync(nm(from))) copyFileSync(nm(from), resolve(tess, to));
console.log('Tesseract assets copied to public/tesseract');
