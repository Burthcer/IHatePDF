// Self-check for the Scan to PDF page finder: a tilted light page on a darker desk, with noise and shading.
import assert from 'node:assert';
import { findQuad, type Pt } from '../src/features/scanToPdf/findQuad';
const w = 240, h = 320;
const page: Pt[] = [{ x: 40, y: 50 }, { x: 200, y: 30 }, { x: 215, y: 280 }, { x: 30, y: 295 }];
const inside = (x: number, y: number) => page.every((a, i) => { const b = page[(i + 1) % 4]; return (b.x - a.x) * (y - a.y) - (b.y - a.y) * (x - a.x) >= 0; });
const gray = new Float32Array(w * h);
let seed = 1;
const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) gray[y * w + x] = (inside(x, y) ? 205 - y * 0.15 : 70 + x * 0.1) + (rnd() - 0.5) * 30 + (inside(x, y) && rnd() < 0.03 ? -150 : 0);
const q = findQuad(gray, w, h);
assert(q, 'page not found');
q.forEach((p, i) => assert(Math.hypot(p.x - page[i].x, p.y - page[i].y) < 6, `corner ${i}: ${JSON.stringify(p)} vs ${JSON.stringify(page[i])}`));
assert.equal(findQuad(new Float32Array(w * h).fill(128), w, h), null, 'flat frame must give no page');
console.log('findQuad OK', q.map((p) => `${p.x},${p.y}`).join(' '));
