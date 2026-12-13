/**
 * Desktop bridge for the Tauri shell: exposes `window.ihpDesktop` (the same API the
 * Electron preload used) on top of Tauri commands and events. Does nothing in a browser.
 */

interface TauriGlobal {
  core: { invoke: (cmd: string, args?: unknown, opts?: { headers?: Record<string, string> }) => Promise<any> };
  event: { listen: (name: string, cb: (e: { payload: any }) => void) => Promise<() => void> };
}

import { readHeicPhotos } from './heic';

const tauri = (window as unknown as { __TAURI__?: TauriGlobal }).__TAURI__;

if (tauri && !window.ihpDesktop) {
  const { invoke } = tauri.core;
  const listen = (name: string) => (cb: (v: any) => void) => {
    const un = tauri.event.listen(name, (e) => cb(e.payload));
    return () => void un.then((f) => f());
  };
  const send = (cmd: string, args?: unknown) => void invoke(cmd, args).catch(() => undefined);

  const bridge = {
    onSaved: listen('ihp:saved'),
    memory: {
      info: () => invoke('mem_info'),
      onChange: listen('ihp:mem'),
      ack: () => send('mem_ack'),
      jobs: (n: number) => send('mem_jobs', { n }),
      relieve: () => undefined,
    },
    // log (usage log): not in the Tauri build, so the page shows no usage-log controls.
    showInFolder: (file: string) => send('show_in_folder', { file }),
    output: {
      create: () => invoke('out_create'),
      write: (handle: string, chunk: Uint8Array) => invoke('out_write', chunk, { headers: { 'x-handle': handle } }),
      close: (handle: string, discard?: boolean) => invoke('out_close', { handle, discard: !!discard }),
      save: (file: string, name: string) => invoke('out_save', { file, name }),
      discard: (file: string) => invoke('out_discard', { file }),
      read: async (file: string) => new Uint8Array(await invoke('out_read', { file })),
    },
    // Share to phone: Wi-Fi mode in Rust (src-tauri/src/share.rs); PC hotspot and Bluetooth are not in this build.
    share: {
      pick: (kind: 'files' | 'folder') => invoke('share_pick', { kind }),
      pathsOf: () => [] as string[],
      describe: (paths: string[]) => invoke('share_describe', { paths }),
      start: (paths: string[], minutes: number, mode: string) => invoke('share_start', { paths, minutes, mode }),
      setMinutes: (minutes: number) => invoke('share_set_minutes', { minutes }),
      stop: () => invoke('share_stop'),
      onEnded: listen('ihp:share-ended'),
    },
    bluetooth: {
      scan: () => Promise.reject(new Error('Bluetooth sharing isn\u2019t in this build yet. Use Wi-Fi sharing.')),
      send: () => Promise.reject(new Error('Bluetooth sharing isn\u2019t in this build yet.')),
      cancel: () => Promise.resolve(),
      onEvent: () => () => undefined,
      openSettings: () => undefined,
    },
  };
  window.ihpDesktop = bridge as unknown as typeof window.ihpDesktop;
  // The WebView can't read HEIC photos; Windows can (WIC), so they are turned into JPEG as they are picked.
  readHeicPhotos((path) => invoke('heic_to_jpeg', { path }).then((p) => p as string, () => ''));
  dropIntoPicker();
  // What the PDF to CAD screen needs from the system (on Android this is the Kotlin IhpCad object).
  (window as unknown as { IhpCad?: object }).IhpCad = {
    libDir: () => '',
    takeFiles: () => '[]',
    shareFile: (file: string, name: string) => (void invoke('cad_save', { file, name }).then((saved) => send('show_in_folder', { file: saved })), true),
    openFile: (file: string) => (void invoke('cad_open', { file }), true),
  };

  // The WebView blocks new windows, so target=_blank links did nothing: open web links in the default browser.
  document.addEventListener('click', (e) => {
    const a = (e.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null;
    if (!a || !/^https?:/i.test(a.href) || new URL(a.href).origin === location.origin) return;
    e.preventDefault();
    void invoke('plugin:opener|open_url', { url: a.href }).catch((err) => console.warn('Could not open link:', err));
  });
}

/**
 * Files dropped where nothing takes them go to the screen's file button, as if picked there: the combo and multi-file
 * Compress screens only have buttons (made for the phone), and elsewhere a drop beside the box would be lost.
 * HEIC photos always go that way, because only picked files are converted (mobile/web/heic.ts).
 */
function dropIntoPicker() {
  const files = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes('Files');
  const picker = () => document.querySelector<HTMLInputElement>('input[type=file]:not([capture]):not([disabled])');
  const give = (e: DragEvent, input: HTMLInputElement) => {
    e.preventDefault();
    const list = new DataTransfer();
    for (const f of Array.from(e.dataTransfer!.files).slice(0, input.multiple ? undefined : 1)) list.items.add(f);
    input.files = list.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  };
  document.addEventListener('dragover', (e) => files(e) && picker() && e.preventDefault());
  // Capture: HEIC, before the drop box under the pointer takes the original.
  document.addEventListener(
    'drop',
    (e) => {
      const input = picker();
      if (!input || !/image/.test(input.accept) || !Array.from(e.dataTransfer?.files ?? []).some((f) => /\.(heic|heif)$/i.test(f.name))) return;
      e.stopPropagation();
      give(e, input);
    },
    true
  );
  // Bubbling: only what no drop box has taken (they call preventDefault).
  document.addEventListener('drop', (e) => {
    const input = picker();
    if (input && !e.defaultPrevented && e.dataTransfer?.files.length) give(e, input);
  });
}
