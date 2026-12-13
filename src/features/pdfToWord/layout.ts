/**
 * Turns page scenes (scene.ts) into a Word-shaped document: paragraphs with their real indents,
 * spacing, tabs and alignment; ruled tables and boxes; columns; lists; headers and footers; and
 * pictures for what isn't text. Pure: no DOM, no pdf.js.
 */
import type { Box, Cut, Rect, Run, Scene } from './scene';

export type Align = 'left' | 'center' | 'right' | 'justify';

export interface Seg {
  runs: Run[];
  x0: number;
  x1: number;
}
export interface Line {
  segs: Seg[];
  x0: number;
  x1: number;
  base: number;
  size: number;
}

export interface Para {
  kind: 'para';
  lines: Line[];
  align: Align;
  /** Points, relative to the container's left and right edges. */
  left: number;
  firstLine: number;
  right: number;
  /** Line height (baseline to baseline). */
  pitch: number;
  top: number;
  bottom: number;
  tabs: Array<{ pos: number; right: boolean }>;
  bullet?: string;
  heading?: 1 | 2 | 3;
  /** A rule drawn under (or above) the paragraph. */
  rule?: { color: string; width: number; above?: boolean };
  /** Where it sits on the page; used when the page is rebuilt with positioned boxes. */
  box: Box;
  /** The text edges of what it sits in. */
  edges: [number, number];
  /** A field that becomes the page number. */
  pageField?: string;
}

export interface Cell {
  span: number;
  merge?: 'start' | 'continue';
  fill?: string;
  borders: { top?: string; bottom?: string; left?: string; right?: string };
  blocks: Para[];
}
export interface TableBlock {
  kind: 'table';
  x0: number;
  top: number;
  bottom: number;
  /** Left edge of the container it sits in. */
  origin: number;
  widths: number[];
  rows: Array<{ height: number; cells: Cell[] }>;
  padding: number;
}

export interface Picture {
  kind: 'picture';
  box: Box;
  top: number;
  bottom: number;
  text: boolean;
  /** Behind the text (a background), not part of the flow. */
  behind: boolean;
  data?: Uint8Array;
}

export interface Columns {
  kind: 'columns';
  top: number;
  bottom: number;
  columns: Array<{ x0: number; x1: number; blocks: Block[] }>;
}

export type Block = Para | TableBlock | Picture | Columns;

export interface PageModel {
  number: number;
  width: number;
  height: number;
  margin: { top: number; bottom: number; left: number; right: number };
  blocks: Block[];
  header: Para[];
  footer: Para[];
  /** Slides and designed pages: everything keeps its exact place. */
  positioned: boolean;
  /** A page with no readable text (a scan or a drawing). */
  textless: boolean;
}

export interface DocModel {
  pages: PageModel[];
  bodySize: number;
  bodyFont: string;
}

const BULLETS = /^[•◦▪▫‣⁃●○■□–—·►➢➤✓✔❖•*-]$/;
const NUMBER_MARK = /^\(?(\d{1,3}(\.\d{1,3})*|[a-zA-Z]|[ivxIVX]{1,5})[.)]$/;

const width = (b: Box) => b.x1 - b.x0;
const height = (b: Box) => b.y1 - b.y0;
const union = (a: Box, b: Box): Box => ({ x0: Math.min(a.x0, b.x0), y0: Math.min(a.y0, b.y0), x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1) });
const touches = (a: Box, b: Box, pad: number) => a.x0 <= b.x1 + pad && b.x0 <= a.x1 + pad && a.y0 <= b.y1 + pad && b.y0 <= a.y1 + pad;
const inside = (x: number, y: number, b: Box) => x >= b.x0 && x <= b.x1 && y >= b.y0 && y <= b.y1;
const centre = (r: Run): [number, number] => [(r.x0 + r.x1) / 2, r.base - r.size * 0.3];

function weightedMode<T>(entries: Array<[T, number]>): T | undefined {
  const m = new Map<T, number>();
  for (const [k, w] of entries) m.set(k, (m.get(k) ?? 0) + w);
  return [...m].sort((a, b) => b[1] - a[1])[0]?.[0];
}
const lineRuns = (l: Line) => l.segs.flatMap((s) => s.runs);
const segText = (s: Seg) => s.runs.map((r) => r.text).join('');
export const lineText = (l: Line) => l.segs.map(segText).join('\t');
const fontKey = (l: Line) => weightedMode(lineRuns(l).map((r) => [`${r.font}|${r.bold}`, r.text.length] as [string, number]))!;

// ------------------------------------------------------------------ lines

/** Runs on one baseline, split into segments where the gap is wider than any word space. */
export function buildLines(runs: Run[]): Line[] {
  const sorted = [...runs].sort((a, b) => a.base - b.base || a.x0 - b.x0);
  const bands: Run[][] = [];
  for (const r of sorted) {
    const band = bands[bands.length - 1];
    const main = band?.reduce((a, b) => (b.size > a.size ? b : a));
    // Superscripts and subscripts (smaller, shifted) stay on their line.
    const tol = main && Math.min(main.size, r.size) < Math.max(main.size, r.size) * 0.85 ? 0.55 : 0.3;
    if (main && Math.abs(main.base - r.base) < Math.max(main.size, r.size) * tol) band.push(r);
    else bands.push([r]);
  }
  return bands.map((band) => {
    band.sort((a, b) => a.x0 - b.x0);
    const main = band.reduce((a, b) => (b.size > a.size ? b : a));
    const segs: Seg[] = [];
    for (const r of band) {
      const seg = segs[segs.length - 1];
      const marker = seg && seg.x1 - seg.x0 < r.size * 2.5 && (BULLETS.test(segText(seg).trim()) || NUMBER_MARK.test(segText(seg).trim()));
      const size = seg ? Math.min(seg.runs[seg.runs.length - 1].size, r.size) : r.size;
      if (seg && r.x0 - seg.x1 < (marker ? Math.max(3, size * 0.35) : Math.max(9, size * 1.7))) {
        seg.runs.push(r);
        seg.x1 = Math.max(seg.x1, r.x1);
      } else segs.push({ runs: [r], x0: r.x0, x1: r.x1 });
    }
    return { segs, x0: segs[0].x0, x1: segs[segs.length - 1].x1, base: main.base, size: main.size };
  });
}

