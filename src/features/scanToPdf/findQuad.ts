/**
 * Finds a sheet of paper in a small grayscale frame: blur, Otsu threshold, the largest bright blob, its convex hull,
 * then the four-corner shape of largest area on that hull. Returns corners tl, tr, br, bl in frame pixels, or null.
 * ponytail: assumes paper lighter than what is around it (the usual desk/table case); a white page on a white table
 * is not found and the user drags the corners instead. Upgrade path: an edge (Sobel) + line-fit finder.
 */
export type Pt = { x: number; y: number };

function blur(src: Float32Array, w: number, h: number): Float32Array {
  const tmp = new Float32Array(w * h);
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const a = src[y * w + Math.max(0, x - 1)], b = src[y * w + x], c = src[y * w + Math.min(w - 1, x + 1)];
      tmp[y * w + x] = (a + b + c) / 3;
    }
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) out[y * w + x] = (tmp[Math.max(0, y - 1) * w + x] + tmp[y * w + x] + tmp[Math.min(h - 1, y + 1) * w + x]) / 3;
  return out;
}

function otsu(g: Float32Array): number {
  const hist = new Float64Array(256);
  for (const v of g) hist[Math.max(0, Math.min(255, v | 0))]++;
  let sum = 0;
  for (let i = 0; i < 256; i++) sum += i * hist[i];
  let wB = 0, sumB = 0, best = 0, t = 128;
  for (let i = 0; i < 256; i++) {
    wB += hist[i];
    if (!wB) continue;
    const wF = g.length - wB;
    if (!wF) break;
    sumB += i * hist[i];
    const between = wB * wF * (sumB / wB - (sum - sumB) / wF) ** 2;
    if (between > best) (best = between), (t = i);
  }
  return t;
}

const cross = (o: Pt, a: Pt, b: Pt) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);

function hull(pts: Pt[]): Pt[] {
  pts.sort((a, b) => a.x - b.x || a.y - b.y);
  const lo: Pt[] = [], up: Pt[] = [];
  for (const p of pts) {
    while (lo.length >= 2 && cross(lo[lo.length - 2], lo[lo.length - 1], p) <= 0) lo.pop();
    lo.push(p);
  }
  for (let i = pts.length - 1; i >= 0; i--) {
    const p = pts[i];
    while (up.length >= 2 && cross(up[up.length - 2], up[up.length - 1], p) <= 0) up.pop();
    up.push(p);
  }
  return lo.slice(0, -1).concat(up.slice(0, -1));
}

const area = (q: Pt[]) => Math.abs(q.reduce((s, p, i) => s + p.x * q[(i + 1) % q.length].y - q[(i + 1) % q.length].x * p.y, 0)) / 2;

/** `gray` is w*h luminance 0..255 (a frame shrunk to ~200-300 px on its long side). */
export function findQuad(gray: Float32Array, w: number, h: number): Pt[] | null {
  const g = blur(blur(gray, w, h), w, h);
  const t = otsu(g);
  // Largest bright 4-connected blob.
  const label = new Int32Array(w * h).fill(-1);
  const stack: number[] = [];
  let bestId = -1, bestSize = 0, id = 0;
  for (let i = 0; i < w * h; i++) {
    if (label[i] !== -1 || g[i] <= t) continue;
    let size = 0;
    label[i] = id;
    stack.push(i);
    while (stack.length) {
      const k = stack.pop()!;
      size++;
      const x = k % w, y = (k / w) | 0;
      for (const n of [x > 0 ? k - 1 : -1, x < w - 1 ? k + 1 : -1, y > 0 ? k - w : -1, y < h - 1 ? k + w : -1])
        if (n >= 0 && label[n] === -1 && g[n] > t) (label[n] = id), stack.push(n);
    }
    if (size > bestSize) (bestSize = size), (bestId = id);
    id++;
  }
  if (bestSize < w * h * 0.12 || bestSize > w * h * 0.97) return null;
  // Its boundary pixels, then the hull.
  const edge: Pt[] = [];
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const k = y * w + x;
      if (label[k] !== bestId) continue;
      if (x === 0 || y === 0 || x === w - 1 || y === h - 1 || label[k - 1] !== bestId || label[k + 1] !== bestId || label[k - w] !== bestId || label[k + w] !== bestId) edge.push({ x, y });
    }
  const hl = hull(edge);
  if (hl.length < 4) return null;
  // Start from the extreme points, then move each corner along the hull while the area grows.
  const pick = (f: (p: Pt) => number) => hl.reduce((bi, p, i) => (f(p) > f(hl[bi]) ? i : bi), 0);
  const idx = [pick((p) => -p.x - p.y), pick((p) => p.x - p.y), pick((p) => p.x + p.y), pick((p) => p.y - p.x)];
  const q = () => idx.map((i) => hl[i]);
  for (let pass = 0, better = true; better && pass < 20; pass++) {
    better = false;
    for (let c = 0; c < 4; c++)
      for (let i = 0; i < hl.length; i++) {
        const old = idx[c], before = area(q());
        idx[c] = i;
        if (area(q()) > before + 1e-6 && new Set(idx).size === 4) better = true;
        else idx[c] = old;
      }
  }
  const quad = q();
  // A sheet of paper fills its outline; a window, a lamp's glow or a wall does not.
  if (area(quad) < w * h * 0.12 || bestSize < area(quad) * 0.9) return null;
  // Name the corners by position again (tl, tr, br, bl).
  const cx = quad.reduce((s, p) => s + p.x, 0) / 4, cy = quad.reduce((s, p) => s + p.y, 0) / 4;
  quad.sort((a, b) => Math.atan2(a.y - cy, a.x - cx) - Math.atan2(b.y - cy, b.x - cx));
  // atan2 order starts at the left (-π): rotate so the corner with the smallest x+y comes first.
  const s = quad.reduce((bi, p, i) => (p.x + p.y < quad[bi].x + quad[bi].y ? i : bi), 0);
  return quad.slice(s).concat(quad.slice(0, s));
}
