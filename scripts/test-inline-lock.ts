/**
 * Files locked by IHatePDF 2.2.3 / Android 1.3.3 keep /Encrypt written straight into the trailer. The Rust
 * engine must refuse them (so the app asks for the password) instead of writing empty pages.
 *   cd crates/ihp-core && cargo build --release    then    npx tsx scripts/test-inline-lock.ts
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { PDFDocument, PDFName, StandardFonts } from 'pdf-lib';
import { encryptPdfDocument } from '../src/services/pdfEncryptDocument';

mkdirSync('test-fixtures/enc', { recursive: true });
const doc = await PDFDocument.create();
const font = await doc.embedFont(StandardFonts.Helvetica);
doc.addPage([595, 842]).drawText('secret page', { x: 50, y: 700, font, size: 24 });
await doc.flush();
await encryptPdfDocument(doc, { userPassword: 'abc', ownerPassword: 'abc' });
// Back to the old form: the dictionary itself in the trailer, not a reference to it.
const info = doc.context.trailerInfo;
info.Encrypt = doc.context.lookup(info.Encrypt as never) as never;
writeFileSync('test-fixtures/enc/old-lock.pdf', await doc.save({ useObjectStreams: false }));
void PDFName;

let failed = 0;
for (const [name, args] of [
  ['compress', ['ihp-compress', 'test-fixtures/enc/old-lock.pdf', 'test-fixtures/enc/c.pdf', 'recommended']],
  ['merge', ['ihp-pages', 'merge', 'test-fixtures/enc/m.pdf', 'test-fixtures/enc/old-lock.pdf', 'test-fixtures/test-multi.pdf']],
] as const) {
  const [exe, ...rest] = args;
  const r = spawnSync(`crates/ihp-core/target/release/${exe}`, rest, { encoding: 'utf8' });
  const refused = r.status !== 0 && /encrypt|password/i.test(r.stderr + r.stdout);
  console.log(`${refused ? 'PASS' : 'FAIL'}  ${name} refuses an old-style locked file: ${(r.stderr || r.stdout).trim().slice(0, 100)}`);
  if (!refused) failed++;
}
process.exit(failed ? 1 : 0);