// ------------------------------------------------------------------ underline, strike-through, highlight

/** Marks runs that have a line under or through them, or a marker colour behind; returns the other rects. */
function decorate(runs: Run[], rects: Rect[]): Rect[] {
  const lines = buildLines(runs);
  const rest: Rect[] = [];
  for (const rect of rects) {
    let used = false;
    if (width(rect) > 2) {
      for (const line of lines) {
        const hit = lineRuns(line).filter((r) => {
          const cx = (r.x0 + r.x1) / 2;
          return cx > rect.x0 && cx < rect.x1;
        });
        if (!hit.length) continue;
        const x0 = Math.min(...hit.map((r) => r.x0));
        const x1 = Math.max(...hit.map((r) => r.x1));
        if (rect.x0 < x0 - 4 || rect.x1 > x1 + 4) continue; // wider than the words: a rule or a box
        const size = line.size;
        const mid = (rect.y0 + rect.y1) / 2;
        if (height(rect) <= Math.max(2, size * 0.12)) {
          if (mid > line.base + 0.3 && mid < line.base + size * 0.3) hit.forEach((r) => (r.underline = used = true));
          else if (mid > line.base - size * 0.45 && mid < line.base - size * 0.15) hit.forEach((r) => (r.strike = used = true));
        } else if (!rect.stroke && height(rect) >= size * 0.8 && height(rect) <= size * 1.5 && rect.y0 < line.base - size * 0.5 && rect.y1 < line.base + size * 0.5 && rect.x1 - rect.x0 < (x1 - x0) * 1.05 + 3) {
          hit.forEach((r) => (r.highlight = rect.color));
          used = true;
        }
        if (used) break;
      }
    }
    if (!used) rest.push(rect);
  }
  return rest;
}

// ------------------------------------------------------------------ tables and boxes

interface Edge {
  at: number;
  from: number;
  to: number;
  color?: string; // undefined: only the edge of a fill (no visible line)
}

function cluster(values: number[], tol = 3): number[] {
  const sorted = [...values].sort((a, b) => a - b);
  const out: number[][] = [];
  for (const v of sorted) {
    const last = out[out.length - 1];
    if (last && v - last[last.length - 1] <= tol) last.push(v);
    else out.push([v]);
  }
  return out.map((g) => g.reduce((a, b) => a + b, 0) / g.length);
}

function connected<T extends Box>(items: T[], pad: number): T[][] {
  const groups: Array<{ box: Box; items: T[] }> = [];
  for (const item of items) {
    let group = { box: { ...item } as Box, items: [item] };
    for (let i = groups.length - 1; i >= 0; i--) {
      const g = groups[i];
      if (touches(g.box, group.box, pad) && g.items.some((a) => group.items.some((b) => touches(a, b, pad)))) {
        group = { box: union(g.box, group.box), items: [...g.items, ...group.items] };
        groups.splice(i, 1);
      }
    }
    groups.push(group);
  }
  return groups.map((g) => g.items);
}

interface Grid {
  box: Box;
  xs: number[];
  ys: number[];
  v: Edge[];
  h: Edge[];
  fills: Rect[];
  members: Rect[];
}

/** Rectangles and ruled lines that form a table (or a single box around text). */
function findGrids(rects: Rect[], runs: Run[], shapes: Box[], page: Scene): { grids: Grid[]; rest: Rect[] } {
  const big = (r: Box) => width(r) * height(r) > page.width * page.height * 0.7;
  const rest: Rect[] = rects.filter(big);
  const grids: Grid[] = [];
  for (const group of connected(rects.filter((r) => !big(r)), 2.5)) {
    const h: Edge[] = [];
    const v: Edge[] = [];
    const fills: Rect[] = [];
    for (const r of group) {
      const color = r.color;
      if (height(r) <= 3 && width(r) > 3) h.push({ at: (r.y0 + r.y1) / 2, from: r.x0, to: r.x1, color });
      else if (width(r) <= 3 && height(r) > 3) v.push({ at: (r.x0 + r.x1) / 2, from: r.y0, to: r.y1, color });
      else if (width(r) > 3 && height(r) > 3) {
        fills.push(r);
        const edge = r.stroke ? color : undefined;
        h.push({ at: r.y0, from: r.x0, to: r.x1, color: edge }, { at: r.y1, from: r.x0, to: r.x1, color: edge });
        v.push({ at: r.x0, from: r.y0, to: r.y1, color: edge }, { at: r.x1, from: r.y0, to: r.y1, color: edge });
      }
    }
    // Cell shading is often inset inside the ruled lines: its edges only count away from a drawn line.
    const positions = (edges: Edge[]) => {
      const drawn = cluster(edges.filter((e) => e.color).map((e) => e.at));
      return cluster([...drawn, ...edges.filter((e) => !e.color && !drawn.some((d) => Math.abs(d - e.at) < 8)).map((e) => e.at)]);
    };
    const xs = positions(v);
    const ys = positions(h);
    const box = xs.length >= 2 && ys.length >= 2 ? { x0: xs[0], x1: xs[xs.length - 1], y0: ys[0], y1: ys[ys.length - 1] } : null;
    let ok = !!box && width(box) > 20 && height(box) > 8 && xs.length <= 30 && ys.length <= 120;
    if (ok) {
      const held = runs.filter((r) => inside(...centre(r), box!));
      const cells = (xs.length - 1) * (ys.length - 1);
      const filled = new Set(
        held.map((r) => {
          const [cx, cy] = centre(r);
          return `${xs.findIndex((x) => x > cx)},${ys.findIndex((y) => y > cy)}`;
        }),
      ).size;
      // Charts are grids too, but mostly empty and full of curves or bars.
      ok = held.length > 0 && (cells < 6 || filled >= cells * 0.4) && !shapes.some((s) => width(s) > 8 && height(s) > 8 && inside((s.x0 + s.x1) / 2, (s.y0 + s.y1) / 2, box!));
    }
    if (ok) grids.push({ box: box!, xs, ys, v, h, fills, members: group });
    else rest.push(...group);
  }
  return { grids, rest };
}

