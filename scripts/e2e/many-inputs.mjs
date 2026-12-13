// Merge and Images to PDF with more than 4 files must run in the Rust engine (no fallback warning).
// Start the app with WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9222, then: node scripts/e2e/many-inputs.mjs
import { chromium } from 'playwright-core';
import { readFileSync } from 'node:fs';

const browser = await chromium.connectOverCDP('http://127.0.0.1:9222');
const page = browser.contexts()[0].pages()[0];
const logs = [];
page.on('console', (m) => /Rust engine declined/.test(m.text()) && logs.push(m.text().split('\n')[0]));

const copies = (path, n, ext, mimeType) => Array.from({ length: n }, (_, i) => ({ name: `in${i + 1}.${ext}`, mimeType, buffer: readFileSync(path) }));
let failed = false;
for (const [tool, files, button] of [
  ['merge', copies('test-fixtures/test-multi.pdf', 7, 'pdf', 'application/pdf'), /^Merge 7 files/],
  ['imageToPdf', copies('test-fixtures/misc/photo1.jpg', 7, 'jpg', 'image/jpeg'), /^Create PDF \(7/],
]) {
  logs.length = 0;
  await page.evaluate(() => (location.hash = '#/'));
  await page.waitForTimeout(500);
  await page.evaluate((t) => (location.hash = '#/' + t), tool);
  await page.locator('input[type=file]').first().setInputFiles(files);
  await page.getByRole('button', { name: button }).click();
  // Stop at the result without letting it save into Downloads.
  await page.getByRole('button', { name: 'Don’t save automatically' }).click({ timeout: 120_000 });
  failed ||= logs.length > 0;
  console.log(`${tool}: ${logs.length ? 'FELL BACK: ' + logs[0] : 'Rust engine'} | ${(await page.locator('aside').innerText()).match(/\S+\.pdf · [^\n]+/)?.[0]}`);
}
await browser.close();
process.exit(failed ? 1 : 0);
