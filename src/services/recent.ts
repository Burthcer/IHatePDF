/** The last tools opened, newest first. Stays on the phone (localStorage). */
const KEY = 'ihp.recent';
const KEEP = 4;

export function readRecent(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    return Array.isArray(v) ? [...new Set(v.filter((x) => typeof x === 'string'))].slice(0, KEEP) : [];
  } catch {
    return [];
  }
}

export function addRecent(id: string): void {
  if (id === 'share') return; // not a tool you come back to; would take a Recent slot
  try {
    localStorage.setItem(KEY, JSON.stringify([id, ...readRecent().filter((x) => x !== id)].slice(0, KEEP)));
  } catch {
    /* storage full or blocked: no recent row */
  }
}