const covers = (edges: Edge[], at: number, from: number, to: number) => {
  const along = edges.filter((e) => Math.abs(e.at - at) <= 3.5);
  const length = along.reduce((sum, e) => sum + Math.max(0, Math.min(to, e.to) - Math.max(from, e.from)), 0);
  return { present: length >= (to - from) * 0.6, color: along.find((e) => e.color && Math.min(to, e.to) - Math.max(from, e.from) > 1)?.color };
};

function buildTable(grid: Grid, runs: Run[], origin: number): TableBlock {
  const { xs, ys } = grid;
  const cols = xs.length - 1;
  const pads = runs.map((r) => r.x0 - Math.max(...xs.filter((x) => x <= r.x0 + 1), xs[0])).filter((d) => d >= 0);
  const padding = Math.max(0, Math.min(8, pads.length ? Math.min(...pads) : 4));
  const taken: boolean[][] = ys.slice(1).map(() => new Array(cols).fill(false));
  const rows: TableBlock['rows'] = ys.slice(1).map((y, i) => ({ height: y - ys[i], cells: [] }));

  for (let i = 0; i < rows.length; i++) {
    for (let j = 0; j < cols; j++) {
      if (taken[i][j]) continue;
      let j2 = j + 1;
      while (j2 < cols && !taken[i][j2] && !covers(grid.v, xs[j2], ys[i], ys[i + 1]).present) j2++;
      let i2 = i + 1;
      while (i2 < rows.length && !covers(grid.h, ys[i2], xs[j], xs[j2]).present) i2++;
      for (let a = i; a < i2; a++) for (let b = j; b < j2; b++) taken[a][b] = true;
      const box = { x0: xs[j], x1: xs[j2], y0: ys[i], y1: ys[i2] };
      const mine = runs.filter((r) => inside(...centre(r), box));
      const [cx, cy] = [(box.x0 + box.x1) / 2, (box.y0 + box.y1) / 2];
      const fill = [...grid.fills].reverse().find((f) => !f.stroke && inside(cx, cy, f))?.color ?? grid.fills.find((f) => !f.stroke && f.x0 >= box.x0 - 1 && f.x1 <= box.x1 + 1 && f.y0 >= box.y0 - 1 && f.y1 <= box.y1 + 1 && width(f) > width(box) * 0.8)?.color;
      const borders = {
        top: covers(grid.h, ys[i], xs[j], xs[j2]).color,
        bottom: covers(grid.h, ys[i2], xs[j], xs[j2]).color,
        left: covers(grid.v, xs[j], ys[i], ys[i2]).color,
        right: covers(grid.v, xs[j2], ys[i], ys[i2]).color,
      };
      const blocks = paragraphs(buildLines(mine), box.x0 + padding, box.x1 - padding, true);
      rows[i].cells.push({ span: j2 - j, fill, borders, blocks, merge: i2 > i + 1 ? 'start' : undefined });
      for (let a = i + 1; a < i2; a++) rows[a].cells.push({ span: j2 - j, fill, borders, blocks: [], merge: 'continue' });
    }
  }
  // Cells were appended row by row but merged ones out of order: keep left-to-right order.
  rows.forEach((row, i) => {
    const order: Cell[] = [];
    const own = row.cells.filter((c) => c.merge !== 'continue');
    const cont = row.cells.filter((c) => c.merge === 'continue');
    let ownAt = 0;
    let contAt = 0;
    for (let j = 0; j < cols; ) {
      const fromAbove = i > 0 && continuedAt(rows, i, j);
      const cell = fromAbove ? cont[contAt++] : own[ownAt++];
      if (!cell) break;
      order.push(cell);
      j += cell.span;
    }
    row.cells = order;
  });
  return { kind: 'table', x0: xs[0], top: ys[0], bottom: ys[ys.length - 1], origin, widths: xs.slice(1).map((x, i) => x - xs[i]), rows, padding };

  /** Whether column j of row i is covered by a cell that started above. */
  function continuedAt(all: TableBlock['rows'], i: number, j: number): boolean {
    let col = 0;
    for (const c of all[i - 1].cells) {
      if (col === j) return (c.merge === 'start' || c.merge === 'continue') && all[i].cells.some((d) => d.merge === 'continue') && ys[i] < mergeEnd(i - 1, j, c.span);
      col += c.span;
    }
    return false;
  }
  function mergeEnd(row: number, j: number, span: number): number {
    for (let k = row + 1; k < ys.length; k++) if (covers(grid.h, ys[k], xs[j], xs[j + span]).present) return ys[k];
    return ys[ys.length - 1];
  }
}

