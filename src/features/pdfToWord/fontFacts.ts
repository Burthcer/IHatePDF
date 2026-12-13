/**
 * The real name, weight and fixed pitch of each embedded TrueType font, read from the font program itself. Some PDF
 * writers ("Microsoft Print to PDF") rename every font to CIDFont+F1, F2…, which hides bold and code fonts.
 * Keyed by the PDF's FontName (what pdf.js reports as the font's name).
 */
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream, decodePDFRawStream } from 'pdf-lib';

export interface FontFact {
  family: string;
  bold: boolean;
  italic: boolean;
  mono: boolean;
}

export function readTrueType(b: Uint8Array): FontFact | null {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (b.length < 12) return null;
  const tables = new Map<string, number>();
  const n = v.getUint16(4);
  for (let i = 0; i < n && 12 + i * 16 + 16 <= b.length; i++) {
    const o = 12 + i * 16;
    tables.set(String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]), v.getUint32(o + 8));
  }
  const nameAt = tables.get('name');
  if (nameAt === undefined) return null;
  const count = v.getUint16(nameAt + 2);
  const strings = nameAt + v.getUint16(nameAt + 4);
  const names: Record<number, string> = {};
  for (let i = 0; i < count; i++) {
    const r = nameAt + 6 + i * 12;
    const [platform, , language, id, len, off] = [v.getUint16(r), v.getUint16(r + 2), v.getUint16(r + 4), v.getUint16(r + 6), v.getUint16(r + 8), v.getUint16(r + 10)];
    if (![1, 2, 4, 16, 17].includes(id) || names[id]) continue;
    const start = strings + off;
    if (platform === 3 && (language === 0x409 || !names[id])) {
      let s = '';
      for (let k = 0; k + 1 < len; k += 2) s += String.fromCharCode(v.getUint16(start + k));
      names[id] = s;
    } else if (platform === 1 && !names[id]) names[id] = String.fromCharCode(...b.subarray(start, start + len));
  }
  const family = names[16] ?? names[1];
  if (!family) return null;
  const style = (names[17] ?? names[2] ?? '').toLowerCase();
  const os2 = tables.get('OS/2');
  const post = tables.get('post');
  const weight = os2 !== undefined ? v.getUint16(os2 + 4) : 400;
  return {
    family,
    bold: weight >= 600 || /bold|black|heavy|semibold|demi/.test(style),
    italic: /italic|oblique/.test(style) || (os2 !== undefined && b.length > os2 + 64 && (v.getUint16(os2 + 62) & 1) === 1) || (post !== undefined && v.getInt32(post + 4) !== 0),
    mono: post !== undefined && v.getUint32(post + 12) !== 0,
  };
}

/** Never fails: a file it can't read just gives no facts. */
export async function readFontFacts(data: Blob | ArrayBuffer): Promise<Map<string, FontFact>> {
  const facts = new Map<string, FontFact>();
  try {
    const size = data instanceof Blob ? data.size : data.byteLength;
    if (size > 300 * 1024 * 1024) return facts;
    const bytes = new Uint8Array(data instanceof Blob ? await data.arrayBuffer() : data);
    const doc = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false, throwOnInvalidObject: false });
    const key = (n: unknown) => (n instanceof PDFName ? n.decodeText() : '');
    const read = (descriptor: unknown, ...names: string[]) => {
      if (!(descriptor instanceof PDFDict)) return;
      const file = descriptor.lookup(PDFName.of('FontFile2'));
      if (!(file instanceof PDFRawStream)) return;
      try {
        const fact = readTrueType(decodePDFRawStream(file).decode());
        if (fact) for (const n of [...names, key(descriptor.get(PDFName.of('FontName')))]) if (n) facts.set(n, fact);
      } catch {
        /* an unreadable font keeps the name-based guess */
      }
    };
    // Fonts, and the fonts inside composite (Type0) fonts: their descriptors are often direct objects, not listed on their own.
    for (const [, obj] of doc.context.enumerateIndirectObjects()) {
      if (!(obj instanceof PDFDict) || obj.get(PDFName.of('Type')) !== PDFName.of('Font')) continue;
      const base = key(obj.get(PDFName.of('BaseFont')));
      read(obj.lookup(PDFName.of('FontDescriptor')), base);
      const kids = obj.lookup(PDFName.of('DescendantFonts'));
      if (kids instanceof PDFArray) for (let i = 0; i < kids.size(); i++) {
        const kid = kids.lookup(i);
        if (kid instanceof PDFDict) read(kid.lookup(PDFName.of('FontDescriptor')), base, key(kid.get(PDFName.of('BaseFont'))));
      }
    }
  } catch {
    /* not readable by pdf-lib: names only */
  }
  return facts;
}
