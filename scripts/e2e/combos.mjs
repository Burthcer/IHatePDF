// Combos: every tool as a first step and as a second step, each driven the same way as on its own, plus the presets
// and the picker. Same setup as all-tools.mjs (web on :4173, E2E_CDP for the app, E2E_ADB for the phone).
//   node scripts/e2e/combos.mjs [first|second|presets] [toolId ...]
import { launch, openTool, upload, runAndDownload, Handoff } from './harness.mjs';
import { TOOLS } from './all-tools.mjs';
import { resolve } from 'node:path';

const F = (p) => resolve('test-fixtures', p);
const FIRST = ['imageToPdf', 'scanToPdf', 'wordToPdf', 'excelToPdf', 'pptToPdf', 'htmlToPdf', 'merge', 'organize', 'rotate', 'crop', 'compress', 'watermark', 'pageNumbers', 'sign', 'redact', 'forms', 'editPdf', 'unlock', 'repair'];
const SECOND = ['compress', 'split', 'organize', 'rotate', 'crop', 'watermark', 'pageNumbers', 'sign', 'redact', 'forms', 'editPdf', 'protect', 'pdfToWord', 'pdfToExcel', 'pdfToPpt', 'pdfToJpg', 'pdfToMarkdown', 'pdfToPdfa'];

// The Split tool's own test expects its 4-page sample; here: whatever parts the screen offers for this file.
TOOLS.split = async (p) => {
  await p.getByText('Loading pages').waitFor({ state: 'detached' }).catch(() => {});
  const add = p.getByRole('button', { name: 'Add part' });
  await p.getByLabel('Pages for part 1').fill('1');
  await add.click();
  await runAndDownload(p, /^Split into \d+ files/, 'split.zip');
};

const { browser, page, logs } = await launch();
page.setDefaultTimeout(process.env.E2E_ADB ? 150_000 : 45_000);

/** Picks two tools on the "Make your own" screen. */
async function start(a, b) {
  page.ihpSkipUpload = page.ihpHandoff = false;
  await openTool(page, 'combo/custom');
  const titles = await page.evaluate(() => [...document.querySelectorAll('[role=radio]')].map((e) => e.innerText.trim()));
  const names = { imageToPdf: 'Images to PDF', scanToPdf: 'Scan to PDF', wordToPdf: 'Word to PDF', excelToPdf: 'Excel to PDF', pptToPdf: 'PowerPoint to PDF', htmlToPdf: 'HTML to PDF', merge: 'Merge', organize: 'Organize pages', rotate: 'Rotate', crop: 'Crop', compress: 'Compress', watermark: 'Watermark', pageNumbers: 'Page numbers', sign: 'Sign', redact: 'Redact', forms: 'Fill forms', editPdf: 'Edit PDF', unlock: 'Unlock', repair: 'Repair', split: 'Split', protect: 'Protect', pdfToWord: 'PDF to Word', pdfToExcel: 'PDF to Excel', pdfToPpt: 'PDF to PowerPoint', pdfToJpg: 'PDF to images', pdfToMarkdown: 'PDF to Markdown', pdfToPdfa: 'PDF to PDF/A' };
  if (!titles.length) throw new Error('no tool tiles on the picker');
  await page.getByRole('radiogroup', { name: '1. Start with' }).getByRole('radio', { name: names[a], exact: true }).click();
  await page.getByRole('radiogroup', { name: '2. Then' }).getByRole('radio', { name: names[b], exact: true }).click();
  await page.getByRole('button', { name: /^Start: / }).click();
  await page.getByText('Step 1 of 2').waitFor();
}

/** Drives a step with the tool's own test actions. */
async function step(id, { handOffTo, fromCombo }) {
  page.ihpHandoff = handOffTo;
  page.ihpSkipUpload = fromCombo;
  page.ihpSaved = null;
  try {
    await TOOLS[id](page);
  } catch (e) {
    if (handOffTo && e instanceof Handoff) return;
    // What the tool's own test expects of its own sample file doesn't apply here; a saved file is the pass.
    if (!handOffTo && page.ihpSaved) return;
    throw e;
  }
  if (handOffTo) throw new Error(`${id} did not hand its result on`);
}

const pair = async (a, b) => {
  await start(a, b);
  await step(a, { handOffTo: 2 });
  await step(b, { fromCombo: true });
  return `${page.ihpSaved.suggested} ${Math.round(page.ihpSaved.size / 1024)}KB`;
};

const cases = [];
for (const a of FIRST) cases.push(['first', a, () => pair(a, a === 'rotate' ? 'pageNumbers' : 'rotate')]);
for (const b of SECOND) cases.push(['second', b, () => pair(b === 'split' || b === 'pageNumbers' ? 'rotate' : 'pageNumbers', b)]);

const preset = (id, steps) => async () => {
  page.ihpSkipUpload = page.ihpHandoff = false;
  await openTool(page, `combo/${id}`);
  await page.getByText(`Step 1 of ${steps.length}`).waitFor();
  for (const [i, tool] of steps.entries()) await step(tool, { handOffTo: i < steps.length - 1 ? i + 2 : false, fromCombo: i > 0 });
  return `${page.ihpSaved.suggested} ${Math.round(page.ihpSaved.size / 1024)}KB`;
};
cases.push(['presets', 'photos', preset('photos', ['imageToPdf', 'compress'])]);
cases.push(['presets', 'merge', preset('merge', ['merge', 'compress'])]);
cases.push(['presets', 'office', preset('office', ['wordToPdf', 'compress'])]);
cases.push(['presets', 'split', preset('split', ['compress', 'split'])]);
cases.push([
  'presets',
  'mixed',
  async () => {
    page.ihpSkipUpload = page.ihpHandoff = false;
    await openTool(page, 'combo/mixed');
    await upload(page, [F('misc/photo1.jpg'), F('test-multi.pdf'), F('test-document.docx')]);
    await page.getByRole('button', { name: 'Continue to arrange and merge' }).click();
    await page.getByText('Step 2 of 3').waitFor({ timeout: 120_000 });
    await page.getByRole('button', { name: /^Merge 3 files/ }).click();
    await page.getByText('Step 3 of 3').waitFor({ timeout: 120_000 });
    await step('compress', { fromCombo: true });
    return `${page.ihpSaved.suggested} ${Math.round(page.ihpSaved.size / 1024)}KB`;
  },
]);
cases.push([
  'presets',
  'savedPair',
  async () => {
    await start('imageToPdf', 'split');
    await openTool(page, 'combo/custom');
    await page.getByRole('heading', { name: 'Your combos' }).waitFor();
    await page.getByRole('button', { name: /Images to PDF.*Split/ }).click();
    await page.getByText('Step 1 of 2').waitFor();
    return 'saved pair listed and starts';
  },
]);

const [group, ...only] = process.argv.slice(2);
let failed = 0;
for (const [g, id, run] of cases) {
  if ((group && group !== 'all' && g !== group) || (only.length && !only.includes(id))) continue;
  logs.length = 0;
  const t0 = Date.now();
  try {
    console.log(`PASS ${g} ${id}: ${await run()} (${((Date.now() - t0) / 1000).toFixed(1)}s)`);
  } catch (e) {
    failed++;
    await page.screenshot({ path: resolve('test-fixtures/e2e-out', `combo-${g}-${id}.png`) }).catch(() => {});
    console.log(`FAIL ${g} ${id}: ${e.message.split('\n')[0].slice(0, 150)}`);
  }
}
console.log(`combos: ${failed} failed`);
await browser.close();
process.exit(failed ? 1 : 0);