// ------------------------------------------------------------------ paragraphs

function startsList(line: Line): { bullet: boolean; markerX: number; textX: number } | null {
  const [first, second] = line.segs;
  const run = first.runs[0];
  const text = run.text.trim();
  const isBullet = BULLETS.test(text);
  if (isBullet || NUMBER_MARK.test(text)) {
    const next = first.runs[1] ?? second?.runs[0];
    if (next) return { bullet: isBullet, markerX: run.x0, textX: next.x0 };
  }
  const inline = run.text.match(/^(\s*)([•◦▪‣●○■►➢✓✔])\s+/);
  if (inline) return { bullet: true, markerX: run.x0, textX: run.x0 + run.size * 1.2 };
  return null;
}

const firstWordWidth = (l: Line) => {
  const r = l.segs[0].runs[0];
  const word = r.text.trim().split(/\s+/)[0] ?? '';
  return (r.x1 - r.x0) * (word.length / Math.max(1, r.text.trim().length));
};

/** Groups a container's lines into paragraphs. `left`/`right` are the container's text edges. */
export function paragraphs(lines: Line[], left: number, right: number, inCell = false): Para[] {
  interface Group {
    lines: Line[];
    list: ReturnType<typeof startsList>;
  }
  const groups: Group[] = [];
  for (const line of lines) {
    const group = groups[groups.length - 1];
    const list = startsList(line);
    let join = false;
    if (group && !list) {
      const prev = group.lines[group.lines.length - 1];
      const first = group.lines[0];
      const gap = line.base - prev.base;
      const pitch = group.lines.length > 1 ? prev.base - group.lines[group.lines.length - 2].base : gap;
      const restX = group.list ? group.list.textX : group.lines.length > 1 ? group.lines[1].x0 : null;
      const mid = (left + right) / 2;
      const centred = (l: Line) => Math.abs((l.x0 + l.x1) / 2 - mid) < 4 && l.x0 - left > l.size * 1.5;
      join =
        gap > line.size * 0.6 &&
        gap < line.size * 2.2 &&
        Math.abs(gap - pitch) < line.size * 0.2 &&
        Math.abs(line.size - prev.size) < 0.6 &&
        fontKey(line).split('|')[0] === fontKey(prev).split('|')[0] &&
        fontKey(line).split('|')[1] === fontKey(prev).split('|')[1] &&
        line.segs.length === 1 &&
        (prev.segs.length === 1 || (!!group.list && group.lines.length === 1)) &&
        !lineRuns(line)[0].mono &&
        // The previous line was full: the next word would not have fitted after it.
        prev.x1 + firstWordWidth(line) + prev.size * 0.25 > right - prev.size * 0.6 &&
        (restX !== null ? Math.abs(line.x0 - restX) < 3 || (centred(first) && centred(line)) : line.x0 < first.x0 + 3 || (centred(first) && centred(line)));
    }
    if (join) group.lines.push(line);
    else groups.push({ lines: [line], list });
  }

  return groups.map(({ lines: ls, list }) => {
    const size = ls[0].size;
    const pitch = ls.length > 1 ? (ls[ls.length - 1].base - ls[0].base) / (ls.length - 1) : size * 1.2;
    const x0 = Math.min(...ls.map((l) => l.x0));
    const x1 = Math.max(...ls.map((l) => l.x1));
    const mid = (left + right) / 2;
    let align: Align = 'left';
    const body = ls.slice(0, -1);
    const oneSeg = ls.every((l) => l.segs.length === 1);
    if (!list && oneSeg) {
      if (ls.every((l) => Math.abs((l.x0 + l.x1) / 2 - mid) < Math.max(4, size * 0.6)) && x0 - left > size * 1.5) align = 'center';
      else if (ls.every((l) => right - l.x1 < 3) && x0 - left > (right - left) * 0.3) align = 'right';
      else if (body.length && body.every((l) => Math.abs(l.x1 - x1) < 1.2) && (body.length > 1 || Math.abs(x1 - right) < 2)) align = 'justify';
    } else if (list && body.length > 1 && body.every((l) => Math.abs(l.x1 - x1) < 1.2)) align = 'justify';

    let indent = 0;
    let firstLine = 0;
    if (list) {
      indent = list.textX - left;
      firstLine = list.markerX - list.textX;
    } else if (align === 'left' || align === 'justify') {
      indent = (ls.length > 1 ? Math.min(...ls.slice(1).map((l) => l.x0)) : ls[0].x0) - left;
      firstLine = ls[0].x0 - left - indent;
    }
    const tabs: Para['tabs'] = [];
    for (const l of ls) {
      for (const seg of l.segs.slice(1)) {
        const atEdge = Math.abs(seg.x1 - right) < 4;
        const pos = (atEdge ? seg.x1 : seg.x0) - left;
        if (!tabs.some((t) => Math.abs(t.pos - pos) < 3)) tabs.push({ pos, right: atEdge });
      }
    }
    // Text that starts after a wide gap from the margin but isn't centred keeps its indent.
    let rightIndent = 0;
    if (ls.length > 1) rightIndent = Math.max(0, right - x1 - (align === 'justify' ? 0 : size * 0.4));
    else if (align === 'left' && !inCell && !tabs.length) rightIndent = -36; // a single line may run a little long

    const top = ls[0].base - pitch * 0.8;
    return {
      kind: 'para',
      lines: ls,
      align,
      left: indent,
      firstLine,
      right: rightIndent,
      pitch,
      top,
      bottom: top + pitch * ls.length,
      tabs: tabs.sort((a, b) => a.pos - b.pos),
      bullet: list?.bullet ? (ls[0].segs[0].runs[0].text.trim()[0] ?? '•') : undefined,
      box: { x0, x1, y0: ls[0].base - size, y1: ls[ls.length - 1].base + size * 0.3 },
      edges: [left, right],
    };
  });
}

