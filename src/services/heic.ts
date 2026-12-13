/**
 * HEIC/HEIF photos: the WebView can't read them, Android 9+ can. Every picked one becomes a JPEG here, before the
 * tool behind the file button sees it, so no tool needs its own HEIC code. If the phone can't convert it (Android 8,
 * damaged file) the original goes through and the tool says it can't read it.
 */
export const isHeic = (f: { name: string; type: string }) => /\.(heic|heif)$/i.test(f.name) || /heic|heif/i.test(f.type);

type Decode = (path: string) => string | Promise<string>;

async function toJpeg(file: File, decode: Decode): Promise<File> {
  const out = window.ihpDesktop!.output;
  const handle = await out.create();
  let src = '';
  let jpg = '';
  try {
    for (let at = 0; at < file.size; at += 4 << 20) await out.write(handle, new Uint8Array(await file.slice(at, at + (4 << 20)).arrayBuffer()));
    src = ((await out.close(handle)) as { path: string }).path;
    jpg = await decode(src);
    if (!jpg) return file;
    const bytes = await out.read(jpg);
    return new File([bytes as BlobPart], file.name.replace(/\.(heic|heif)$/i, '') + '.jpg', { type: 'image/jpeg', lastModified: file.lastModified });
  } catch {
    return file;
  } finally {
    // The work folder is the app's own: nothing of the photo is left behind.
    if (!src) await out.close(handle, true).catch(() => {});
    for (const f of [src, jpg]) if (f) await out.discard(f);
  }
}

/** A small "please wait" over the page, which also keeps taps away while photos are converted. */
function cover() {
  const el = document.createElement('div');
  el.setAttribute('role', 'status');
  el.style.cssText = 'position:fixed;inset:0;z-index:100;display:flex;align-items:center;justify-content:center;background:rgb(0 0 0 / .35)';
  const box = el.appendChild(document.createElement('p'));
  box.className = 'bg-panel border border-line rounded-lg px-4 py-3 text-sm font-medium';
  document.body.appendChild(el);
  return { say: (text: string) => void (box.textContent = text), done: () => el.remove() };
}

export function readHeicPhotos(decode: Decode) {
  // Pickers that take JPEG must offer HEIC too, or the photos are greyed out.
  document.addEventListener(
    'click',
    (e) => {
      const t = e.target;
      if (t instanceof HTMLInputElement && t.type === 'file' && /jpe?g/i.test(t.accept) && !/heic/i.test(t.accept)) t.accept += ',.heic,.heif,image/heic,image/heif';
    },
    true
  );

  const converted = new WeakSet<Event>();
  document.addEventListener(
    'change',
    (e) => {
      const input = e.target;
      if (converted.has(e) || !(input instanceof HTMLInputElement) || input.type !== 'file') return;
      const files = Array.from(input.files ?? []);
      if (!files.some(isHeic)) return;
      // Hold the pick back, convert, then hand it on as if these files had been chosen.
      e.stopImmediatePropagation();
      void (async () => {
        const wait = cover();
        const list = new DataTransfer();
        const total = files.filter(isHeic).length;
        let n = 0;
        for (const f of files) {
          if (!isHeic(f)) {
            list.items.add(f);
            continue;
          }
          wait.say(total > 1 ? `Reading HEIC photo ${++n} of ${total}…` : 'Reading HEIC photo…');
          await new Promise((r) => requestAnimationFrame(() => setTimeout(r))); // paint first: decoding blocks
          list.items.add(await toJpeg(f, decode));
        }
        wait.done();
        input.files = list.files;
        const again = new Event('change', { bubbles: true });
        converted.add(again);
        input.dispatchEvent(again);
      })();
    },
    true
  );
}
