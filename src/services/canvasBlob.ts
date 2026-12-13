/**
 * A canvas as an image file. `canvas.toBlob` waits for the page to be idle, and in Android's WebView that wait is about
 * 4 seconds per call while a tool is busy (PDF to Word spent 4 s on every picture). `toDataURL` encodes at once; very
 * large canvases still use toBlob, to keep a second full copy of the image (as text) out of memory.
 */
const DIRECT_MAX_PIXELS = 16_000_000;

export async function canvasBlob(canvas: HTMLCanvasElement, type = 'image/png', quality?: number): Promise<Blob | null> {
  if (canvas.width * canvas.height > DIRECT_MAX_PIXELS) return new Promise((r) => canvas.toBlob(r, type, quality));
  let url: string;
  try {
    url = canvas.toDataURL(type, quality);
  } catch {
    return new Promise((r) => canvas.toBlob(r, type, quality));
  }
  const comma = url.indexOf(',');
  if (comma < 0 || url.length < 30) return null; // "data:," = an empty or too-large canvas
  const bin = atob(url.slice(comma + 1));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: url.slice(5, url.indexOf(';')) || type });
}