// ------------------------------------------------------------------ styled text

/** XML can't hold control characters; PDFs sometimes have them. */
const clean = (s: string) => s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, '');

const SYMBOLS: Record<string, string> = { '\uF0B7': '•', '\uF0A7': '▪', '\uF0D8': '➢', '\uF0FC': '✓' };

export interface Piece {
  text: string;
  run: Run;
  script?: 'super' | 'sub';
  tab?: boolean;
}

/** A paragraph's text as one stream: tabs between segments, spaces where lines were wrapped. */
export function pieces(para: Pick<Para, 'lines'>): Piece[] {
  const out: Piece[] = [];
  const add = (p: Piece) => {
    const last = out[out.length - 1];
    if (last && !last.tab && !p.tab && same(last, p)) last.text += p.text;
    else out.push(p);
  };
  para.lines.forEach((line: Line, i) => {
    if (i > 0 && out.length) {
      const last = out[out.length - 1];
      const next = line.segs[0].runs[0].text;
      if (/\p{L}-$/u.test(last.text) && /^\p{Ll}/u.test(next)) last.text = last.text.slice(0, -1);
      else if (!/\s$/.test(last.text)) last.text += ' ';
    }
    line.segs.forEach((seg, s) => {
      if (s > 0) out.push({ text: '', run: seg.runs[0], tab: true });
      let prev: Run | null = null;
      for (const run of seg.runs) {
        let text = clean(run.text);
        // Symbol-font bullets are private-use characters: use the real bullet in an ordinary font.
        const symbol = /[\uF000-\uF0FF]/.test(text);
        if (symbol) text = text.replace(/[\uF000-\uF0FF]/g, (c) => SYMBOLS[c] ?? '•');
        if (prev && run.x0 - prev.x1 > run.size * 0.17 && !/\s$/.test(prev.text) && !/^\s/.test(text)) text = ' ' + text;
        const small = run.size < line.size * 0.8;
        const script = small && line.base - run.base > line.size * 0.18 ? 'super' : small && run.base - line.base > line.size * 0.08 ? 'sub' : undefined;
        add({ text, run: { ...run, ...(script && { size: line.size }), ...(symbol && { font: 'Calibri' }) }, script });
        prev = run;
      }
    });
  });
  // An underline or strike stops at the last letter, not after the space that follows.
  return out.flatMap((p) => {
    const tail = (p.run.underline || p.run.strike) && p.text.match(/^(.*\S)(\s+)$/s);
    return tail ? [{ ...p, text: tail[1] }, { ...p, text: tail[2], run: { ...p.run, underline: false, strike: false } }] : [p];
  });
}

const same = (a: Piece, b: Piece) =>
  a.script === b.script && (['font', 'bold', 'italic', 'color', 'underline', 'strike', 'highlight', 'link'] as const).every((k) => a.run[k] === b.run[k]) && Math.abs(a.run.size - b.run.size) < 0.4;

// ------------------------------------------------------------------ graphics

interface Graphic {
  box: Box;
  pictures: number;
  vectors: number;
}

/** Pictures and drawings as areas, merged where they overlap (a chart is many small shapes). */
function graphicAreas(scene: Scene, leftovers: Rect[]): Graphic[] {
  const pageArea = scene.width * scene.height;
  const items = [
    ...scene.images.map((b) => ({ ...b, picture: true })),
    ...scene.shapes.map((b) => ({ ...b, picture: false })),
    ...leftovers.filter((r) => width(r) > 3 && height(r) > 3).map((r) => ({ x0: r.x0, y0: r.y0, x1: r.x1, y1: r.y1, picture: false })),
  ].filter((b) => width(b) * height(b) < pageArea * 0.85);
  // Separate pictures that merely sit side by side stay separate; drawings that nearly touch are one.
  const vectors = connected(items.filter((i) => !i.picture), 8).map((g) => ({ box: g.reduce((a: Box, b) => union(a, b), g[0]), pictures: 0, vectors: g.length }));
  const areas: Graphic[] = [...vectors];
  for (const p of items.filter((i) => i.picture)) {
    const host = areas.find((a) => touches(a.box, p, -2));
    if (host) {
      host.box = union(host.box, p);
      host.pictures++;
    } else areas.push({ box: { x0: p.x0, y0: p.y0, x1: p.x1, y1: p.y1 }, pictures: 1, vectors: 0 });
  }
  return areas.filter((a) => (width(a.box) >= 10 && height(a.box) >= 10) || a.pictures);
}

/** Charts and diagrams keep their labels inside the picture; returns the runs left as text. */
function absorbLabels(area: Graphic, runs: Run[]): Run[] {
  let rest = runs;
  if (area.vectors < 3) return rest;
  let grown = true;
  while (grown) {
    grown = false;
    const lines = buildLines(rest);
    for (const line of lines) {
      for (const seg of line.segs) {
        const box = { x0: seg.x0, x1: seg.x1, y0: line.base - line.size, y1: line.base + line.size * 0.2 };
        const short = segText(seg).trim().split(/\s+/).length <= 5;
        const within = inside((box.x0 + box.x1) / 2, (box.y0 + box.y1) / 2, area.box);
        const beside = short && touches(area.box, box, 14) && width(box) < width(area.box) * 0.9;
        if (within || beside) {
          area.box = union(area.box, box);
          rest = rest.filter((r) => !seg.runs.includes(r));
          grown = true;
        }
      }
    }
  }
  return rest;
}

