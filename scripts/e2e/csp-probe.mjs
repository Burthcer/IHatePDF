// Security config check against the running app: E2E_CDP=http://127.0.0.1:9333 node scripts/e2e/csp-probe.mjs
// Prints the active CSP, whether the old global bridge is gone, whether the app bridge works, and any CSP violations.
import { chromium } from 'playwright-core';
const b = await chromium.connectOverCDP(process.env.E2E_CDP ?? 'http://127.0.0.1:9333');
const page = b.contexts()[0].pages()[0];
const seen = [];
page.on('console', (m) => /Content Security Policy|Refused to/i.test(m.text()) && seen.push(m.text()));
await page.reload();
await page.getByText('Compress').first().waitFor();
const r = await page.evaluate(async () => ({
  globalTauri: '__TAURI__' in window,
  bridge: !!window.ihpDesktop,
  mem: await window.ihpDesktop.memory.info().then(() => 'ok', (e) => String(e)),
  readOutsideWorkDir: await window.ihpDesktop.output.read('C:\\Windows\\win.ini').then(() => 'READ (bad)', (e) => 'refused: ' + e),
  traversal: await window.ihpDesktop.output.read(String.raw`C:\Users\x\AppData\Local\Temp\IHatePDF-work\..\..\..\..\Windows\win.ini`).then(() => 'READ (bad)', (e) => 'refused: ' + e),
  shareUnpicked: await window.ihpDesktop.share.describe(['C:\\Windows\\win.ini']),
  shareStartUnpicked: await window.ihpDesktop.share.start(['C:\\Windows\\win.ini'], 1, 'wifi').then(() => 'STARTED (bad)', (e) => 'refused: ' + e),
  openerBad: await window.__TAURI_INTERNALS__.invoke('plugin:opener|open_url', { url: 'https://example.com/' }).then(() => 'OPENED (bad)', (e) => 'refused: ' + e),
  windowApi: await window.__TAURI_INTERNALS__.invoke('plugin:window|close', { label: 'main' }).then(() => 'ALLOWED (bad)', (e) => 'refused: ' + e),
  inlineScript: (() => { try { const s = document.createElement('script'); s.textContent = 'window.__inl = 1'; document.head.appendChild(s); } catch {} return window.__inl === 1 ? 'RAN (bad)' : 'blocked'; })(),
}));
console.log(JSON.stringify(r, null, 2));
console.log('CSP violations:', seen.length ? seen : 'none');
await b.close();
