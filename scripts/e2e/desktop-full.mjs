// The PC app features beyond the tool suite (HEIC, images split, any-file Compress, PDF to CAD), run from the repo root with the app open:
//   WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9222 src-tauri/target/release/ihatepdf.exe
//   E2E_CDP=http://127.0.0.1:9222 node scripts/e2e/desktop-full.mjs [name ...]
import { launch, openTool, upload, runAndDownload, phoneFiles, takePhoneFile } from './harness.mjs';
import { createCanvas } from '@napi-rs/canvas';
import { PDFDocument } from 'pdf-lib';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const DIR = resolve('test-fixtures/desktop-full');
mkdirSync(DIR, { recursive: true });
const need = (ok, what) => {
  if (!ok) throw new Error(what);
};
const pictures = [1, 2, 3, 4].map((n) => {
  const c = createCanvas(600, 800);
  const x = c.getContext('2d');
  x.fillStyle = `hsl(${n * 70},60%,45%)`;
  x.fillRect(0, 0, 600, 800);
  x.fillStyle = '#fff';
  x.font = '120px sans-serif';
  x.fillText(String(n), 270, 440);
  const path = resolve(DIR, `p${n}.jpg`);
  writeFileSync(path, c.toBuffer('image/jpeg', 90));
  return path;
});

const TESTS = {
  async heic(page) {
    await openTool(page, 'imageToPdf');
    await upload(page, [resolve('test-fixtures/heic/irot.heic'), resolve('test-fixtures/heic/wide.heic')]);
    await page.getByRole('button', { name: /^Create PDF \(2 pages\)/ }).waitFor({ timeout: 60_000 });
    const r = await runAndDownload(page, /^Create PDF/, 'heic.pdf');
    const sizes = (await PDFDocument.load(readFileSync(r.path))).getPages().map((p) => `${Math.round(p.getWidth())}x${Math.round(p.getHeight())}`);
    need(sizes[0] === '595x842' && sizes[1] === '842x595', sizes.join());
    return sizes.join(', ');
  },
  async imagesSplit(page) {
    await openTool(page, 'imageToPdf');
    await upload(page, pictures);
    await page.getByRole('button', { name: /^Create PDF \(4 pages\)/ }).waitFor();
    await page.getByRole('radio', { name: 'Split into several' }).click();
    await page.getByRole('button', { name: 'Create 4 PDFs' }).waitFor();
    await page.getByLabel('Parts').fill('1-3, 4');
    const r = await runAndDownload(page, 'Create 2 PDFs', 'split.zip');
    const zip = readFileSync(r.path);
    need(zip.subarray(0, 2).toString() === 'PK', 'not a zip');
    const names = [...new Set(zip.toString('latin1').match(/images[\w-]*\.pdf/g) ?? [])];
    need(names.length === 2, names.join());
    return names.join(' + ');
  },
  async compressAny(page) {
    await openTool(page, 'compress');
    await page.getByRole('button', { name: /^Or shrink pictures/ }).click();
    await upload(page, pictures.slice(0, 2));
    const before = new Set(phoneFiles());
    await page.getByRole('button', { name: /^Compress 2 files/ }).click();
    await page.getByRole('button', { name: 'Change settings and run again' }).waitFor({ timeout: 60_000 });
    const fresh = phoneFiles().filter((n) => !before.has(n));
    fresh.forEach((n) => takePhoneFile(n));
    return (await page.locator('[role=status]').innerText()).replace(/\s+/g, ' ').slice(0, 120);
  },
  async cad(page) {
    await page.evaluate(() => {
      localStorage.removeItem('ihp.cad.history');
      localStorage.setItem('ihp.cad.options', JSON.stringify({ keepDxf: false }));
    });
    await openTool(page, 'cad');
    await page.getByRole('heading', { name: 'PDF to CAD' }).waitFor();
    const pdfs = ['01_known_geometry.pdf', '06_multipage_drawing.pdf', 'client.pdf', '08_raster_only_scan.pdf'].map((f) => resolve('test-fixtures/cad', f));
    await page.locator('input[type=file]').first().setInputFiles(pdfs);
    await page.getByRole('button', { name: /^Convert 4 PDFs to DWG$/ }).click({ timeout: 60_000 });
    await page.getByRole('button', { name: 'Add PDFs to convert' }).waitFor({ timeout: 5 * 60_000 });
    let history = [];
    for (let i = 0; i < 25 && history.length < 4; i++) {
      history = await page.evaluate(() => JSON.parse(localStorage.getItem('ihp.cad.history') ?? '[]'));
      await page.waitForTimeout(200);
    }
    const by = Object.fromEntries(history.map((h) => [h.name, h]));
    need(by['client.pdf']?.status === 'ok', 'client drawing: ' + by['client.pdf']?.status + ' ' + by['client.pdf']?.error);
    need(by['08_raster_only_scan.pdf']?.status === 'rejected_raster', 'scan: ' + by['08_raster_only_scan.pdf']?.status);
    const pagesOk = history.flatMap((h) => h.pages).filter((p) => p.status === 'ok');
    need(pagesOk.every((p) => p.outputDwg && p.level1?.passed), 'round-trip check: ' + JSON.stringify(pagesOk.map((p) => p.level1)));
    // Save puts the DWG in Downloads/IHatePDF.
    const before = new Set(phoneFiles());
    await page.getByRole('button', { name: 'Save', exact: true }).first().click();
    await page.getByText(/^Saved to Downloads/).waitFor();
    const fresh = phoneFiles().filter((n) => !before.has(n));
    need(fresh.some((n) => n.toLowerCase().endsWith('.dwg')), fresh.join());
    fresh.forEach((n) => takePhoneFile(n));
    return history.map((h) => `${h.name}: ${h.status}`).join('; ') + `; saved ${fresh.join(', ')}`;
  },
};

const only = process.argv.slice(2);
const { browser, page, logs } = await launch();
page.setDefaultTimeout(60_000);
let failed = 0;
for (const [id, fn] of Object.entries(TESTS)) {
  if (only.length && !only.includes(id)) continue;
  logs.length = 0;
  try {
    console.log(`PASS  ${id}: ${await fn(page)}`);
  } catch (err) {
    failed++;
    console.log(`FAIL  ${id}: ${err.message.split('\n')[0]}`);
    if (logs.length) console.log(logs.filter((l) => !l.includes('TT:')).slice(0, 6).join('\n'));
  }
}
await browser.close();
process.exit(failed ? 1 : 0);