// ------------------------------------------------------------------ columns

/** Whether a row of text runs on across x (a title or a full-width line, not two columns). */
const crosses = (row: Run[], x: number) =>
  row.some((r, i) => (r.x0 < x - 1 && r.x1 > x + 1) || (i > 0 && row[i - 1].x1 <= x + 1 && r.x0 >= x - 1 && r.x0 - row[i - 1].x1 < 8));

/** Two text columns side by side: where the gutter is, if there is one. */
function gutter(runs: Run[], left: number, right: number): [number, number] | null {
  const rows = buildLines(runs).map((l) => lineRuns(l));
  if (rows.length < 8) return null;
  let best: [number, number] | null = null;
  for (let f = 0.35; f <= 0.65; f += 0.01) {
    const x = left + (right - left) * f;
    const sides = rows.filter((row) => !crosses(row, x)).map((row) => [row.filter((r) => r.x1 <= x + 1), row.filter((r) => r.x0 >= x - 1)]);
    const ls = sides.map((s) => s[0]).filter((s) => s.length);
    const rs = sides.map((s) => s[1]).filter((s) => s.length);
    if (ls.length < 6 || rs.length < 6 || rows.length - sides.length > rows.length * 0.25) continue;
    const lEnd = Math.max(...ls.map((s) => s[s.length - 1].x1));
    const rStart = Math.min(...rs.map((s) => s[0].x0));
    // Real columns hold prose: both sides mostly fill their width (tabbed rows and tables don't).
    const full = (side: Run[][], from: number, to: number) => side.filter((s) => s[s.length - 1].x1 - s[0].x0 > (to - from) * 0.7).length >= side.length * 0.5;
    if (rStart - lEnd < 8 || !full(ls, left, lEnd) || !full(rs, rStart, right)) continue;
    if (!best || rStart - lEnd > best[1] - best[0]) best = [lEnd, rStart];
  }
  return best;
}

type Placed = Para | TableBlock | Picture;

/** Flow blocks in reading order, turning side-by-side text into Word columns. */
function arrange(runs: Run[], others: Array<TableBlock | Picture>, left: number, right: number): Block[] {
  const g = gutter(runs, left, right);
  if (!g) return [...paragraphs(buildLines(runs), left, right), ...others].sort((a, b) => a.top - b.top);
  const [lEnd, rStart] = g;
  const mid = (lEnd + rStart) / 2;
  // Whatever crosses the gutter (titles, wide tables) splits the page into bands.
  const full: Array<{ top: number; bottom: number; line?: Line; other?: Placed }> = [];
  const lines: Line[] = [];
  for (const row of buildLines(runs)) {
    const all = lineRuns(row);
    if (crosses(all, mid)) full.push({ top: row.base - row.size, bottom: row.base, line: row });
    else for (const side of [all.filter((r) => r.x1 <= mid), all.filter((r) => r.x1 > mid)]) if (side.length) lines.push(...buildLines(side));
  }
  for (const o of others) {
    const box = o.kind === 'picture' ? o.box : { x0: o.x0, x1: o.x0 + o.widths.reduce((a, b) => a + b, 0) };
    if (box.x0 < mid - 4 && box.x1 > mid + 4) full.push({ top: o.top, bottom: o.bottom, other: o });
  }
  full.sort((a, b) => a.top - b.top);
  const narrowLines = lines;
  const narrowOthers = others.filter((o) => !full.some((f) => f.other === o));
  const out: Block[] = [];
  let from = -Infinity;
  for (let i = 0; i <= full.length; i++) {
    const to = i < full.length ? full[i].top : Infinity;
    const bandRuns = narrowLines.filter((l) => l.base >= from && l.base - l.size < to).flatMap(lineRuns);
    const bandOthers = narrowOthers.filter((o) => o.top >= from && o.top < to);
    const side = (inSide: (x: number) => boolean, x0: number, x1: number) => ({
      x0,
      x1,
      blocks: [...paragraphs(buildLines(bandRuns.filter((r) => inSide((r.x0 + r.x1) / 2))), x0, x1), ...bandOthers.filter((o) => inSide(o.kind === 'picture' ? (o.box.x0 + o.box.x1) / 2 : o.x0 + 1))].sort((a, b) => (a as Placed).top - (b as Placed).top) as Block[],
    });
    const a = side((x) => x < mid, left, lEnd);
    const b = side((x) => x >= mid, rStart, right);
    const all = [...a.blocks, ...b.blocks] as Placed[];
    if (all.length) {
      const top = Math.min(...all.map((p) => p.top));
      const bottom = Math.max(...all.map((p) => p.bottom));
      if (a.blocks.length && b.blocks.length) out.push({ kind: 'columns', top, bottom, columns: [a, b] });
      else out.push(...(all.sort((p, q) => p.top - q.top) as Block[]));
    }
    if (i < full.length) {
      const f = full[i];
      // Consecutive full-width lines form paragraphs together.
      const group = [f];
      while (f.line && i + 1 < full.length && full[i + 1].line && !narrowLines.some((l) => l.base > full[i].bottom && l.base < full[i + 1].top)) group.push(full[++i]);
      if (f.line) out.push(...paragraphs(group.map((x) => x.line!), left, right));
      else out.push(f.other as Block);
      from = group[group.length - 1].bottom;
    }
  }
  return out;
}

