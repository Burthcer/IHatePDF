// Converts every PDF in a folder with the real app (web build on :4173, or the desktop app with E2E_CDP).
// node scripts/fidelity/convert.mjs <pdfToWord|pdfToExcel|pdfToPpt> <pdf folder> <out folder>
import { readdirSync, mkdirSync, copyFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { launch, openTool, upload, runAndDownload } from '../e2e/harness.mjs';

const [tool, inDir, outDir] = process.argv.slice(2);
const [button, ext, from] = { pdfToWord: ['Convert to Word', 'docx', 'pdf'], pdfToExcel: ['Convert to Excel', 'xlsx', 'pdf'], pdfToPpt: ['Convert to PowerPoint', 'pptx', 'pdf'], wordToPdf: [null, 'pdf', 'docx'], pptToPdf: [null, 'pdf', 'pptx'], excelToPdf: [null, 'pdf', 'xlsx'] }[tool];
mkdirSync(outDir, { recursive: true });
const { browser, page, logs } = await launch();
let failed = 0;
for (const f of readdirSync(inDir).filter((n) => n.toLowerCase().endsWith(`.${from}`))) {
  const out = resolve(join(outDir, f.replace(/\.[^.]+$/, `.${ext}`)));
  try {
    const t = Date.now();
    await openTool(page, tool);
    await upload(page, resolve(join(inDir, f)));
    const r = await runAndDownload(page, button, f.replace(/\.[^.]+$/, `.${ext}`));
    copyFileSync(r.path, out);
    console.log(`ok   ${f} ${r.size}B ${((Date.now() - t) / 1000).toFixed(1)}s`);
  } catch (err) {
    failed++;
    console.log(`FAIL ${f}: ${err.message.split('\n')[0]}`);
  }
}
if (logs.length) console.log(logs.filter((l) => !l.includes("TT:")).slice(0, 40).join('\n'));
await browser.close();
process.exit(failed ? 1 : 0);