// ------------------------------------------------------------------ headers and footers

const bandOf = (s: Scene, l: Line) => (l.base < s.height * 0.09 ? 'header' : l.base > s.height * 0.91 ? 'footer' : null);
const template = (l: Line) => `${Math.round(l.base / 4)}|${lineText(l).replace(/\d+/g, '#').trim()}`;

/** Lines repeated at the top or bottom of most pages. */
function repeated(scenes: Scene[]) {
  const seen = new Map<string, Set<number>>();
  for (const s of scenes) {
    for (const l of buildLines(s.runs)) {
      const band = bandOf(s, l);
      if (!band) continue;
      const key = `${band}|${template(l)}`;
      seen.set(key, (seen.get(key) ?? new Set()).add(s.number));
    }
  }
  return new Set([...seen].filter(([, pages]) => pages.size >= 2 && pages.size >= scenes.length * 0.6).map(([k]) => k));
}

// ------------------------------------------------------------------ pages

function isSlide(s: Scene): boolean {
  const ratio = s.width / s.height;
  const paper = [595.3, 612, 841.9, 792].some((w) => Math.abs(s.width - w) < 6) && [595.3, 612, 841.9].some((h) => Math.abs(s.height - h) < 6);
  return ratio > 1.25 && ratio < 1.9 && !paper;
}

function pageModel(scene: Scene, repeats: Set<string>): PageModel {
  const headerLines: Line[] = [];
  const footerLines: Line[] = [];
  let runs = scene.runs.map((r) => ({ ...r }));
  for (const l of buildLines(runs)) {
    const band = bandOf(scene, l);
    if (band && repeats.has(`${band}|${template(l)}`)) {
      (band === 'header' ? headerLines : footerLines).push(l);
      const drop = new Set(lineRuns(l));
      runs = runs.filter((r) => !drop.has(r));
    }
  }

  const positioned = scene.painted || isSlide(scene);
  const undecorated = decorate(runs, scene.rects);
  const { grids, rest } = findGrids(undecorated, runs, scene.shapes, scene);
  const inGrid = (r: Run) => grids.some((g) => inside(...centre(r), g.box));
  const gridRuns = grids.map((g) => runs.filter((r) => inside(...centre(r), g.box)));
  let flow = runs.filter((r) => !inGrid(r));

  // Thin leftovers that are wide are rules; they become paragraph borders.
  const rules = rest.filter((r) => height(r) <= 3 && width(r) > 40);
  const solid = rest.filter((r) => !rules.includes(r));

  const pictures: Picture[] = [];
  const areas = graphicAreas({ ...scene, shapes: scene.shapes.filter((s) => !grids.some((g) => inside((s.x0 + s.x1) / 2, (s.y0 + s.y1) / 2, g.box))) }, solid);
  for (const area of areas) {
    const before = flow.length;
    flow = absorbLabels(area, flow);
    const covered = flow.filter((r) => inside(...centre(r), area.box));
    const behind = covered.length >= 2 || (covered.length === 1 && width(area.box) * height(area.box) < 40000);
    const pad = area.vectors ? 1 : 0;
    const box = { x0: Math.max(0, area.box.x0 - pad), y0: Math.max(0, area.box.y0 - pad), x1: Math.min(scene.width, area.box.x1 + pad), y1: Math.min(scene.height, area.box.y1 + pad) };
    pictures.push({ kind: 'picture', box, top: box.y0, bottom: box.y1, text: flow.length < before || (area.vectors > 0 && !covered.length), behind: behind || positioned });
  }
  const textless = scene.runs.length === 0;
  const drawn = scene.images.length + scene.shapes.length + scene.rects.length > 0;
  if (scene.painted || (textless && drawn)) {
    pictures.length = 0;
    const box = { x0: 0, y0: 0, x1: scene.width, y1: scene.height };
    pictures.push({ kind: 'picture', box, top: 0, bottom: scene.height, text: textless, behind: true });
  }

  // The page's text edges.
  const content: Box[] = [...flow.map((r) => ({ x0: r.x0, x1: r.x1, y0: r.y0, y1: r.y1 })), ...grids.map((g) => g.box), ...pictures.filter((p) => !p.behind).map((p) => p.box), ...rules];
  const extent = content.length ? content.reduce(union) : { x0: 36, y0: 36, x1: scene.width - 36, y1: scene.height - 36 };
  const left = Math.max(0, extent.x0);
  let right = Math.min(scene.width, extent.x1);
  // A page with centred titles and no full-width text is assumed to have equal margins.
  if (scene.width - right > left && flow.some((r) => Math.abs((r.x0 + r.x1) / 2 - scene.width / 2) < 4)) right = scene.width - left;

  const tables = grids.map((g, i) => buildTable(g, gridRuns[i], left));
  let blocks: Block[];
  if (positioned) {
    blocks = [...pictures, ...tables, ...buildLines(flow).flatMap(boxes).reduce(stackLines, [] as Line[][]).flatMap((ls) => paragraphs(ls, Math.min(...ls.map((l) => l.x0)), Math.max(...ls.map((l) => l.x1))))];
  } else {
    blocks = arrange(flow, [...tables, ...pictures], left, right);
    for (const rule of rules) attachRule(blocks, rule);
  }

  const headerParas = paragraphs(headerLines, left, right);
  const footerParas = paragraphs(footerLines, left, right);
  const bottom = Math.max(extent.y1, 0);
  const margin = {
    left,
    right: Math.max(0, scene.width - right - 2),
    top: Math.max(0, Math.min(...blocks.filter((b) => !(b.kind === 'picture' && b.behind)).map((b) => b.top), extent.y0)),
    bottom: Math.max(10, Math.min(72, scene.height - bottom - 30)),
  };
  if (positioned) Object.assign(margin, { left: 18, right: 18, top: 18, bottom: 10 });
  return { number: scene.number, width: scene.width, height: scene.height, margin, blocks, header: headerParas, footer: footerParas, positioned, textless };
}

/** For positioned pages: a line's separate pieces become separate boxes; a list marker stays with its text. */
function boxes(line: Line): Line[] {
  const groups: Seg[][] = [];
  for (const seg of line.segs) {
    const before = groups[groups.length - 1];
    const marker = before?.length === 1 && (BULLETS.test(segText(before[0]).trim()) || NUMBER_MARK.test(segText(before[0]).trim()));
    if (marker) before.push(seg);
    else groups.push([seg]);
  }
  return groups.map((segs) => {
    const main = segs.flatMap((s) => s.runs).reduce((a, b) => (b.size > a.size ? b : a));
    return { segs, x0: segs[0].x0, x1: segs[segs.length - 1].x1, base: main.base, size: main.size };
  });
}

/** For positioned pages: lines that sit under one another become one text box. */
function stackLines(stacks: Line[][], line: Line): Line[][] {
  const stack = stacks.find((s) => {
    const last = s[s.length - 1];
    return Math.abs(last.x0 - line.x0) < 3 && Math.abs(last.size - line.size) < 0.6 && line.base - last.base > 0 && line.base - last.base < line.size * 1.7;
  });
  if (stack) stack.push(line);
  else stacks.push([line]);
  return stacks;
}

function attachRule(blocks: Block[], rule: Rect) {
  const paras = blocks.flatMap((b) => (b.kind === 'para' ? [b] : b.kind === 'columns' ? b.columns.flatMap((c) => c.blocks.filter((x): x is Para => x.kind === 'para')) : []));
  const y = (rule.y0 + rule.y1) / 2;
  const look = { color: rule.color, width: Math.max(0.5, rule.y1 - rule.y0) };
  const over = paras.filter((p) => p.box.y1 <= y + 3 && y - p.box.y1 < 24 && p.box.x0 < rule.x1 && p.box.x1 > rule.x0).sort((a, b) => b.box.y1 - a.box.y1)[0];
  const fit = (p: Para) => {
    p.right = p.edges[1] - rule.x1;
  };
  if (over) {
    over.rule = look;
    fit(over);
    return;
  }
  const under = paras.filter((p) => p.box.y0 >= y - 3 && p.box.y0 - y < 24).sort((a, b) => a.box.y0 - b.box.y0)[0];
  if (under) {
    under.rule = { ...look, above: true };
    fit(under);
  }
}

/** A slide's text as boxes at their places (the page without its text is the background). */
export function slideBoxes(scene: Scene): Para[] {
  return buildLines(scene.runs)
    .flatMap(boxes)
    .reduce(stackLines, [] as Line[][])
    .flatMap((ls) => paragraphs(ls, Math.min(...ls.map((l) => l.x0)), Math.max(...ls.map((l) => l.x1))));
}

export function layoutDocument(scenes: Scene[]): DocModel {
  const repeats = repeated(scenes);
  const pages = scenes.map((s) => pageModel(s, repeats));
  const all = scenes.flatMap((s) => s.runs);
  const bodySize = weightedMode(all.map((r) => [Math.round(r.size * 2) / 2, r.text.length] as [number, number])) ?? 11;
  const bodyFont = weightedMode(all.map((r) => [r.font, r.text.length] as [string, number])) ?? 'Calibri';

  // Headings: clearly larger than the body text, or a short bold line of its own.
  const paras = pages.flatMap((p) => p.blocks.flatMap((b) => (b.kind === 'para' ? [b] : b.kind === 'columns' ? b.columns.flatMap((c) => c.blocks.filter((x): x is Para => x.kind === 'para')) : [])));
  const candidates = paras.filter((p) => {
    const text = p.lines.map(lineText).join(' ').trim();
    const size = p.lines[0].size;
    const bold = lineRuns(p.lines[0]).every((r) => r.bold);
    return !p.bullet && p.lines.length <= 2 && text.length < 140 && !/[.;,:]$/.test(text) && (size >= bodySize * 1.15 || (bold && size >= bodySize * 0.95 && text.length < 80 && p.lines.length === 1));
  });
  const sizes = [...new Set(candidates.map((p) => Math.round(p.lines[0].size)))].sort((a, b) => b - a);
  for (const p of candidates) p.heading = Math.min(3, sizes.indexOf(Math.round(p.lines[0].size)) + 1) as 1 | 2 | 3;

  // Page numbers in headers and footers count by themselves.
  for (const page of pages) {
    for (const p of [...page.header, ...page.footer]) {
      const n = String(page.number);
      if (p.lines.some((l) => lineRuns(l).some((r) => new RegExp(`(^|\\D)${n}(\\D|$)`).test(r.text)))) p.pageField = n;
    }
  }
  return { pages, bodySize, bodyFont };
}

/** The pictures a page needs cut from its rendering, in block order. */
export function pageCuts(page: PageModel): Array<{ picture: Picture; cut: Cut }> {
  const pictures = page.blocks.flatMap((b) => (b.kind === 'picture' ? [b] : b.kind === 'columns' ? b.columns.flatMap((c) => c.blocks.filter((x): x is Picture => x.kind === 'picture')) : []));
  return pictures.map((picture) => ({ picture, cut: { box: picture.box, text: picture.text } }));
}
